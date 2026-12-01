devise_for :users, controllers: {
  registrations: "registrations",
  sessions: "sessions",
  passwords: "passwords",
  omniauth_callbacks: "account/oauth/omniauth_callbacks"
}

# One-click email verification (the link in the sign-up email; the token stays in the URL fragment).
get "users/verify-email", to: "email_verifications#show", as: :user_email_verification

devise_scope :user do
  scope :users, as: :users do
    get "session_status", to: "sessions#status"
    post "pre_otp", to: "sessions#pre_otp"
    # The separate verification-code step for accounts with two-factor authentication turned on.
    get "sign_in/code", to: "sessions#two_factor", as: :two_factor_sign_in
    post "sign_in/code", to: "sessions#verify_two_factor"
  end
end

# Google Identity Services One Tap / FedCM: the browser posts the Google ID token here.
post "users/auth/google_one_tap", to: "account/oauth/google_one_tap#create", as: :user_google_one_tap
