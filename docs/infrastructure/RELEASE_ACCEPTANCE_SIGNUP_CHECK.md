# Verified sign-up release check

The Production release smoke requires the verified web registration page (HTTP 200), its pinned
Identity endpoint and the email-verification controls rendered by Rails. Redirects, an unverified
registration form and generic 200 responses fail. The separate Identity health and configuration
checks still apply. No Production registration or login was performed.

## Original finding

## The check (`stage_acceptance`, `ops/release.sh:197`)

```sh
code="$(http "$BILLIE_PROD_API_URL/users/sign_up")"; checks+=("web sign-up $code"); [[ "$code" =~ ^30 ]] || { echo "${checks[*]} (website sign-up must be closed)"; return 1; }
```

Requires `GET /users/sign_up` to return a 30x redirect, on the theory that a 200 would mean public,
unverified web sign-up is open in Production.

## Why it's now backwards

`RegistrationsController#refuse_unverified_sign_up` (`app/controllers/registrations_controller.rb`):

```ruby
private def refuse_unverified_sign_up
  if action_name == "new" && IdentitySignUp.available? && !invitation_requested?
    build_resource
    return render "devise/registrations/verified"   # 200, no status given
  end
  return if self.class.web_sign_up_open?
  ...
  redirect_to new_user_session_path, status: :see_other, alert: ...   # 303
end
```

Since the two-stage email-verification rebuild, when the Identity service is up and reachable
(`IdentitySignUp.available?` true) and the request isn't an invitation, `GET /users/sign_up` renders
the new unified verify-then-sign-up page directly with **200** — this is the correct, secure state
(an account still cannot be created without Identity verifying the email first; see
`docs/architecture/email-verification.md`). The 30x redirect path is now what happens when
`IdentitySignUp.available?` is **false** — i.e. when the Identity service is down or misconfigured.

So as written, `stage_acceptance` currently:
- **Fails** a release where Identity is deployed and healthy (200, correct state).
- **Passes** a release where Identity is unreachable (30x, a broken state neither this check nor
  anyone should want released).

This is inverted, not merely stale. It should be caught before it either blocks a good release or
quietly approves a Production rollout with Identity down.
