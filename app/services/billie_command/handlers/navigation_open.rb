require "cgi"

module BillieCommand
  module Handlers
    # navigation.open: only destinations in Registry::PAGES, resolved to same-site paths by the server.
    # On the Reports page, tab/request become the URL hash the Reports Studio reads client-side
    # (#library|#builder|#my, optionally "?request=<encoded>" to run Build with AI immediately);
    # this is app-internal routing state, never a server-trusted redirect target.
    class NavigationOpen < Base
      def run(step)
        page = step.params["page"]
        module_id = Registry::PAGE_MODULES[page]
        raise Refused, "module_unavailable" if module_id && !Finance::ModuleCatalog.enabled?(module_id)
        url = url(Registry::PAGES.fetch(page).to_sym)
        url += reports_fragment(step.params) if page == "reports"
        Outcome.new(card: {type: "navigation", page: page, url: url})
      end

      private

      def reports_fragment(params)
        tab = params["tab"]
        request = params["request"]
        tab = "builder" if tab.nil? && request
        return "" unless Registry::REPORTS_TABS.include?(tab)
        fragment = "##{tab}"
        fragment += "?request=#{CGI.escape(request)}" if request
        fragment
      end
    end
  end
end
