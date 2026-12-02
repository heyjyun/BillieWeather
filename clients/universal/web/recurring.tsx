// Rails serves the Recurring & Bills page's no-JS fallback first (app/views/finance/recurring_rules/
// index.html.erb); this replaces it, same pattern as web/accounts.tsx.
import { createRoot } from "react-dom/client";
import { RecurringPage, type PageData } from "../src/recurring/RecurringPage";
import { webRecurringBackend, type RecurringEndpoints } from "./recurringBackend";

interface Data extends PageData { endpoints: RecurringEndpoints }

const host = document.getElementById("recurring-bills");
if (host) {
  const raw = host.dataset.page;
  if (raw) {
    const data = JSON.parse(raw) as Data;
    const backend = webRecurringBackend(data.endpoints, data.accounts);
    host.replaceChildren();
    createRoot(host).render(<RecurringPage initial={data} backend={backend} />);
  }
}
