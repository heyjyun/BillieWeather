# Only what cannot break a page: no plugins, no <base> redirection of links and scripts, no framing by other
# sites. script-src and style-src need nonces in the Bullet Train layouts first; form-action would stop the
# redirect to Google.
#
# Google Identity Services (One Tap / FedCM, public/billie-google-one-tap.js) needs nothing here today because
# script-src, connect-src, frame-src and style-src are not restricted. When they are introduced, add exactly
# Google's documented source to each of them, and nothing broader:
#   script-src  https://accounts.google.com/gsi/client
#   frame-src   https://accounts.google.com/gsi/
#   connect-src https://accounts.google.com/gsi/
#   style-src   https://accounts.google.com/gsi/style
# FedCM uses the identity-credentials-get permission, whose default allowlist is 'self'; the sign-in pages are
# top-level documents, so config/initializers/permissions_policy.rb must simply not disable it.
Rails.application.configure do
  config.content_security_policy do |policy|
    policy.object_src :none
    policy.base_uri :self
    policy.frame_ancestors :self
  end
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
