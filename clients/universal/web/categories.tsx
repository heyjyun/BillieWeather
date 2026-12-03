// Rails serves the Categories page's no-JS fallback first (app/views/finance/categories/index.html.erb);
// this replaces it, same pattern as web/recurring.tsx.
import { createRoot } from "react-dom/client";
import { CategoriesPage, type PageData } from "../src/categories/CategoriesPage";
import { webCategoriesBackend, type CategoriesEndpoints } from "./categoriesBackend";

interface Data extends PageData { endpoints: CategoriesEndpoints }

const host = document.getElementById("categories-app");
if (host) {
  const raw = host.dataset.page;
  if (raw) {
    const data = JSON.parse(raw) as Data;
    const backend = webCategoriesBackend(data.endpoints);
    host.replaceChildren();
    createRoot(host).render(<CategoriesPage initial={data} backend={backend} />);
  }
}
