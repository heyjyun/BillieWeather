// Account screenshots in the Accounts & Assets assistant: recognised text -> account proposals.
//
// Which institution, type and last four digits the screen shows still comes from the shared capture
// parser (public/account-capture.mjs, also used by the website). Which figure is the balance comes
// from the financial reader in finance-core (readAccountScreenshot): it ties every amount to its label
// and never proposes a credit limit, available credit, a minimum payment, a pending or an unlabelled
// amount as the balance, in any interface language. The result is only a proposal; the person reviews
// and confirms before anything is written.
import { readAccountScreenshot, type AccountScreenshotReading } from "@billie/finance-core";
import { proposeAccounts } from "../../../../public/account-capture.mjs";

export interface ScreenshotProposal { institution: string; type: string; last4: string; date: string; currency: string; amount: string }

export function screenshotProposals(text: string): { proposals: ScreenshotProposal[]; reading: AccountScreenshotReading } {
  const reading = readAccountScreenshot(text);
  // proposeAccounts already takes a screenshot's balance from the same reader (never a limit or available credit).
  return { proposals: proposeAccounts(text, true) as ScreenshotProposal[], reading };
}
