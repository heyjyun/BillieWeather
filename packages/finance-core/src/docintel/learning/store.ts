// Pure state transitions for adaptive learning. Nothing here reads a clock, a file or a network.
import { CORRECTION_KINDS, LearningError, type AdaptiveState, type CorrectionEvent, type CorrectionKind, type LearnedHint, type LearningScope, type StorageAdapter } from "./types";

export const emptyState = (userId: string): AdaptiveState => ({ version: 1, userId, events: [], revoked: [] });

const live = (state: AdaptiveState): CorrectionEvent[] => {
  const revoked = new Set(state.revoked);
  return state.events.filter((event) => !revoked.has(event.id));
};

export function record(state: AdaptiveState, event: CorrectionEvent): AdaptiveState {
  if (event.userId !== state.userId) throw new LearningError("user_mismatch", "event belongs to another user");
  if (!event.id || !event.signature || !event.value || !CORRECTION_KINDS.includes(event.kind)) throw new LearningError("invalid_event", "event is incomplete");
  if (state.events.some((item) => item.id === event.id)) throw new LearningError("duplicate_event", "event id already recorded");
  return { ...state, events: [...state.events, event] };
}

export function revoke(state: AdaptiveState, eventId: string): AdaptiveState {
  if (!state.events.some((event) => event.id === eventId)) throw new LearningError("unknown_event", "no such event");
  if (state.revoked.includes(eventId)) return state;
  return { ...state, revoked: [...state.revoked, eventId] };
}

/** Removes matching events (and their revocation marks). No filter: everything. */
export function reset(state: AdaptiveState, filter?: { accountId?: string; signature?: string; kind?: CorrectionKind }): AdaptiveState {
  if (!filter || (filter.accountId === undefined && filter.signature === undefined && filter.kind === undefined)) return emptyState(state.userId);
  const matches = (event: CorrectionEvent) =>
    (filter.accountId === undefined || event.accountId === filter.accountId) && (filter.signature === undefined || event.signature === filter.signature) && (filter.kind === undefined || event.kind === filter.kind);
  const events = state.events.filter((event) => !matches(event));
  const kept = new Set(events.map((event) => event.id));
  return { ...state, events, revoked: state.revoked.filter((id) => kept.has(id)) };
}

const eventKeys = (event: CorrectionEvent): CorrectionEvent => ({
  id: event.id, userId: event.userId, ...(event.accountId !== undefined ? { accountId: event.accountId } : {}), signature: event.signature, kind: event.kind,
  value: event.value, previous: event.previous, source: event.source, at: event.at,
});

/** JSON with a fixed key order, so equal states export byte-identical text. */
export function exportState(state: AdaptiveState): string {
  return JSON.stringify({ version: 1, userId: state.userId, events: state.events.map(eventKeys), revoked: [...state.revoked].sort() });
}

export function importState(json: string, userId: string): AdaptiveState {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new LearningError("invalid_state", "not valid JSON"); }
  if (typeof raw !== "object" || raw === null) throw new LearningError("invalid_state", "not an object");
  const data = raw as Record<string, unknown>;
  if (data.version !== 1) throw new LearningError("unsupported_version", "unsupported version");
  if (data.userId !== userId) throw new LearningError("user_mismatch", "export belongs to another user");
  if (!Array.isArray(data.events) || !Array.isArray(data.revoked)) throw new LearningError("invalid_state", "events and revoked must be lists");
  let state = emptyState(userId);
  for (const item of data.events as unknown[]) {
    const e = item as Record<string, unknown>;
    const text = (value: unknown) => typeof value === "string";
    if (typeof item !== "object" || item === null || !text(e.id) || !text(e.userId) || !text(e.signature) || !text(e.kind) || !text(e.value) || !text(e.at)
      || !(e.previous === null || text(e.previous)) || (e.accountId !== undefined && !text(e.accountId)) || (e.source !== "user_confirmed" && e.source !== "user_corrected")) {
      throw new LearningError("invalid_event", "malformed event");
    }
    state = record(state, eventKeys(e as unknown as CorrectionEvent));
  }
  const ids = new Set(state.events.map((event) => event.id));
  for (const id of data.revoked as unknown[]) {
    if (typeof id !== "string" || !ids.has(id)) throw new LearningError("invalid_state", "revoked id is not an event");
    state = revoke(state, id);
  }
  return state;
}

interface Group { value: string; support: CorrectionEvent[]; contradictions: number }

/** Evidence for one kind among `events` (already filtered to one signature and scope), in recorded order. */
function evaluate(events: readonly CorrectionEvent[], order: ReadonlyMap<string, number>, scope: LearnedHint["scope"]): LearnedHint | null {
  const values = [...new Set(events.map((event) => event.value))];
  const groups: Group[] = values.map((value) => {
    const support = events.filter((event) => event.value === value);
    const oldest = Math.min(...support.map((event) => order.get(event.id) ?? 0));
    const contradictions = events.filter((event) => event.value !== value && (order.get(event.id) ?? 0) > oldest).length;
    return { value, support, contradictions };
  });
  // A hint needs two supporters, and support must beat contradictions by two. This also means one wrong correction
  // never activates anything and a contradiction needs two further confirmations to be outvoted.
  const active = groups.filter((group) => group.support.length >= 2 && group.support.length - group.contradictions >= 2);
  if (active.length === 0) return null;
  const net = (group: Group) => group.support.length - group.contradictions;
  active.sort((a, b) => net(b) - net(a));
  if (active.length > 1 && net(active[0]) === net(active[1])) return null;
  const best = active[0];
  return { kind: events[0].kind, value: best.value, scope, support: best.support.length, contradictions: best.contradictions, eventIds: best.support.map((event) => event.id) };
}

/**
 * The hints that may be used for a document with this layout signature. Account-scoped knowledge outranks user-scoped
 * knowledge: when the account has any evidence for a kind, only the account's verdict counts (even if it is "none").
 */
export function hintsFor(state: AdaptiveState, scope: LearningScope, signature: string): LearnedHint[] {
  if (scope.userId !== state.userId) return [];
  const order = new Map(state.events.map((event, index) => [event.id, index] as const));
  const pool = live(state).filter((event) => event.signature === signature);
  const hints: LearnedHint[] = [];
  for (const kind of CORRECTION_KINDS) {
    const ofKind = pool.filter((event) => event.kind === kind);
    if (ofKind.length === 0) continue;
    const account = scope.accountId !== undefined ? ofKind.filter((event) => event.accountId === scope.accountId) : [];
    const hint = account.length > 0 ? evaluate(account, order, "account") : evaluate(ofKind, order, "user");
    if (hint) hints.push(hint);
  }
  return hints;
}

/** Keeps every user's state strictly apart; copies on the way in and out so callers cannot alias it. */
export class InMemoryStorage implements StorageAdapter {
  private readonly states = new Map<string, string>();

  load(userId: string): AdaptiveState | null {
    const json = this.states.get(userId);
    return json === undefined ? null : importState(json, userId);
  }

  save(userId: string, state: AdaptiveState): void {
    if (state.userId !== userId) throw new LearningError("user_mismatch", "state belongs to another user");
    this.states.set(userId, exportState(state));
  }

  delete(userId: string): void {
    this.states.delete(userId);
  }
}
