// Rails serves the Categories page's no-JS fallback first (app/views/finance/categories/index.html.erb);
// this replaces it, same pattern as web/recurring.tsx.
import { createRoot } from "react-dom/client";
import { CategoriesPage } from "../src/categories/CategoriesPage";
import { pageDataFromJson, webCategoriesBackend, type CategoriesEndpoints } from "./categoriesBackend";

const host = document.getElementById("categories-app");
if (host) {
  const raw = host.dataset.page;
  if (raw) {
    const json = JSON.parse(raw) as { endpoints: CategoriesEndpoints };
    const data = pageDataFromJson(json);
    const backend = webCategoriesBackend(json.endpoints);
    host.replaceChildren();
    createRoot(host).render(<CategoriesPage initial={data} backend={backend} />);
  }
}
