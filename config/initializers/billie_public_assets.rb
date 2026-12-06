# Content-versioned URLs for the hand-written files in public/ (lib/billie_public_assets.rb).
# Views use `billie_public_asset_path("/billie.css")`; the middleware answers versioned requests
# with an immutable Cache-Control only when the version matches the file this process serves.
require Rails.root.join("lib/billie_public_assets").to_s

Rails.application.config.middleware.insert 0, BilliePublicAssets::Middleware

ActiveSupport.on_load(:action_view) do
  define_method(:billie_public_asset_path) { |path| BilliePublicAssets.path(path) }
end
