# VL2-c adversarial probe for 03be4dcc (ForecastGate). Copy to billieforecast/tests/ in an export and run
# `uv run --frozen pytest -q tests/test_gate_probe.py`.
import math
from datetime import date, timedelta
from decimal import Decimal

from billieforecast.gate import BackendBusy, ForecastGate
from billieforecast.schemas import DailyCashFlow


def history(amounts, start=date(2026, 1, 1)):
    return [
        DailyCashFlow(date=start + timedelta(days=i), income=Decimal(a), expenses=Decimal("0"))
        for i, a in enumerate(amounts)
    ]


def test_key_separates_horizon_model_order_and_scale():
    h = history(["1.10", "2", "3"])
    keys = {
        ForecastGate.key("m", h, 30),
        ForecastGate.key("m", h, 31),
        ForecastGate.key("n", h, 30),
        ForecastGate.key("m", history(["2", "1.10", "3"]), 30),
        ForecastGate.key("m", history(["11", "2", "3"]), 30),
        ForecastGate.key("m", history(["1.1", "2", "3", "0"]), 30),
    }
    assert len(keys) == 6
    # Only the dates differ (another user, another month): the model input is identical, so reuse is correct.
    assert ForecastGate.key("m", h, 30) == ForecastGate.key("m", history(["1.1", "2.00", "3"], date(2025, 6, 1)), 30)


def test_a_non_finite_prediction_is_cached_and_replayed():
    gate = ForecastGate(cache_entries=4)
    calls = []

    def bad():
        calls.append(1)
        return [math.nan], [0.0]

    gate.run("k", bad)
    gate.run("k", bad)
    # Observed behaviour: the second request never reaches the model; generate_forecast then raises
    # BackendUnavailable for every identical request until the entry is evicted.
    assert len(calls) == 1


def test_expired_deadline_is_refused_even_with_a_free_model():
    gate = ForecastGate()
    try:
        gate.run("k", lambda: ([1.0], [1.0]), deadline=0.0)
    except BackendBusy:
        return
    raise AssertionError("expected BackendBusy")
