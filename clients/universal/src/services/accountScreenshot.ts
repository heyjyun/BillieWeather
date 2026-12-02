// Account screenshots in the Accounts & Assets assistant: recognised text -> account proposals.
//
// Which institution, type and last four digits the screen shows still comes from the shared capture
// parser (public/account-capture.mjs, also used by the website). Which figure is the balance comes
// from the financial reader in finance-core (readAccountScreenshot): it ties every amount to its label
// and never proposes a credit limit, available credit, a minimum payment, a pending or an unlabelled
// amount as the balance, in any interface language. The result is only a proposal; the person reviews
// and confirms before anything is written.
import { readAccountScreenshot, screenshotBalanceText, type AccountScreenshotReading } from "@billie/finance-core";
import { proposeAccounts } from "../../../../public/account-capture.mjs";

export interface ScreenshotProposal { institution: string; type: string; last4: string; date: string; currency: string; amount: string }

export function screenshotProposals(text: string): { proposals: ScreenshotProposal[]; reading: AccountScreenshotReading } {
  const reading = readAccountScreenshot(text);
  const found = proposeAccounts(text, true) as ScreenshotProposal[];
  // A screen showing one account: its balance is the reader's choice, or nothing when it can't tell.
  const proposals = found.map((proposal) => ({
    ...proposal,
    amount: found.length === 1 ? screenshotBalanceText(reading) : "",
    currency: (found.length === 1 && reading.balance?.currency) || proposal.currency,
    last4: proposal.last4 || (reading.identifiers.length === 1 ? reading.identifiers[0].last4 : ""),
  }));
  return { proposals, reading };
}
