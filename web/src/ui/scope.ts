// Lifetimes as objects. A run lasts from one `initialize` to the next; a
// field switch from its start to the next switch or the end of its run.
// Work that began inside one asks its scope, after each await, whether the
// lifetime is still the one it began in (`guard`, `live`), and what a
// lifetime leaves behind is registered with it (`onEnd`) rather than kept in
// a list somewhere else.

/** What an overtaken piece of work rejects with. It is an `AbortError`, so
 * every caller that already lets an abort pass quietly lets this pass too. */
export class Superseded extends DOMException {
  constructor() {
    super("aborted", "AbortError");
  }
}

export interface Scope<End = void> {
  /** The scope's place among its lifetime's, counted from the first: for a
   * key that must not outlive the scope. */
  readonly sequence: number;
  /** False once a newer scope of the same lifetime began, or the one it
   * lives inside ended. */
  readonly live: boolean;
  /** The work's value, or a rejection with `Superseded` when the scope is
   * no longer live once it settles. A rejection of the work itself passes
   * through unchanged: whoever catches it asks `live` first. */
  guard<T>(work: Promise<T>): Promise<T>;
  /** Throws `Superseded` unless the scope is live. */
  check(): void;
  /** Called once, when the scope ends; the last registered runs first. */
  onEnd(cleanup: (end: End) => void): void;
  /** Run the cleanups. Ending twice runs them once. */
  end(end: End): void;
}

/** How a run ends: `hold` keeps the map's picture through the next open. */
export interface RunEnd {
  readonly hold: boolean;
}

/** A lifetime whose scopes follow one another. */
export interface Lifetime<End = void> {
  /** Begin a new scope; the one before it is no longer live, and is ended
   * by whoever began the new one, at the point its order requires. */
  begin(): Scope<End>;
  /** The scope now current. */
  current(): Scope<End>;
}

/** The run lifetime: a run lasts from one `initialize` to the next. */
export interface RunLifetime extends Lifetime<RunEnd> {
  /** Register a cleanup for the end of every run, the current one
   * included; these run in the order registered, before the run's own. */
  onEachEnd(cleanup: (end: RunEnd) => void): void;
}

function makeScope<End>(
  sequence: number,
  isLive: () => boolean,
  each: readonly ((end: End) => void)[],
): Scope<End> & { readonly ended: boolean } {
  const cleanups: ((end: End) => void)[] = [];
  let ended = false;
  const scope = {
    sequence,
    get live() {
      return !ended && isLive();
    },
    get ended() {
      return ended;
    },
    guard<T>(work: Promise<T>): Promise<T> {
      return work.then((value) => {
        scope.check();
        return value;
      });
    },
    check(): void {
      if (!scope.live) throw new Superseded();
    },
    onEnd(cleanup: (end: End) => void): void {
      cleanups.push(cleanup);
    },
    end(end: End): void {
      if (ended) return;
      ended = true;
      for (const cleanup of each) cleanup(end);
      for (const cleanup of cleanups.splice(0).reverse()) cleanup(end);
    },
  };
  return scope;
}

/** The run lifetime. Its first scope stands for the page before any run,
 * so ending it at the first open runs every run's cleanups. */
export function createRunLifetime(): RunLifetime {
  const each: ((end: RunEnd) => void)[] = [];
  let sequence = 0;
  const make = () => {
    const own = sequence;
    return makeScope<RunEnd>(own, () => own === sequence, each);
  };
  let current = make();
  return {
    begin() {
      sequence += 1;
      current = make();
      return current;
    },
    current() {
      return current;
    },
    onEachEnd(cleanup) {
      each.push(cleanup);
    },
  };
}

/** A lifetime inside another's current scope: each scope is live while it
 * is the newest of its own and the outer scope it began in is live. Ending
 * the outer scope ends the inner one. */
export function createInnerLifetime<Outer>(outer: () => Scope<Outer>): Lifetime {
  let sequence = 0;
  const make = (parent: Scope<Outer>) => {
    const own = ++sequence;
    const scope = makeScope<void>(own, () => own === sequence && parent.live, []);
    // The outer end reaches the inner one only where something is waiting
    // on it, so a scope with nothing to end leaves nothing on the outer one.
    const onEnd = scope.onEnd;
    let linked = false;
    scope.onEnd = (cleanup) => {
      if (!linked) {
        linked = true;
        parent.onEnd(() => scope.end());
      }
      onEnd(cleanup);
    };
    return scope;
  };
  let current = make(outer());
  return {
    begin() {
      current = make(outer());
      return current;
    },
    current() {
      return current;
    },
  };
}
