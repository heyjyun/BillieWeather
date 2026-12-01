# Demo Data Studio (docs/architecture/demo-data-studio.md). Web only. Loaded by config/initializers/demo_studio.rb
# after config/routes.rb. Every action answers 404 to anyone but the one authorized account (DemoStudio::Access).
Rails.application.routes.draw do
  scope "demo-studio", module: "demo_studio", as: "demo_studio" do
    get "/", to: "workspaces#index", as: :root
    post "verification", to: "verifications#create", as: :verification
    get "verification", to: "verifications#show", as: :verification_link
    post "verification/confirm", to: "verifications#confirm", as: :confirm_verification
    post "return", to: "sessions#return_to_studio", as: :return
    # Workspace switcher (DemoStudio::Context): choose the dataset the product shows; never changes the sign-in.
    post "context", to: "contexts#create", as: :context
    delete "context", to: "contexts#personal"
    resources :workspaces, only: [:create, :show, :destroy] do
      member do
        post :reset
        post :activate
        post :evaluate
        post :open
        get :ground_truth
        # DemoStudio::ImportRun: status (JSON), the next steps, cancel and retry.
        get :import
        post :work
        post :cancel_import
        post :retry_import
      end
    end
  end
end
