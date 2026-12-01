module BillieCommand
  module Handlers
    # navigation.open: only destinations in Registry::PAGES, resolved to same-site paths by the server.
    class NavigationOpen < Base
      def run(step)
        page = step.params["page"]
        module_id = Registry::PAGE_MODULES[page]
        raise Refused, "module_unavailable" if module_id && !Finance::ModuleCatalog.enabled?(module_id)
        Outcome.new(card: {type: "navigation", page: page, url: url(Registry::PAGES.fetch(page).to_sym)})
      end
    end
  end
end
