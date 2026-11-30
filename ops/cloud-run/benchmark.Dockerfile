ARG APP_IMAGE
FROM ${APP_IMAGE}
COPY ops/cloud-run/benchmark.sh ops/cloud-run/benchmark.rb /fixtures/
CMD ["/fixtures/benchmark.sh"]
