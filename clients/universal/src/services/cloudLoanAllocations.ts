import { API_ORIGIN } from "./account";

export interface CloudPendingLoan {
  event_id: number;
  loan: string;
  payer: string;
  day: string;
  payment: string;
  currency: string;
  revision: string;
}
export interface AllocationCommand {
  event_id: number;
  revision: string;
  client_key: string;
  interest: string;
  fees?: string;
  escrow?: string;
  confirmed: true;
}
export class LoanAllocationResponseError extends Error {
  constructor(readonly status: number) {
    super("cloud_loan_allocation_" + status);
  }
}
const endpoint = API_ORIGIN + "/api/client/v1/finance/loan-allocations";
export async function fetchCloudLoans(
  token: string,
  owner: string,
): Promise<CloudPendingLoan[]> {
  const response = await fetch(endpoint, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new LoanAllocationResponseError(response.status);
  const result = await response.json();
  if (
    typeof result.owner_id !== "string" ||
    owner !== "id:" + result.owner_id ||
    !Array.isArray(result.pending) ||
    !result.pending.every(
      (p: CloudPendingLoan) =>
        p &&
        Number.isSafeInteger(p.event_id) &&
        p.event_id > 0 &&
        typeof p.loan === "string" &&
        typeof p.payer === "string" &&
        /^\d{4}-\d\d-\d\d$/.test(p.day) &&
        /^\d+(\.\d+)?$/.test(p.payment) &&
        /^[A-Z]{3}$/.test(p.currency) &&
        /^[a-f0-9]{64}$/.test(p.revision),
    )
  )
    throw new Error("invalid_cloud_loan_review");
  return result.pending;
}
export async function sendCloudAllocation(
  token: string,
  command: AllocationCommand,
): Promise<void> {
  const { event_id, revision, client_key, interest, fees, escrow, confirmed } =
    command;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      event_id,
      revision,
      client_key,
      interest,
      fees,
      escrow,
      confirmed,
    }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new LoanAllocationResponseError(response.status);
  const receipt = await response.json();
  if (receipt.event_id !== event_id || typeof receipt.replayed !== "boolean")
    throw new Error("invalid_cloud_loan_receipt");
}
