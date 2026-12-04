type NarrativeBlock =
  | { kind: "heading" | "text"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "table"; header: string[]; rows: string[][] };

export function narrativeBlocks(answer: string): NarrativeBlock[];
export function renderNarrative(node: HTMLElement, answer: string): void;
export function monthlyLabels(layout: unknown): string[] | null;
export function renderMonthly(node: HTMLElement, labels: string[], currency: string, rows: {month: string; income: string; expenses: string}[]): void;
export function readEvents(response: Response, onEvent: (event: string, payload: Record<string, unknown>) => void): Promise<void>;

export type BlockAction = { type: "ask"; text: string } | { type: "open_source"; url: string };
export type ResponseBlock = { type: string; v: number; data: Record<string, unknown> };
export type RenderContext = { final?: boolean; historical?: boolean; onAction?: (action: BlockAction) => void };
export const RESPONSE_VERSION: "billie-response/1";
export const ACTIONS: readonly ("ask" | "open_source")[];
export const BLOCK_REGISTRY: Readonly<Record<string, {
  v: number;
  valid(data: unknown): boolean;
  render(node: HTMLElement, data: Record<string, unknown>, context: { historical: boolean; onAction?: (action: BlockAction) => void }): Node;
}>>;
export function responseBlocks(response: unknown): ResponseBlock[];
export function renderResponse(node: HTMLElement, answer: string, response: unknown, context?: RenderContext): number;
