/** The cases opened on this device, which the list marks. */

const SEEN_KEY = "xue-seen-cases";

export function seenCases(): ReadonlySet<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function markCaseSeen(id: string): void {
  const seen = seenCases();
  if (seen.has(id)) return;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, id]));
  } catch {
    // The list goes without the mark.
  }
}
