import { describe, expect, it, vi } from "vitest";
import { createInnerLifetime, createRunLifetime, Superseded } from "../../web/src/app/scope";

describe("the run lifetime", () => {
  it("is the open counter: a scope is live while the counter holds its value", () => {
    const page = { initializeSequence: 0 };
    const runs = createRunLifetime(page);
    const first = runs.current();
    expect(first.sequence).toBe(0);
    const second = runs.begin();
    expect(page.initializeSequence).toBe(1);
    expect(second.sequence).toBe(1);
    expect(first.live).toBe(false);
    expect(second.live).toBe(true);
    expect(runs.current()).toBe(second);
    // A counter moved by hand moves the current scope with it.
    page.initializeSequence = 5;
    expect(second.live).toBe(false);
    expect(runs.current().sequence).toBe(5);
    expect(runs.at(5)).toBe(runs.current());
    expect(runs.at(1).live).toBe(false);
  });

  it("guards a value: it passes while live and rejects with Superseded after", async () => {
    const runs = createRunLifetime({ initializeSequence: 0 });
    const run = runs.begin();
    await expect(run.guard(Promise.resolve(3))).resolves.toBe(3);
    let answer!: (value: number) => void;
    const late = run.guard(new Promise<number>((resolve) => (answer = resolve)));
    runs.begin();
    answer(4);
    const error = await late.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Superseded);
    // Every caller that lets an abort pass lets this pass.
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
    expect(() => run.check()).toThrow(Superseded);
  });

  it("passes a rejection through unchanged, live or not", async () => {
    const runs = createRunLifetime({ initializeSequence: 0 });
    const run = runs.begin();
    let fail!: (error: unknown) => void;
    const work = run.guard(new Promise<number>((_resolve, reject) => (fail = reject)));
    runs.begin();
    fail(new Error("boom"));
    await expect(work).rejects.toThrow("boom");
  });

  it("ends a run once: every run's cleanups in order, then its own last first", () => {
    const runs = createRunLifetime({ initializeSequence: 0 });
    const log: string[] = [];
    runs.onEachEnd(({ hold }) => log.push(`each a ${hold}`));
    runs.onEachEnd(() => log.push("each b"));
    const run = runs.begin();
    run.onEnd(() => log.push("own 1"));
    run.onEnd(() => log.push("own 2"));
    runs.begin();
    run.end({ hold: true });
    run.end({ hold: false });
    expect(log).toEqual(["each a true", "each b", "own 2", "own 1"]);
    expect(run.live).toBe(false);
  });

  it("ends the page before any run with every run's cleanups", () => {
    const runs = createRunLifetime({ initializeSequence: 0 });
    const cleanup = vi.fn();
    runs.onEachEnd(cleanup);
    const before = runs.current();
    runs.begin();
    before.end({ hold: false });
    expect(cleanup).toHaveBeenCalledWith({ hold: false });
  });

  it("gives a run long gone nothing of the page to end", () => {
    const page = { initializeSequence: 3 };
    const runs = createRunLifetime(page);
    const cleanup = vi.fn();
    runs.onEachEnd(cleanup);
    runs.at(1).end({ hold: false });
    expect(cleanup).not.toHaveBeenCalled();
  });
});

describe("an inner lifetime", () => {
  it("is live while it is the newest of its own and its run is live", () => {
    const runs = createRunLifetime({ initializeSequence: 0 });
    const switches = createInnerLifetime(() => runs.current());
    runs.begin();
    const a = switches.begin();
    expect(a.live).toBe(true);
    // A newer open ends it, and a switch begun in the newer run is not it.
    runs.begin();
    expect(a.live).toBe(false);
    const b = switches.begin();
    expect(b.live).toBe(true);
    expect(a.live).toBe(false);
    // A newer switch ends the one before it.
    const c = switches.begin();
    expect(b.live).toBe(false);
    expect(c.live).toBe(true);
    expect(switches.current()).toBe(c);
  });

  it("is ended with the run it began in, where it waits on something", () => {
    const runs = createRunLifetime({ initializeSequence: 0 });
    const switches = createInnerLifetime(() => runs.current());
    const run = runs.begin();
    const inner = switches.begin();
    const cleanup = vi.fn();
    inner.onEnd(cleanup);
    runs.begin();
    run.end({ hold: false });
    expect(cleanup).toHaveBeenCalledOnce();
    inner.end();
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
