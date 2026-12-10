import threading
import time
from datetime import date, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from billieforecast.api import create_app
from billieforecast.config import Settings
from billieforecast.gate import BackendBusy, ForecastGate
from billieforecast.schemas import DailyCashFlow


def history(*amounts, start=date(2026, 10, 1)):
    return [
        DailyCashFlow(date=start + timedelta(days=index), income=income, expenses=expenses)
        for index, (income, expenses) in enumerate(amounts)
    ]


def payload(days=2, income_adjustment="0", first_income="30.00"):
    return {
        "starting_balance": "100.00",
        "currency": "USD",
        "days": days,
        "income_adjustment": income_adjustment,
        "history": [
            {"date": "2026-10-01", "income": first_income, "expenses": "3.00"},
            {"date": "2026-10-02", "income": "60.00", "expenses": "6.00"},
            {"date": "2026-10-03", "income": "0.00", "expenses": "0.00"},
        ],
    }


class SlowBackend:
    """Stands in for Chronos: counts inferences and can hold one open until released."""

    name = "chronos"
    model_id = "fake/model"
    ready = True

    def __init__(self):
        self.calls = 0
        self.running = 0
        self.most_running = 0
        self.started = threading.Event()
        self.release = threading.Event()
        self.release.set()
        self._count = threading.Lock()

    def predict(self, history, days):
        with self._count:
            self.calls += 1
            self.running += 1
            self.most_running = max(self.most_running, self.running)
        self.started.set()
        self.release.wait(10)
        with self._count:
            self.running -= 1
        return [float(history[0].income)] * days, [3.0] * days


def test_key_covers_what_the_model_reads_and_nothing_else():
    base = history(("30.00", "3.00"), ("60.00", "6.00"), ("0", "0"))
    key = ForecastGate.key("m", base, 7)
    # Dates and the way an amount is written are not model input.
    shifted = history(("30", "3.0"), ("60.0", "6"), ("0.00", "0.00"), start=date(2025, 1, 1))
    assert ForecastGate.key("m", shifted, 7) == key
    different = [
        ForecastGate.key("m", base, 8),
        ForecastGate.key("other", base, 7),
        ForecastGate.key("m", history(("30.01", "3.00"), ("60.00", "6.00"), ("0", "0")), 7),
        ForecastGate.key("m", history(("30.00", "3.01"), ("60.00", "6.00"), ("0", "0")), 7),
        ForecastGate.key("m", history(("60.00", "6.00"), ("30.00", "3.00"), ("0", "0")), 7),
        ForecastGate.key("m", history(("3.00", "30.00"), ("60.00", "6.00"), ("0", "0")), 7),
        ForecastGate.key("m", [*base, *history(("0", "0"), start=date(2026, 10, 4))], 7),
        # Adjacent amounts must not run together: (1, 23) is not (12, 3).
        ForecastGate.key("m", history(("1", "23"), ("60.00", "6.00"), ("0", "0")), 7),
    ]
    same_digits = ForecastGate.key("m", history(("12", "3"), ("60.00", "6.00"), ("0", "0")), 7)
    assert same_digits != different[-1]
    assert key not in different
    assert len(set(different)) == len(different)


def test_identical_input_is_predicted_once_and_copies_are_returned():
    gate = ForecastGate()
    calls = []

    def compute():
        calls.append(1)
        return [1.0, 2.0], [3.0, 4.0]

    first = gate.run("k", compute)
    first[0].append(99.0)
    assert gate.run("k", compute) == ([1.0, 2.0], [3.0, 4.0])
    assert gate.run("other", compute) == ([1.0, 2.0], [3.0, 4.0])
    assert len(calls) == 2
    assert gate.stats() == {"waiting": 0, "cached": 2, "hits": 1, "misses": 2, "refused": 0}


def test_cache_keeps_the_most_recently_used_entries():
    gate = ForecastGate(cache_entries=2)
    for key in ("a", "b"):
        gate.run(key, lambda: ([1.0], [1.0]))
    gate.run("a", lambda: pytest.fail("a is cached"))
    gate.run("c", lambda: ([1.0], [1.0]))
    calls = []
    gate.run("b", lambda: calls.append(1) or ([1.0], [1.0]))
    assert calls == [1], "b was the least recently used entry"
    gate.run("c", lambda: pytest.fail("c is cached"))
    assert ForecastGate(cache_entries=0).run("x", lambda: ([1.0], [1.0])) == ([1.0], [1.0])


def test_a_failed_inference_is_not_cached_and_frees_the_model():
    gate = ForecastGate()
    with pytest.raises(ValueError):
        gate.run("k", lambda: (_ for _ in ()).throw(ValueError("boom")))
    assert gate.run("k", lambda: ([1.0], [2.0])) == ([1.0], [2.0])


def test_one_inference_at_a_time_and_concurrent_identical_requests_share_it():
    backend = SlowBackend()
    backend.release.clear()
    gate = ForecastGate(max_waiting=8, queue_seconds=10)
    days = history(("30.00", "3.00"), ("60.00", "6.00"), ("0", "0"))
    other = history(("31.00", "3.00"), ("60.00", "6.00"), ("0", "0"))
    results = []

    def request(series):
        key = ForecastGate.key(backend.model_id, series, 2)
        results.append(gate.run(key, lambda: backend.predict(series, 2)))

    threads = [
        threading.Thread(target=request, args=(series,)) for series in (days, days, days, other)
    ]
    for thread in threads:
        thread.start()
    assert backend.started.wait(5)
    deadline = time.monotonic() + 5
    while gate.stats()["waiting"] < 3 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert gate.stats()["waiting"] == 3
    backend.release.set()
    for thread in threads:
        thread.join(10)
    assert backend.most_running == 1
    assert backend.calls == 2, "three identical requests cost one inference"
    assert len(results) == 4
    assert gate.stats()["hits"] == 2


def test_a_full_queue_refuses_at_once_and_a_waiting_request_gives_up_on_time():
    backend = SlowBackend()
    backend.release.clear()
    gate = ForecastGate(max_waiting=1, queue_seconds=0.3)
    holder = threading.Thread(
        target=lambda: gate.run("held", lambda: backend.predict(history(("1", "1")), 1))
    )
    holder.start()
    assert backend.started.wait(5)

    outcome = {}

    def waiter():
        started = time.monotonic()
        try:
            gate.run("waiting", lambda: pytest.fail("must not run"))
        except BackendBusy:
            outcome["waited"] = time.monotonic() - started

    waiting = threading.Thread(target=waiter)
    waiting.start()
    deadline = time.monotonic() + 5
    while gate.stats()["waiting"] < 1 and time.monotonic() < deadline:
        time.sleep(0.005)
    started = time.monotonic()
    with pytest.raises(BackendBusy):
        gate.run("third", lambda: pytest.fail("must not run"))
    assert time.monotonic() - started < 0.2, "a full queue answers immediately"
    waiting.join(5)
    assert 0.25 <= outcome["waited"] < 2
    backend.release.set()
    holder.join(5)
    assert backend.calls == 1
    assert gate.stats()["refused"] == 2
    assert gate.stats()["waiting"] == 0


def test_a_request_never_waits_past_its_deadline_and_never_runs_after_it():
    backend = SlowBackend()
    backend.release.clear()
    gate = ForecastGate(queue_seconds=30)
    holder = threading.Thread(
        target=lambda: gate.run("held", lambda: backend.predict(history(("1", "1")), 1))
    )
    holder.start()
    assert backend.started.wait(5)
    started = time.monotonic()
    with pytest.raises(BackendBusy):
        gate.run("late", lambda: pytest.fail("must not run"), deadline=time.monotonic() + 0.2)
    assert 0.15 <= time.monotonic() - started < 2
    with pytest.raises(BackendBusy):
        gate.run("expired", lambda: pytest.fail("must not run"), deadline=time.monotonic() - 1)
    backend.release.set()
    holder.join(5)
    # The model is free again, and a deadline in the future is no obstacle.
    assert gate.run("fresh", lambda: ([1.0], [1.0]), deadline=time.monotonic() + 5) == (
        [1.0],
        [1.0],
    )


def test_scenario_adjustments_reuse_the_prediction_and_change_the_result():
    backend = SlowBackend()
    with TestClient(create_app(settings=Settings(backend="chronos"), backend=backend)) as client:
        plain = client.post("/v1/forecast", json=payload())
        raised = client.post("/v1/forecast", json=payload(income_adjustment="10"))
        changed = client.post("/v1/forecast", json=payload(first_income="31.00"))
        longer = client.post("/v1/forecast", json=payload(days=3))
    assert [plain.status_code, raised.status_code, changed.status_code, longer.status_code] == [
        200
    ] * 4
    assert backend.calls == 3, "the adjusted scenario reused the first prediction"
    assert Decimal(plain.json()["points"][0]["income"]) == Decimal("30.00")
    assert Decimal(raised.json()["points"][0]["income"]) == Decimal("33.00")
    assert Decimal(changed.json()["points"][0]["income"]) == Decimal("31.00")
    assert len(longer.json()["points"]) == 3


def test_busy_model_answers_503_with_retry_after_and_expired_deadline_header_is_honoured():
    backend = SlowBackend()
    backend.release.clear()
    settings = Settings(backend="chronos", max_waiting=0, queue_seconds=5)
    with TestClient(create_app(settings=settings, backend=backend)) as client:
        holder = threading.Thread(target=lambda: client.post("/v1/forecast", json=payload()))
        holder.start()
        assert backend.started.wait(5)
        busy = client.post("/v1/forecast", json=payload(first_income="45.00"))
        backend.release.set()
        holder.join(5)
        assert busy.status_code == 503
        assert busy.headers["retry-after"] == "5"
        assert "45" not in busy.text
        expired = client.post(
            "/v1/forecast",
            json=payload(first_income="46.00"),
            headers={"X-Billie-Deadline-Ms": "0"},
        )
        assert expired.status_code == 503
        ignored = client.post(
            "/v1/forecast",
            json=payload(first_income="47.00"),
            headers={"X-Billie-Deadline-Ms": "soon"},
        )
        assert ignored.status_code == 200
    assert backend.calls == 2


def test_average_backend_is_not_gated():
    with TestClient(create_app(settings=Settings(backend="average"))) as client:
        assert client.app.state.gate is None
        response = client.post(
            "/v1/forecast", json=payload(), headers={"X-Billie-Deadline-Ms": "0"}
        )
    assert response.status_code == 200


def test_preload_loads_the_model_at_startup_only_when_asked():
    class Warmable(SlowBackend):
        def __init__(self):
            super().__init__()
            self.warmed = threading.Event()

        def warm(self):
            self.warmed.set()

    backend = Warmable()
    with TestClient(
        create_app(settings=Settings(backend="chronos", preload=True), backend=backend)
    ):
        assert backend.warmed.wait(5)
    cold = Warmable()
    with TestClient(create_app(settings=Settings(backend="chronos"), backend=cold)):
        pass
    assert not cold.warmed.is_set()
