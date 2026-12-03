import type { RuleBackend, RuleBook, RuleFields, RuleResult } from "../categories/standingRulesModel";
import { API_ORIGIN } from "./account";

export function cloudTagRules(getToken: () => string | null, cache: (book: RuleBook) => Promise<void>): RuleBackend {
  async function request<T>(suffix: string, method: string, body?: object): Promise<T> {
    const token = getToken();
    if (!token) throw new Error("signed_out");
    const response = await fetch(API_ORIGIN + "/api/client/v1/finance/tag-rules" + suffix, {
      method,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error("rule_changed");
    return (await response.json()) as T;
  }
  const key = (id: string) => {
    if (!/^\d+$/.test(id)) throw new Error("invalid");
    return "/" + id;
  };
  return {
    async read() {
      const book = await request<RuleBook>("", "GET");
      await cache(book);
      return book;
    },
    save(id, fields, revision) {
      const { tag_id, merchant_key, category, bank_account_id, project_id, active }: RuleFields = fields;
      return request<RuleResult>(id ? key(id) : "", id ? "PATCH" : "POST", {
        tag_rule: { tag_id, merchant_key, category, bank_account_id, project_id, active },
        revision,
      });
    },
    async remove(id, revision) {
      await request(key(id), "DELETE", { revision });
    },
    async undo(id) {
      if (!/^[\da-f-]{36}$/i.test(id)) throw new Error("invalid");
      await request("/undo/" + id, "POST");
    },
  };
}
