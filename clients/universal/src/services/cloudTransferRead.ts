// Reads the person's cloud book for a transfer they started on the Data page, with everything the financial
// transfer contract carries (docs/architecture/financial-transfer-contract.md): GET only, never a request body,
// and only the person's own BillieWeather account. Also asks the server which contract versions it accepts, so
// an upload never sends lifecycle facts to a server that would ignore them.
import { decimalToCents, type FxTransactionQuote } from "@billie/finance-core";
import type { Category, Currency, MerchantRule } from "@billie/shared-types";
import { API_ORIGIN, AccountError } from "./account";
import { randomId } from "./ids";
import { TRANSFER_LINK_TYPES, UUID, type TransferAllocation, type TransferLink, type TransferRow } from "./financialTransfer";
import type { TransferData, TransferStatement, WebCategory } from "./store";
import { webLifecycle } from "./webSync";

const FINANCE = `${API_ORIGIN}/api/client/v1/finance`;

async function get<T>(path: string, token: string, missing?: () => T): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${FINANCE}${path}`, { method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, credentials: "omit", cache: "no-store" });
  } catch {
    throw new AccountError("offline");
  }
  if (response.status === 404 && missing) return missing();
  if (response.status === 401) throw new AccountError("unauthorized");
  if (response.status === 429) throw new AccountError("rate_limited");
  if (!response.ok) throw new AccountError("unknown");
  return (await response.json()) as T;
}

/** The transfer contract versions the server accepts. A server from before the contract accepts version 1 only. */
export async function fetchTransferContract(token: string): Promise<number[]> {
  const summary = await get<{ transfer_contract?: { supported?: unknown } }>("", token);
  const supported = summary.transfer_contract?.supported;
  return Array.isArray(supported) && supported.every((version) => Number.isSafeInteger(version)) ? (supported as number[]) : [1];
}

interface CloudRow {
  id: number; uuid?: string; statement_id: number; booked_on: string; description: string; original_description?: string; amount: string; category: Category;
  kind?: string; tax_review: boolean; excluded: boolean; source_currency?: string | null; settlement_fx?: FxTransactionQuote | null; confirmed_fx?: FxTransactionQuote | null;
  merchant_id?: number | null; project_id?: number | null; tag_ids?: number[]; settled_into_id?: number | null; settled_into_uuid?: string | null; reverses_uuid?: string | null;
  note?: string | null; category_source?: string; settlement_allocations?: Array<Record<string, unknown>>;
  links?: Array<{ type?: unknown; to_uuid?: unknown; amount?: unknown; status?: unknown; decided_by?: unknown }>;
}

const optionalText = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
const optionalUuid = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : null);

/** Everything in the cloud book, as it travels: statements with their rows, lifecycle and relationships. */
export async function readCloudTransfer(token: string): Promise<TransferData> {
  const [{ statements }, { rules }, dimensions] = await Promise.all([
    get<{ statements: Array<{ id: number; filename: string; currency: Currency; sha256: string; closing_balance: string | null; closing_balance_on: string | null; imported_at: string }> }>("/statements", token),
    get<{ rules: Array<{ merchant_key: string; income: boolean; category: MerchantRule["category"] }> }>("/rules", token),
    get<{ categories?: unknown; tree?: unknown; merchants?: unknown; projects?: unknown; tags?: unknown }>("/categories", token, () => ({})),
  ]);
  const cloudRows: CloudRow[] = [];
  let afterId = 0;
  for (let page = 0; page < 500; page += 1) {
    const body = await get<{ transactions: CloudRow[]; next_after_id: number | null }>(`/transactions?after_id=${afterId}`, token);
    for (const row of body.transactions) {
      if (!Number.isSafeInteger(row.id) || row.id <= (cloudRows.at(-1)?.id ?? 0)) throw new AccountError("unknown");
      cloudRows.push(row);
    }
    if (!body.next_after_id) break;
    // A truncated or looping page sequence is not the whole book: transfer nothing rather than part of a statement.
    if (page === 499 || !Number.isSafeInteger(body.next_after_id) || body.next_after_id <= afterId || body.next_after_id !== body.transactions.at(-1)?.id) throw new AccountError("unknown");
    afterId = body.next_after_id;
  }

  const nameOf = (list: unknown) => new Map((Array.isArray(list) ? list : []).flatMap((item: { id?: unknown; name?: unknown }) => (typeof item?.id === "number" && typeof item.name === "string" ? [[item.id, item.name] as const] : [])));
  const merchants = nameOf(dimensions.merchants);
  const projects = nameOf(dimensions.projects);
  const tags = nameOf(dimensions.tags);
  // A server from before the contract sends no identifier a relationship could use: one is made up for this transfer.
  const uuidOf = new Map(cloudRows.map((row) => [row.id, optionalUuid(row.uuid) ?? randomId()]));
  const downloaded = new Set(uuidOf.values());
  const sharedSettlements = new Map<string, number>();
  for (const row of cloudRows) for (const a of row.settlement_allocations ?? []) {
    const id = optionalUuid(a?.settlement_uuid);
    if (id) sharedSettlements.set(id, (sharedSettlements.get(id) ?? 0) + 1);
  }

  // The server names every row's denomination; the statement's own currency travels as "none stated" (null), as a
  // local book states it, so an upload never turns an absent value into a stated one.
  const statementCurrency = new Map(statements.map((s) => [s.id, s.currency as string]));
  const rows = new Map<number, TransferRow[]>();
  const links = new Map<number, TransferLink[]>();
  const refused = new Map<number, number>();
  const omitted = new Map<number, number>();
  const bump = (map: Map<number, number>, key: number) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const row of cloudRows) {
    const lifecycle = webLifecycle(row as unknown as Record<string, unknown>);
    // A status this build does not know (PWA-201): the row is not guessed, and its statement does not travel without it.
    if (lifecycle === null) { bump(refused, row.statement_id); continue; }
    const uuid = uuidOf.get(row.id)!;
    const raw = row.settlement_allocations ?? [];
    const allocations: TransferAllocation[] | undefined = lifecycle?.allocations?.map((a, index) => {
      const shared = optionalUuid(raw[index]?.settlement_uuid);
      const parts = a.settlement_parts ?? (shared ? sharedSettlements.get(shared) : undefined) ?? 1;
      return {
        settled_amount: a.settled_amount, settled_currency: a.settled_currency, settlement_date: String(a.settlement_date), original_amount: a.original_amount ?? null,
        rate: a.rate ?? null, rate_from: a.rate_from ?? null, rate_source: (a.rate_source ?? "none") as TransferAllocation["rate_source"],
        fee_amount: optionalText(raw[index]?.fee_amount), bank_reference: optionalText(raw[index]?.bank_reference),
        source: optionalUuid(raw[index]?.source_uuid), settlement: parts > 1 ? shared : null,
        ...(parts > 1 && shared ? { settlement_parts: parts } : {}),
      };
    });
    // The entry a bank row settled may be a website manual entry, which devices do not receive: the row is then live.
    const target = optionalUuid(row.settled_into_uuid) ?? (row.settled_into_id != null ? uuidOf.get(row.settled_into_id) ?? null : null);
    const known = target !== null && downloaded.has(target);
    if ((row.settled_into_id != null || row.settled_into_uuid) && !known) bump(omitted, row.statement_id);
    const list = rows.get(row.statement_id) ?? [];
    list.push({
      bookedOn: row.booked_on, description: row.description, amountCents: decimalToCents(row.amount), category: row.category, taxReview: row.tax_review, excluded: row.excluded,
      kind: row.kind, originalDescription: row.original_description, uuid,
      sourceCurrency: row.source_currency == null || row.source_currency === statementCurrency.get(row.statement_id) ? null : row.source_currency,
      ...(lifecycle ? { lifecycle: {
        originalAmount: lifecycle.originalAmount, originalCurrency: lifecycle.originalCurrency, bankPostingStatus: lifecycle.bankPostingStatus, settlementStatus: lifecycle.settlementStatus,
        reconciliationStatus: lifecycle.reconciliationStatus, settledAmount: lifecycle.settledAmount, settledCurrency: lifecycle.settledCurrency, settledOn: lifecycle.settledOn,
      } } : {}),
      ...(allocations?.length ? { allocations } : {}),
      ...(row.settlement_fx || row.confirmed_fx ? { fx: { settlement: row.settlement_fx ?? null, confirmed: row.confirmed_fx ?? null } } : {}),
      settledInto: known ? target : null, reverses: optionalUuid(row.reverses_uuid),
      categorySource: typeof row.category_source === "string" ? row.category_source : undefined, note: optionalText(row.note),
      merchant: row.merchant_id != null ? merchants.get(row.merchant_id) ?? null : null, project: row.project_id != null ? projects.get(row.project_id) ?? null : null,
      tags: (row.tag_ids ?? []).flatMap((id) => (tags.has(id) ? [tags.get(id)!] : [])),
    });
    rows.set(row.statement_id, list);
    for (const link of row.links ?? []) {
      const to = link.to_uuid == null ? null : optionalUuid(link.to_uuid);
      const valid = (TRANSFER_LINK_TYPES as readonly unknown[]).includes(link.type) && (link.to_uuid == null || to !== null) &&
        ["suggested", "confirmed", "rejected"].includes(String(link.status)) && ["user", "rule", "auto", "ai"].includes(String(link.decided_by)) && (link.amount == null || typeof link.amount === "string");
      if (!valid) { if (link.type !== "duplicate_of") bump(omitted, row.statement_id); continue; }
      const statementLinks = links.get(row.statement_id) ?? [];
      statementLinks.push({ type: link.type as TransferLink["type"], from: uuid, to, amountCents: link.amount == null ? null : decimalToCents(link.amount as string), status: link.status as TransferLink["status"], decidedBy: link.decided_by as TransferLink["decidedBy"] });
      links.set(row.statement_id, statementLinks);
    }
  }
  const tree = dimensions.tree;
  return {
    statements: statements.map((s): TransferStatement => ({
      filename: s.filename, currency: s.currency, sha256: s.sha256, closingBalanceCents: s.closing_balance === null ? null : decimalToCents(s.closing_balance),
      closingBalanceOn: s.closing_balance_on, importedAt: s.imported_at, rows: rows.get(s.id) ?? [], links: links.get(s.id) ?? [],
      relationshipsOmitted: omitted.get(s.id) ?? 0,
      ...(refused.has(s.id) ? { refusal: { reason: "unknown_lifecycle" as const, rows: refused.get(s.id)! } } : {}),
    })),
    rules: rules.map((rule) => ({ merchantKey: rule.merchant_key, income: rule.income, category: rule.category })),
    categories: Array.isArray(dimensions.categories) ? dimensions.categories.filter((name): name is string => typeof name === "string") : [],
    ...(Array.isArray(tree) ? { tree: tree.flatMap((entry: unknown): WebCategory[] => {
      const item = entry as Partial<WebCategory> | null;
      return item && typeof item.name === "string" && (item.parent === null || typeof item.parent === "string") ? [item as WebCategory] : [];
    }) } : {}),
  };
}
