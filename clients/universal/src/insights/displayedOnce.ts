// "displayed" means a card was shown at least once. The Insights pages used to record it on every list
// refresh (each visit, each view switch), one POST per card; Production answered 57% of those with 429
// (2026-12-06). This remembers, for the browser tab's session, which cards were already recorded. The
// website reloads the page on every navigation, so the memory lives in sessionStorage (falling back to
// memory when storage is unavailable). Card ids are unique per server; the key includes the origin the
// cards came from, so switching servers or accounts never suppresses another account's cards.
const KEY = "billie.insights.displayed";
const LIMIT = 500;
const memory = new Map<string, string[]>();

function read(scope: string): string[] {
  const remembered = memory.get(scope) ?? [];
  try {
    const raw = sessionStorage.getItem(`${KEY}:${scope}`);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      const stored = parsed.filter((id): id is string => typeof id === "string");
      return [...stored, ...remembered.filter(id => !stored.includes(id))];
    }
  } catch { /* storage unavailable: memory only */ }
  return remembered;
}

function write(scope: string, ids: string[]) {
  memory.set(scope, ids);
  try { sessionStorage.setItem(`${KEY}:${scope}`, JSON.stringify(ids)); } catch { /* memory only */ }
}

/** The ids of `cards` not yet recorded as displayed in this session; marks them recorded. */
export function newlyDisplayed(scope: string, cards: ReadonlyArray<{id: string}>): string[] {
  const seen = read(scope);
  const known = new Set(seen);
  const fresh = cards.map(card => card.id).filter((id, index, all) => !known.has(id) && all.indexOf(id) === index);
  if (fresh.length) write(scope, [...seen, ...fresh].slice(-LIMIT));
  return fresh;
}

export function resetDisplayed() {
  memory.clear();
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(`${KEY}:`)) sessionStorage.removeItem(key);
    }
  } catch { /* memory only */ }
}
