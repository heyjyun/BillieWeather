# Accounts & Assets redesign routes (docs/architecture/accounts-redesign.md). Kept in its own file,
# appended after config/routes.rb by config/initializers/accounts_redesign.rb, the same pattern this
# repo already uses for Tax, Demo Studio and Login History — so this feature never needs a claim on
# the shared config/routes.rb.
Rails.application.routes.draw do
  namespace :finance, path: "app" do
    get "institutions/search", to: "institutions#search", as: :institution_search
    post "institutions/custom", to: "institutions#create_custom", as: :institution_create_custom
    resources :user_institutions, only: [:index, :update, :destroy], path: "institutions/personal" do
      member { post :merge }
    end

    resources :account_categories, only: [:index, :create, :update, :destroy] do
      member { post :move }
    end
    post "account_categories/restore_defaults", to: "account_categories#restore_defaults", as: :restore_default_account_categories

    resources :account_tags, only: [:index, :create, :update, :destroy] do
      member { post :merge }
    end

    get "market_data/prices", to: "market_data#prices", as: :market_data_prices
    get "market_data/assets", to: "market_data#assets", as: :market_data_assets

    # Settings → Transactions & Classification Rules panels (HTML forms, same pattern as the existing
    # rules/:rule_id routes on this same resource in config/routes.rb — kept here only because this
    # feature never touches that shared file).
    resource :settings, only: [], controller: :settings do
      patch "institutions/:institution_id", action: :rename_user_institution, as: :rename_user_institution
      post "institutions/:institution_id/merge", action: :merge_user_institution, as: :merge_user_institution
      delete "institutions/:institution_id", action: :remove_user_institution, as: :remove_user_institution

      patch "account_categories/:category_id", action: :rename_account_category, as: :rename_account_category
      delete "account_categories/:category_id", action: :remove_account_category, as: :remove_account_category
      post "account_categories/restore_defaults", action: :restore_account_category_defaults, as: :restore_account_category_defaults

      patch "account_tags/:tag_id", action: :rename_account_tag, as: :rename_account_tag
      delete "account_tags/:tag_id", action: :remove_account_tag, as: :remove_account_tag
    end
  end

  scope "api/client/v1", module: "client_api/v1", as: "client_api_v1", defaults: {format: :json} do
    get "institutions/search", to: "institutions#search", as: :institution_search
    get "market_data/prices", to: "market_data#prices", as: :market_data_prices

    resources :user_institutions, only: [:index, :create, :update, :destroy] do
      member { post :merge }
    end
    resources :account_categories, only: [:index, :create, :update, :destroy] do
      member { post :move }
    end
    post "account_categories/restore_defaults", to: "account_categories#restore_defaults", as: :restore_default_account_categories
    resources :account_tags, only: [:index, :create, :update, :destroy] do
      member { post :merge }
    end
  end
end
