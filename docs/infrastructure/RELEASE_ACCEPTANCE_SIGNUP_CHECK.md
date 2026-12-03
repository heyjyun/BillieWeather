# `ops/release.sh` acceptance check is inverted since the Identity sign-up rebuild

Documenting only — not modifying `ops/release.sh`. Release gates are never self-edited; this is for
owner review and approval of a replacement criterion.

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

## Proposed replacement (for owner approval, not applied)

Check for the new 200 "verified" page instead of a redirect, with the existing Identity `/health`
check (line 201 of this same function) as the real signal of a healthy state:

```sh
code="$(http "$BILLIE_PROD_API_URL/users/sign_up")"; checks+=("web sign-up $code")
[[ "$code" == 200 || "$code" =~ ^30 ]] || { echo "${checks[*]} (unexpected sign-up response)"; return 1; }
```

i.e. accept either terminal state (200 = Identity-gated verify page, 30x = closed/invitation-only
fallback) and rely on the existing Identity `/health` check plus `ops/production_features.py check`
to catch an actually-broken deployment, rather than keying release acceptance on which of those two
legitimate states `/users/sign_up` happens to be in. A stricter alternative, if the owner wants the
acceptance check itself to assert the page content rather than just the status code, would fetch the
body and assert it contains the verify-page's distinguishing text instead of a generic `http` status
check — flagging that option rather than choosing it, since `ops/release.sh`'s other checks are all
status-code-only today and introducing body assertions is a larger, separate change.

## Status

Found and documented 2026-12-02 during the consolidated database migration integration (unrelated to
that work; flagged per explicit owner request to review this line). Not fixed. No release has been
run or blocked by this session as a result of this finding.
