FROM ghcr.io/astral-sh/uv:0.13.7 AS uv
FROM python:3.13-slim-bookworm
WORKDIR /app
COPY --from=uv /uv /usr/local/bin/uv
COPY services/identity-api/pyproject.toml services/identity-api/uv.lock ./
COPY services/identity-api/identity_api ./identity_api
RUN uv sync --frozen --no-dev --no-editable && useradd --create-home --uid 10001 billie
USER billie
CMD ["sh", "-ec", "exec .venv/bin/uvicorn identity_api.main:app --host 0.0.0.0 --port \"$PORT\" --workers \"${UVICORN_WORKERS:-1}\" --no-access-log"]
