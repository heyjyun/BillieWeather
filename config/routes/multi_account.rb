# Multi-Account 1.0 (docs/architecture/multi-account.md §2.2). Appended by config/initializers/multi_account.rb.
Rails.application.routes.draw do
  scope "users/accounts", controller: "multi_accounts" do
    get "/", action: :index, as: :multi_accounts
    post "switch", action: :switch, as: :switch_multi_account
    post "add", action: :add, as: :add_multi_account
    delete "/", action: :destroy_all, as: :sign_out_all_multi_accounts
    delete ":user_id", action: :destroy, as: :multi_account, constraints: {user_id: /\d+/}
  end
end
