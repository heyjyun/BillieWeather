import logging
import secrets
import threading
import time
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from billieforecast import __version__
from billieforecast.backends import (
    AverageBackend,
    BackendUnavailable,
    ChronosBackend,
    ForecastBackend,
)
from billieforecast.config import Settings
from billieforecast.forecast import generate_forecast
from billieforecast.gate import BackendBusy, ForecastGate
from billieforecast.schemas import ForecastRequest, ForecastResponse

logger = logging.getLogger(__name__)


def create_app(settings: Settings | None = None, backend: ForecastBackend | None = None) -> FastAPI:
    if settings is None:
        settings = Settings()
    if backend is None:
        backend = AverageBackend() if settings.backend == "average" else ChronosBackend(settings)

    # The average baseline is arithmetic: nothing to queue for and nothing worth keeping.
    gate = None
    if backend.name != "average":
        gate = ForecastGate(
            max_waiting=settings.max_waiting,
            queue_seconds=settings.queue_seconds,
            cache_entries=settings.cache_entries,
        )

    @asynccontextmanager
    async def lifespan(_application: FastAPI):
        warm = getattr(backend, "warm", None)
        if settings.preload and callable(warm):
            threading.Thread(target=warm, name="billieforecast-preload", daemon=True).start()
        yield

    application = FastAPI(
        title="BillieForecast",
        version=__version__,
        description="Local cash-flow forecasting using Chronos-2 or an explicit average baseline.",
        lifespan=lifespan,
    )
    application.state.gate = gate

    @application.exception_handler(RequestValidationError)
    async def validation_error_handler(request, error: RequestValidationError) -> JSONResponse:
        # Report invalid fields without echoing financial values or invalid JSON NaN tokens.
        errors = [{key: item[key] for key in ("loc", "msg", "type")} for item in error.errors()]
        return JSONResponse(status_code=422, content={"detail": errors})

    def authorize(x_api_key: Annotated[str | None, Header()] = None) -> None:
        if settings.api_key and (
            x_api_key is None
            or not secrets.compare_digest(x_api_key.encode(), settings.api_key.encode())
        ):
            raise HTTPException(status_code=401, detail="A valid X-API-Key is required.")

    @application.get("/health")
    def health() -> dict:
        return {
            "status": "ok",
            "version": __version__,
            "backend": backend.name,
            "model_loaded": backend.ready,
            "queue": gate.stats() if gate else None,
        }

    @application.get("/ready")
    def ready() -> JSONResponse:
        return JSONResponse(
            status_code=200 if backend.ready else 503,
            content={"ready": backend.ready, "backend": backend.name},
        )

    @application.post(
        "/v1/forecast", response_model=ForecastResponse, dependencies=[Depends(authorize)]
    )
    def forecast(
        request: ForecastRequest,
        x_billie_deadline_ms: Annotated[str | None, Header()] = None,
    ) -> ForecastResponse:
        # How long the caller will still wait, in milliseconds from now (relative, so clocks need
        # not agree). Anything unreadable is ignored: the queue limit still applies.
        deadline = None
        if (
            x_billie_deadline_ms
            and x_billie_deadline_ms.isascii()
            and x_billie_deadline_ms.isdigit()
        ):
            deadline = time.monotonic() + min(int(x_billie_deadline_ms[:9]), 600_000) / 1000

        def predict(history, days):
            if gate is None:
                return backend.predict(history, days)
            key = ForecastGate.key(backend.model_id, history, days)
            return gate.run(key, lambda: backend.predict(history, days), deadline)

        try:
            return generate_forecast(request, backend, predict)
        except BackendBusy:
            raise HTTPException(
                status_code=503,
                detail="Forecast model is busy. Try again shortly.",
                headers={"Retry-After": "5"},
            ) from None
        except BackendUnavailable as error:
            raise HTTPException(status_code=503, detail=str(error)) from None
        except Exception as error:
            # Do not log financial payloads, API keys, or potentially sensitive library errors.
            logger.error("Forecast backend failed (%s)", type(error).__name__)
            raise HTTPException(
                status_code=503,
                detail="Forecast backend unavailable. Check model installation and configuration.",
            ) from None

    return application


app = create_app()
