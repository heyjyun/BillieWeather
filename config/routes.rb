Rails.application.routes.draw do
  get "/", to: "public/home#index", as: :billie_home
  # Explore Demo: a fresh synthetic account for this browser (Finance::DemoAccount). POST only (CSRF-protected).
  post "/demo", to: "demo#create", as: :demo
  get "/about", to: "public/home#about", as: :billie_about
  get "/features", to: "public/home#features", as: :billie_features
  get "/download", to: "public/home#download", as: :billie_download
  get "/support", to: redirect("/features#support")
  get "/privacy", to: "public/home#policy", defaults: {policy: "privacy"}
  get "/terms", to: "public/home#policy", defaults: {policy: "terms"}
  # Keep bookmarks from the six-language marketing site valid after the Rails cutover.
  get "/:locale(/:page)", constraints: {locale: /en|es|ja|ko|zh-CN|zh-TW/, page: /about|features|support|download/},
    to: redirect { |params, _request| "/#{params[:page]}?locale=#{params[:locale]}" }
  # Payment QR images are only served here, after an authorization check.
  get "/support/payment-methods/:key/qr", to: "community/payment_qr_codes#show", as: :community_payment_qr,
    constraints: {key: /alipay|wechat_pay|zelle|venmo/}

  # Support admin: a separate area, not part of the app. Not linked from public pages or
  # the app sidebar; type /supportadmin. Admins with an explicit operator grant only, after signing in;
  # everyone else gets a 404. /admin itself is left free for other tools.
  scope "supportadmin", module: :admin, as: :admin do
    get "/", to: "home#index", as: :root
    resource :account_sync, only: :show, controller: "account_sync", path: "account-sync" do
      post :export
      post :preview
      get "runs/:id", action: :inspect_run, as: :run
      post "runs/:id/apply", action: :apply, as: :apply
      post "runs/:id/rollback", action: :rollback, as: :rollback
    end
    # Membership: people, honor badges, and who may see the payment QR codes.
    get "community", to: "community#index", as: :community
    scope "community", as: "community" do
      resources :users, only: :show, controller: "community_users" do
        resources :honors, only: :create, controller: "community_honors" do
          patch :revoke, on: :member
        end
        resource :support_access, only: [:create, :destroy], controller: "community_support_accesses"
      end
    end
    # BillieWeather AI: plans, allowances, model prices and routing (no client update needed).
    get "ai", to: "ai_catalog#index", as: :ai_catalog
    patch "ai/plans/:key", to: "ai_catalog#update_plan", as: :ai_plan, constraints: {key: /[a-z0-9_]{2,30}/}
    post "ai/prices", to: "ai_catalog#upsert_price", as: :ai_prices
    post "ai/grants", to: "ai_catalog#grant_plan", as: :ai_grant
    # Payment methods: QR uploads and which methods appear in the support modal.
    resources :payment_methods, only: [:index, :update], param: :key, path: "payment-methods",
      constraints: {key: /alipay|wechat_pay|zelle|venmo/} do
      delete :qr, on: :member, action: :remove_qr
    end
  end
  get "/up", to: "rails/health#show", as: :billie_health
  get "/up/schema", to: BillieSchemaVersion::Endpoint, as: :billie_schema_version
  get "/__billie/dev-status", to: "dev_runtime#show" if Rails.env.development?
  get "/users/google/region", to: "google_regions#new", as: :new_google_region
  post "/users/google/region", to: "google_regions#create", as: :google_region

  namespace :finance, path: "app" do
    get "/", to: "dashboard#index", as: :dashboard
    resources :statements, only: [:index, :create, :update, :destroy] do
      get :sample, on: :collection
      post :preview, on: :collection
    end
    resources :statement_drafts, only: [:show, :destroy] do
      post :confirm, on: :member
    end
    resources :transactions, only: [:index, :edit, :update] do
      post :batch, on: :collection
    end
    # Multi-source capture and reconciliation (docs/architecture/receipt-capture-and-reconciliation.md).
    resources :receipts, only: [:index, :create, :show, :update] do
      member do
        get :file
        post :record
        post :link
        patch :dismiss
        patch :reopen
        patch :not_duplicate
        patch :mark_duplicate
      end
    end
    patch "receipts/matches/:match_id/:decision", to: "receipts#decide", as: :receipt_match_decision, constraints: {decision: /confirm|reject|undo|reconsider/}
    resources :capture_tokens, only: [:create, :destroy]
    post "reconciliation/relationships", to: "reconciliation#decide", as: :relationship_decision
    get "reconciliation", to: "reconciliation#show", as: :reconciliation
    # Financial Data Hub (spec: Financial Data Hub V3): the single Import/Scan/Paste/Connect entry
    # point that replaces the standalone Statement Import and Receipt Scan nav entries (module
    # financial_data_hub). Placeholder until the Hub view itself is built; redirects to the existing
    # Statement Import page so nothing 404s.
    get "data-hub", to: "data_hub#index", as: :data_hub
    # Default Mode / Manual Mode (progressive disclosure; see Finance::ManualWorkspace).
    patch "mode", to: "modes#update", as: :mode
    get "manual", to: "manual#show", as: :manual
    patch "manual/book", to: "manual#update_book", as: :manual_book
    # Manual bookkeeping (docs/architecture/finance-domain-spec.md): accounts, entries of every kind,
    # trash, operation log, review lists, dimensions, budgets, recurring entries and reports.
    resource :next_steps, only: [:show, :update], controller: :next_steps
    post "accounts/capture/undo", to: "account_captures#undo", as: :undo_account_capture
    post "accounts/capture", to: "account_captures#create", as: :account_capture
    post "accounts/screenshot", to: "account_captures#screenshot", as: :account_screenshot
    resources :accounts, only: [:index, :new, :create, :edit, :update, :destroy] do
      patch :reorder, on: :collection
      member do
        patch :archive
        patch :unarchive
        patch :move
        post :adjust
        patch :currency_display
      end
    end
    resources :entries, only: [:new, :create, :edit, :update, :destroy] do
      post :preview_quick, on: :collection
      member do
        patch :restore
        delete :purge
      end
    end
    get "trash", to: "entries#trash", as: :trash
    get "activity", to: "audit_events#index", as: :activity
    post "activity/:batch_id/undo", to: "audit_events#undo", as: :undo_activity
    get "review/income", to: "reviews#income", as: :review_income
    patch "review/income/:id", to: "reviews#reclassify", as: :reclassify_income
    get "review/semantic", to: "reviews#semantic", as: :review_semantic
    post "review/semantic/:id/link", to: "reviews#link_reimbursement", as: :link_reimbursement
    post "review/semantic/:id/reject", to: "reviews#reject_reimbursement", as: :reject_reimbursement
    delete "review/semantic/:id/link", to: "reviews#unlink_reimbursement", as: :unlink_reimbursement
    get "review/duplicates", to: "reviews#duplicates", as: :review_duplicates
    patch "review/duplicates/:id", to: "reviews#resolve_duplicate", as: :resolve_duplicate
    scope "lists/:list", constraints: {list: /merchants|projects|tags/}, as: :dimension do
      get "/", to: "dimensions#index", as: :index
      post "/", to: "dimensions#create", as: :create
      patch ":id", to: "dimensions#update", as: :update
      delete ":id", to: "dimensions#destroy", as: :destroy
      post ":id/merge", to: "dimensions#merge", as: :merge
    end
    resources :budgets, only: [:index, :create, :update, :destroy]
    resources :recurring_rules, path: "recurring", only: [:index, :new, :create, :edit, :update, :destroy] do
      post :post_due, on: :collection
      patch :toggle, on: :member
    end
    resource :ledger_report, only: :show, path: "reports", controller: :ledger_reports
    resources :categories, only: [:index, :create, :update, :destroy] do
      post :ai_categorize, on: :collection
      patch :arrange, on: :collection
      post :add_suggested, on: :collection
      member do
        patch :move
        patch :reorder
        patch :expand
        post :merge
      end
    end
    resources :category_proposals, only: [] do
      member do
        post :approve
        post :dismiss
      end
    end
    resources :bank_accounts, only: :update
    resource :forecast, only: :show, controller: :forecast
    resources :forecast_feedbacks, only: [:create, :update, :destroy]
    # Data Loop B: confirm/dispute/withdraw one expected future event behind a forecast snapshot.
    resources :forecast_assumptions, only: [:update, :destroy]
    # Forecast Performance tab (docs/architecture/cash-flow-forecast-2.md §10): always available,
    # independent of the Receivables Risk flag below.
    get "forecast/performance", to: "forecast_performance#show", as: :forecast_performance
    # Data Loop D/E feedback withdrawal: "stop applying this learned adjustment."
    post "forecast/performance/reject_pattern", to: "forecast_performance#reject_pattern", as: :forecast_performance_reject_pattern
    # Receivables Risk and Scenario Analysis tabs (docs/architecture/receivables-risk.md). The routes do
    # not exist (404) while Finance::Receivables is off.
    constraints(->(_request) { Finance::Receivables.enabled? }) do
      get "forecast/scenarios", to: "forecast_scenarios#show", as: :forecast_scenarios
      resources :receivables, only: :index do
        post :explain, on: :collection
      end
      resources :receivable_invoices, only: [:new, :create, :edit, :update, :destroy] do
        member do
          post :payment
          post :write_off
        end
      end
    end
    resource :report, only: :show, controller: :reports do
      get :download
    end
    resource :financial_data, only: :destroy, controller: :financial_data
    resource :profile, only: :update
    # Feature Library (Settings › Feature Library): which modules the sidebar shows. View preferences only.
    resource :fx, only: [:show, :update], controller: :fx do
      post :refresh
      post :pocket
      post :evidence
    end
    # Settings › Features & Sidebar is the Feature Library (the URL it always had).
    get "settings/features", to: "settings#show", defaults: {category: "features"}, as: :feature_library
    post "settings/features/reset", to: "feature_library#reset", as: :reset_feature_library
    patch "settings/sidebar", to: "feature_library#reorder", as: :sidebar_order
    patch "settings/features/:id", to: "feature_library#update", as: :feature_library_module, constraints: {id: /[a-z_]{2,40}/}
    # Transactions › Add & Sync: every way to bring transactions in (links to the existing tools).
    get "add", to: "add_sync#show", as: :add_sync
    get "data", to: "settings#data", as: :data_management
    # BillieWeather AI settings (docs/architecture/ai-runtime.md). The website has no AI Connections:
    # no page, switch, provider, key or endpoint routes (docs/architecture/ai-architecture-v2.md §4).
    scope "settings/ai", controller: :ai_settings, as: :ai_settings do
      patch "language", action: :update_language, as: :language
      patch "preferences", action: :update_preferences, as: :preferences
      post "subscription", action: :subscribe, as: :subscribe
      post "subscription/cancel", action: :cancel_subscription, as: :cancel_subscription
      post "subscription/resume", action: :resume_subscription, as: :resume_subscription
    end
    resource :settings, only: [:show, :update], controller: :settings do
      patch :nickname
      post :dismiss_nickname_prompt
      patch :database_name
      patch :password
      delete :sessions
      patch "rules/:rule_id", action: :update_rule, as: :update_rule
      delete "rules/:rule_id", action: :remove_rule, as: :remove_rule
      patch :supporter_recognition
      post :password_reset
    end
    # The Settings Center's seven tabs, one page each (Finance::SettingsRegistry).
    get "settings/:category", to: "settings#show", as: :settings_category,
      constraints: {category: /features|transactions|appearance|account|data|privacy|language/}
    # Website-only labels and review decisions for local database METADATA. Nothing here
    # reaches a device or touches financial data.
    resources :local_devices, only: :update, param: :device_id, controller: :local_devices
    patch "local_database_reports/:id/review", to: "local_devices#review", as: :review_local_database_report
    delete "local_database_reports", to: "local_devices#remove", as: :remove_local_database_reports
    resource :insights, only: :show, controller: :insights do
      post :generate
      post :chat, defaults: {format: :json}
      # Ask Billie with BillieWeather Financial Tools (Ai::Agent): answers plus change proposals the
      # person confirms through the command bar's execute endpoint. Nothing is applied here.
      post :agent, defaults: {format: :json}
    end
    resource :tax_preparation, only: :show, path: "tax", controller: :tax_preparation do
      post :generate
    end
    # The global Ask Billie panel (docs/architecture/ask-billie-global.md). 404 while its flag is off.
    scope "assistant", controller: :assistant, as: :assistant, defaults: {format: :json} do
      get "/", action: :show
      post "messages", action: :create, as: :messages
      put "messages/:id/rating", action: :rate, as: :message_rating
      delete "messages/:id/rating", action: :rate
      delete "messages", action: :destroy
      patch "permission", action: :update_permission, as: :permission
      # Rights of access and erasure over the whole Ask Billie history (every book).
      get "history/export", controller: :assistant_history, action: :export, as: :history_export
      delete "history/messages/:id", controller: :assistant_history, action: :destroy_message, as: :history_message
      delete "history", controller: :assistant_history, action: :destroy_all, as: :history
    end
    post "assistant/stream", to: "assistant_streams#create", as: :assistant_stream
    # The command bar's trusted side (JSON only). The browser parses; these re-check and run.
    scope "command", controller: :commands, as: :command, defaults: {format: :json} do
      get :context
      post :preview
      post :execute
      post :undo
    end
  end

  # See `config/routes/*.rb` to customize these configurations.
  draw "concerns"
  draw "devise"
  draw "sidekiq"
  draw "avo"

  # `collection_actions` is automatically super scaffolded to your routes file when creating certain objects.
  # This is helpful to have around when working with shallow routes and complicated model namespacing. We don't use this
  # by default, but sometimes Super Scaffolding will generate routes that use this for `only` and `except` options.
  collection_actions = [:index, :new, :create] # standard:disable Lint/UselessAssignment

  # This helps mark `resources` definitions below as not actually defining the routes for a given resource, but just
  # making it possible for developers to extend definitions that are already defined by the `bullet_train` Ruby gem.
  # TODO Would love to get this out of the application routes file.
  extending = {only: []}

  scope module: "public" do
    # To keep things organized, we put non-authenticated controllers in the `Public::` namespace.
    # The root `/` path is routed to `Public::HomeController#index` by default. You can set it
    # to whatever you want by doing something like this:
    # root to: "my_new_root_controller#index"
  end

  namespace :webhooks do
    namespace :incoming do
      namespace :oauth do
        # 🚅 super scaffolding will insert new oauth provider webhooks above this line.
      end
    end
  end

  # API for the desktop and mobile apps (clients/universal): sign-in, account preferences,
  # the person's web financial data (download, statement upload for the Data page's database
  # transfers, delete one statement or the whole cloud database after a typed confirmation).
  scope "api/client/v1", module: "client_api/v1", as: "client_api_v1", defaults: {format: :json} do
    resource :session, only: [:create, :destroy]
    # Passwordless "Sign in with Google" in the apps: a single-use assertion from services/identity-api.
    post "session/google", to: "sessions#google", as: :google_session
    post "session/revocations", to: "sessions#revoke_by_digest", as: :session_revocations
    delete "sessions", to: "sessions#destroy_others", as: :other_sessions
    resource :account, only: [:show, :update]
    get "about", to: "about#show", as: :about
    resource :assistant_preferences, only: [:show, :update], controller: :assistant_preferences
    get "finance/fx", to: "fx#show", as: :fx
    # Read-only Receivables Risk Analysis (404 while Finance::Receivables is off).
    get "finance/receivables", to: "receivables#show", as: :finance_receivables, constraints: ->(_request) { Finance::Receivables.enabled? }
    resource :module_preferences, only: [:show, :update], controller: :module_preferences
    # BillieWeather AI status, the person's AI settings, plan and usage, for the apps (no providers,
    # connections or credentials), and Settings › Language › AI responses.
    if Rails.env.development?
      get "learning", to: "learning#show"
      %w[start heartbeat complete cancel configure rollback].each do |operation|
        post "learning/#{operation}", to: "learning##{operation}"
      end
      get "intelligence", to: "intelligence#show"
      post "intelligence/evaluate", to: "intelligence#evaluate"
      get "credential_registry", to: "credential_registry#show"
      delete "credential_registry/:id", to: "credential_registry#destroy"
      put "credential_registry/layers/:tier", to: "credential_registry#assign"
    end
    get "ai", to: "ai#show", as: :ai
    patch "ai/language", to: "ai#update_language", as: :ai_language
    patch "ai/ask_billie_permission", to: "ai#update_ask_billie_permission", as: :ai_ask_billie_permission
    # Read-only copy of the person's web financial data for the app's local database.
    # One-way metadata from the app about its local databases (names, sizes, counts; never financial
    # content). The website only displays it. There is deliberately no route that commands a device.
    put "devices/:device_id/databases/:database_id", to: "local_databases#upsert", as: :local_database
    delete "devices/:device_id/databases/:database_id", to: "local_databases#destroy"
    delete "devices/:device_id", to: "local_databases#purge", as: :local_device
    get "finance", to: "finance#show", as: :finance
    patch "finance", to: "finance#rename", as: :finance_rename
    delete "finance", to: "finance#destroy_all", as: :finance_destroy_all
    post "finance/statements", to: "finance#create_statement", as: :finance_statement_import
    get "finance/statements", to: "finance#statements", as: :finance_statements
    delete "finance/statements/:id", to: "finance#destroy_statement", as: :finance_statement
    get "finance/transactions", to: "finance#transactions", as: :finance_transactions
    get "finance/rules", to: "finance#rules", as: :finance_rules
    get "finance/categories", to: "finance#categories", as: :finance_categories
    post "finance/categorize", to: "finance#categorize", as: :finance_categorize
    # Receipt capture from the apps (bearer session) and iOS Shortcuts / Siri (receipt-only capture token).
    post "finance/receipts", to: "receipts#create", as: :finance_receipts
    get "finance/receipts/:id", to: "receipts#show", as: :finance_receipt
  end

  namespace :api do
    draw "api/v1"
    # 🚅 super scaffolding will insert new api versions above this line.
  end

  namespace :account do
    shallow do
      # The account root `/` path is routed to `Account::Dashboard#index` by default. You can set it
      # to whatever you want by doing something like this:
      # root to: "some_other_root_controller#index", as: "dashboard"

      # user-level onboarding tasks.
      namespace :onboarding do
        # routes for standard onboarding steps are configured in the `bullet_train` gem, but you can add more here.
      end

      # user specific resources.
      resources :users, extending do
        namespace :oauth do
          # 🚅 super scaffolding will insert new oauth providers above this line.
        end

        # routes for standard user actions and resources are configured in the `bullet_train` gem, but you can add more here.
      end

      # team-level resources.
      resources :teams, extending do
        # routes for many teams actions and resources are configured in the `bullet_train` gem, but you can add more here.

        # add your resources here.

        resources :invitations, extending do
          # routes for standard invitation actions and resources are configured in the `bullet_train` gem, but you can add more here.
        end

        resources :memberships, extending do
          # routes for standard membership actions and resources are configured in the `bullet_train` gem, but you can add more here.
        end

        namespace :integrations do
          # 🚅 super scaffolding will insert new integration installations above this line.
        end
      end
    end
  end
end
