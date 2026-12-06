# Private Beta trial accounts (Production, no Postmark)

Public registration is closed (`BILLIE_PUBLIC_REGISTRATION=closed`, Identity `REGISTRATION_ENABLED=false`) and Postmark is
suspended. A trial account is therefore created only by the owner, by hand, on request. Nothing here is automatic: a
request to yzhou63@chicagobooth.edu creates nothing until the owner decides to run step 2.

## What exists, and what does not

| Need | Exists? |
| --- | --- |
| Owner creates a standard account without email | Yes: `bin/rails billie:accounts:provision` (`lib/tasks/billie_official_accounts.rake`) |
| Trial user sets their own password through an email link | No: password reset by email is hidden and refused while mail is suspended (`docs/operations/PRIVATE_BETA_MAIL.md`) |
| Trial user signs in with Google without a password | No: Google for an existing address requires that account's password first (`GoogleSignIn::LinkRequired`; Identity `link_required`). Google sign-up is closed |
| Force a password change at first sign-in | No |
| Owner-side delete or suspend command | No dedicated one; use the revocation step below |

So there is no fully self-service secure path today. The smallest option that reuses existing code: the owner provisions
the account with a one-time random password that nobody else has seen, hands it over on a private channel (in person,
or an end-to-end encrypted message, never email or a ticket), and the trial user changes it at first sign-in
(Settings, Password; it needs the current password and signs out every other session). After that, the user may link
Google from the sign-in page (password first, then Google), which is the existing flow. The one-time password is a shared
secret only until that first change; ask the user to do it immediately and treat an unchanged password as unused.

## 1. Decide

The owner approves each request personally. Check the address and the person. Do not provision from an inbox rule,
script, form or bot.

## 2. Create the account

Follow "Creating an account" in `docs/operations/AUTHORIZED_OPERATIONS.md` (Production database URL read from Secret
Manager into this process only). Generate the password into a 0600 file, never into argv, Git, docs or logs:

```sh
umask 077; pw="$SCRATCH/pw"
python3 -c 'import secrets,string;a=string.ascii_letters+string.digits+"!@#%^*-_";print("".join(secrets.choice(a) for _ in range(20)))' > "$pw"
DATABASE_URL=<production owner URL> RAILS_ENV=production BILLIE_ACCOUNT_PASSWORD_FILE="$pw" \
  bin/rails billie:accounts:provision TARGET=production EMAIL=person@example.com VERIFIED=1 NICKNAME="Person" LOCALE=en
```

The task refuses a wrong environment (`billie_release.target` must say production) and an address that already has an
account, enforces the Devise length and breach checks, and creates the standard user, personal team and membership. It
prints user id, team id and email status only. Read the password from `$pw` once to pass it on, then `rm -P "$pw"`.
Use `VERIFIED=1` only for an address the owner has confirmed belongs to the approved person (it records an
administrator verification; it never grants Developer Access).

The user does not choose a region at provisioning; they pick it on first sign-in, as after sign-up.

## 3. Hand over

Send the address and the one-time password through the private channel, with the sign-in URL. Ask for the password change
at once. Never reuse a password between accounts.

## 4. Revoke or close the account

Neutralizes the account: replaces the password with an unknown random value, unlinks Google, and revokes every web and app
session. The account and its data remain; nobody can sign in, and email reset is unavailable while Postmark is suspended.

```sh
cat > "$SCRATCH/revoke.rb" <<'RUBY'
require Rails.root.join("lib/tasks/billie_official_accounts.rake") if false
user = User.find_by!(email: ENV.fetch("EMAIL").strip.downcase)
ActiveRecord::Base.transaction do
  secret = SecureRandom.base58(40) + "aA1!"
  user.update!(password: secret, password_confirmation: secret, google_uid: nil) # also revokes sessions (password_changed)
  UserSession.revoke_all!(user, reason: "signed_out_elsewhere")
  puts({user_id: user.id, revoked: true}.to_json)
end
RUBY
DATABASE_URL=<production owner URL> RAILS_ENV=production EMAIL=person@example.com bin/rails runner "$SCRATCH/revoke.rb"
rm -P "$SCRATCH/revoke.rb"
```

Before running against Production, confirm the URL points at Production (`SELECT environment FROM billie_release.target`
returns `production`). Deleting the data is a separate decision: the user can delete their own account in Settings,
Privacy; there is no owner-side delete command. If a team invitation was used instead, delete the invitation (Account,
Team, Invitations) before the person registers.

## Not covered

Existing trial users can still invite a person to their team, and that person may register with the invited address
(deliberate: addressed invitations stay open, restricted to the invited address). Delete unwanted invitations, or ask the
owner to change this policy, if trials must stay strictly owner-provisioned.
