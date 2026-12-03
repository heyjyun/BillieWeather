module Finance
  # Financial Data Hub (module financial_data_hub): Import + Scan + Paste + Connect. Placeholder
  # redirecting to the existing Statement Import page until the Hub view itself is built.
  class DataHubController < BaseController
    def index
      redirect_to finance_statements_path
    end
  end
end
