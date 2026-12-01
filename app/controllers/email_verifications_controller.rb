# GET /users/verify-email — the page the one-click verification email links to.
#
# The single-use token travels in the URL fragment (#token=...), which browsers never send to a server,
# so it is absent from Rails, proxy and CDN logs and from Referer headers. Loading this page changes
# nothing: the page script posts the token to Identity, automatically only when this browser started the
# registration, otherwise after one button press, so email security scanners that open links cannot
# activate accounts. Verification never signs anyone in here; see docs/architecture/email-verification.md.
class EmailVerificationsController < ApplicationController
  layout "billie"

  def show
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Robots-Tag"] = "noindex"
  end
end
