# Two policies (PWA-059).
#
# ENFORCED, below: only what cannot break a page: no plugins, no <base> redirection of links and scripts, no
# framing by other sites. These three need no knowledge of what a page loads.
#
# REPORT-ONLY, lib/billie_csp_report_only.rb: the strict policy (default-src 'self', script-src, style-src,
# connect-src, frame-src, form-action and the rest), sent as Content-Security-Policy-Report-Only on every HTML
# page with report-uri /csp-reports. Browsers block nothing for it and report what they would have blocked; the
# reports are log lines "[csp-report] ...". It is not enforced yet because:
#   - script-src: Bullet Train's layouts and theme (gem views) carry inline scripts without nonces;
#   - style-src: views carry style="" attributes and scripts set inline styles;
#   - form-action: Chromium applies it to the redirect that follows a form post, so the Google sign-in button,
#     Stripe, and any post that ends on another host must all be listed first;
#   - connect-src, frame-src, img-src, font-src, worker-src: not yet observed on every page (reports, OCR, charts).
# Move a directive from the report-only policy to the enforced one when the log shows no violation for it.
#
# Google Identity Services (One Tap / FedCM, public/billie-google-one-tap.js) needs nothing in the enforced
# policy. The report-only policy lists exactly Google's documented sources, and nothing broader:
#   script-src  https://accounts.google.com/gsi/client
#   frame-src   https://accounts.google.com/gsi/
#   connect-src https://accounts.google.com/gsi/
#   style-src   https://accounts.google.com/gsi/style
# FedCM uses the identity-credentials-get permission, whose default allowlist is 'self'; the sign-in pages are
# top-level documents, so config/initializers/permissions_policy.rb must simply not disable it.
require Rails.root.join("lib/billie_csp_report_only").to_s

Rails.application.configure do
  config.content_security_policy do |policy|
    policy.object_src :none
    policy.base_uri :self
    policy.frame_ancestors :self
  end

  # Outside Rails' own CSP middleware, never inside it: ActionDispatch::ContentSecurityPolicy::Middleware adds
  # nothing to a response that already carries a Content-Security-Policy-Report-Only header, so a report-only
  # header added further in would silently drop the enforced policy above (test/integration/page_structure_test.rb
  # and content_security_policy_test.rb catch that). Here the enforced header is set first, on the way out, and
  # this adds the report-only one next to it. It also answers POST /csp-reports itself.
  config.middleware.insert_before ActionDispatch::ContentSecurityPolicy::Middleware, BillieCspReportOnly,
    identity_url: -> { IdentitySignUp.public_url }
end

# Be sure to restart your server when you modify this file.

# Define an application-wide content security policy.
# See the Securing Rails Applications Guide for more information:
# https://guides.rubyonrails.org/security.html#content-security-policy-header

# Rails.application.configure do
#   config.content_security_policy do |policy|
#     policy.default_src :self, :https
#     policy.font_src    :self, :https, :data
#     policy.img_src     :self, :https, :data
#     policy.object_src  :none
#     policy.script_src  :self, :https
#     policy.style_src   :self, :https
#     # Specify URI for violation reports
#     # policy.report_uri "/csp-violation-report-endpoint"
#   end
#
#   # Generate session nonces for permitted importmap, inline scripts, and inline styles.
#   config.content_security_policy_nonce_generator = ->(request) { request.session.id.to_s }
#   config.content_security_policy_nonce_directives = %w(script-src style-src)
#
#   # Automatically add `nonce` to `javascript_tag`, `javascript_include_tag`, and `stylesheet_link_tag`
#   # if the corresponding directives are specified in `content_security_policy_nonce_directives`.
#   # config.content_security_policy_nonce_auto = true
#
#   # Report violations without enforcing the policy.
#   # config.content_security_policy_report_only = true
# end
