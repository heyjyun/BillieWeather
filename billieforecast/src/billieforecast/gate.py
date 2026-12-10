import hashlib
import time
from collections import OrderedDict
from collections.abc import Callable
from threading import Lock

from billieforecast.schemas import DailyCashFlow

Prediction = tuple[list, list]


class BackendBusy(RuntimeError):
    """The model is occupied and this request would wait longer than it is allowed to."""


class ForecastGate:
    """Admission control and result reuse in front of a model that runs one inference at a time.

    Without it every request queues on the model lock for as long as it takes, including requests
    whose caller has already given up, and moving a scenario slider repeats an inference whose
    input did not change (adjustments are applied after the prediction).

    * At most `max_waiting` requests wait for the model; the next one is refused at once.
    * A request waits at most `queue_seconds`, and never past the deadline its caller sent.
    * A request whose deadline passed while it waited is dropped before inference starts.
    * Predictions are kept for the last `cache_entries` distinct inputs. The key is a digest of the
      model, the horizon and the daily amounts; dates are not part of the model input. Values stay
      in process memory only.
    """

    def __init__(
        self, *, max_waiting: int = 8, queue_seconds: float = 30.0, cache_entries: int = 256
    ):
        self.max_waiting = max_waiting
        self.queue_seconds = queue_seconds
        self.cache_entries = cache_entries
        self._model = Lock()
        self._state = Lock()
        self._waiting = 0
        self._cache: OrderedDict[str, Prediction] = OrderedDict()
        self.hits = 0
        self.misses = 0
        self.refused = 0

    @staticmethod
    def key(model_id: str | None, history: list[DailyCashFlow], days: int) -> str:
        digest = hashlib.sha256()
        digest.update(f"{model_id}|{days}|".encode())
        for day in history:
            digest.update(f"{day.income.normalize()},{day.expenses.normalize()};".encode())
        return digest.hexdigest()

    def stats(self) -> dict:
        with self._state:
            return {
                "waiting": self._waiting,
                "cached": len(self._cache),
                "hits": self.hits,
                "misses": self.misses,
                "refused": self.refused,
            }

    def run(
        self, key: str, compute: Callable[[], Prediction], deadline: float | None = None
    ) -> Prediction:
        """`deadline` is a time.monotonic() value; None means only the queue limit applies."""
        with self._state:
            cached = self._lookup(key)
            if cached is not None:
                return cached
        # A free model is taken without queueing; `max_waiting` counts only requests behind it.
        acquired = self._model.acquire(blocking=False)
        if not acquired:
            with self._state:
                if self._waiting >= self.max_waiting:
                    self.refused += 1
                    raise BackendBusy("Forecast model is busy.")
                self._waiting += 1
            try:
                patience = self.queue_seconds
                if deadline is not None:
                    patience = min(patience, deadline - time.monotonic())
                acquired = patience > 0 and self._model.acquire(timeout=patience)
            finally:
                with self._state:
                    self._waiting -= 1
        if not acquired:
            with self._state:
                self.refused += 1
            raise BackendBusy("Forecast model is busy.")
        try:
            with self._state:
                # An identical request may have finished while this one waited.
                cached = self._lookup(key)
            if cached is not None:
                return cached
            if deadline is not None and time.monotonic() >= deadline:
                with self._state:
                    self.refused += 1
                raise BackendBusy("Forecast request expired while waiting.")
            incomes, expenses = compute()
            with self._state:
                self.misses += 1
                if self.cache_entries > 0:
                    self._cache[key] = (list(incomes), list(expenses))
                    while len(self._cache) > self.cache_entries:
                        self._cache.popitem(last=False)
            return incomes, expenses
        finally:
            self._model.release()

    def _lookup(self, key: str) -> Prediction | None:
        cached = self._cache.get(key)
        if cached is None:
            return None
        self._cache.move_to_end(key)
        self.hits += 1
        return list(cached[0]), list(cached[1])
