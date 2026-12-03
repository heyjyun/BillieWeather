type NarrativeBlock =
  | { kind: "heading" | "text"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "table"; header: string[]; rows: string[][] };

export function narrativeBlocks(answer: string): NarrativeBlock[];
export function renderNarrative(node: HTMLElement, answer: string): void;
export function monthlyLabels(layout: unknown): string[] | null;
export function renderMonthly(node: HTMLElement, labels: string[], currency: string, rows: {month: string; income: string; expenses: string}[]): void;
export function readEvents(response: Response, onEvent: (event: string, payload: Record<string, unknown>) => void): Promise<void>;
