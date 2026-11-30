# Edge-only origin (docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md). Inert unless BILLIE_ORIGIN_AUTH_SECRET is set.
# Named zz_ so it loads after cors.rb and still ends up first in the stack: a direct request to the
# run.app origin is refused before CORS, sessions or routing see it, and RemoteIp sees the edge's client IP.
require Rails.root.join("lib/billie_origin_guard").to_s

Rails.application.config.middleware.insert_before 0, BillieOriginGuard
