import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DecodeChannel } from "../../web/src/app/session";
import type { ZarrHubEndpoint } from "../../web/src/decode/zarr/protocol";

/** A hub worker that records what it is sent and lets the test answer. */
class FakeHub {
  static spawned: FakeHub[] = [];
  posted: unknown[] = [];
  terminated = 0;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor() {
    FakeHub.spawned.push(this);
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated += 1;
  }
  emit(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

/** A fresh copy of the module, so each case starts with no hubs. */
async function opener(cores: number): Promise<(endpoint?: ZarrHubEndpoint) => DecodeChannel> {
  vi.stubGlobal("navigator", { hardwareConcurrency: cores });
  vi.resetModules();
  const { openZarrHubChannel } = await import("../../web/src/decode/zarr/channel");
  return openZarrHubChannel;
}

/** What one channel was handed, in order. */
function listen(channel: DecodeChannel): unknown[] {
  const heard: unknown[] = [];
  channel.onmessage = (event) => heard.push(event.data);
  return heard;
}

describe("a pin's channels on shared workers", () => {
  beforeEach(() => {
    FakeHub.spawned = [];
    vi.stubGlobal("Worker", FakeHub);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts at most four hubs and gives the next channel to the least loaded", async () => {
    const open = await opener(8);
    for (let index = 0; index < 6; index += 1) open();
    expect(FakeHub.spawned).toHaveLength(4);
    // One channel each until every hub has one, then round again.
    expect(FakeHub.spawned.map((hub) => hub.posted)).toEqual([
      [
        { kind: "open", channel: 1 },
        { kind: "open", channel: 5 },
      ],
      [
        { kind: "open", channel: 2 },
        { kind: "open", channel: 6 },
      ],
      [{ kind: "open", channel: 3 }],
      [{ kind: "open", channel: 4 }],
    ]);
  });

  it("opens a column store's channel as one", async () => {
    const open = await opener(2);
    open("columns");
    expect(FakeHub.spawned[0]!.posted).toEqual([{ kind: "open", channel: 1, endpoint: "columns" }]);
  });

  it("keeps to one hub on a machine with two cores", async () => {
    const open = await opener(2);
    for (let index = 0; index < 5; index += 1) open();
    expect(FakeHub.spawned).toHaveLength(1);
    expect(FakeHub.spawned[0]!.posted).toHaveLength(5);
  });

  it("wraps what a session posts and hands it only its own replies", async () => {
    const open = await opener(2);
    const first = open();
    const second = open();
    const hub = FakeHub.spawned[0]!;
    const heardFirst = listen(first);
    const heardSecond = listen(second);

    hub.emit({ channel: 2, message: { type: "booted" } });
    expect(heardFirst).toEqual([]);
    expect(heardSecond).toEqual([{ type: "booted" }]);

    second.postMessage({ type: "clear-cache" });
    expect(hub.posted.at(-1)).toEqual({ kind: "message", channel: 2, message: { type: "clear-cache" } });
  });

  it("closes a channel without touching its neighbours", async () => {
    const open = await opener(2);
    const first = open();
    const second = open();
    const hub = FakeHub.spawned[0]!;
    const heardFirst = listen(first);
    const heardSecond = listen(second);

    second.terminate();
    expect(hub.posted.at(-1)).toEqual({ kind: "close", channel: 2 });
    // A reply that was on its way is dropped, and the session says no more.
    hub.emit({ channel: 2, message: { type: "series" } });
    second.postMessage({ type: "clear-cache" });
    second.terminate();
    expect(heardSecond).toEqual([]);
    expect(hub.posted).toHaveLength(3);
    // The other channel is as it was.
    hub.emit({ channel: 1, message: { type: "ready" } });
    expect(heardFirst).toEqual([{ type: "ready" }]);
  });

  it("tells every session on a hub that the hub failed", async () => {
    const open = await opener(2);
    const failures: string[] = [];
    for (const name of ["a", "b"]) {
      const channel = open();
      channel.onerror = () => failures.push(name);
    }
    FakeHub.spawned[0]!.onerror?.({ message: "boom" } as ErrorEvent);
    expect(failures).toEqual(["a", "b"]);
  });

  it("drops a hub that failed, so its channels say no more and the next open starts another", async () => {
    const open = await opener(2);
    const failures: string[] = [];
    const channels = ["a", "b"].map((name) => {
      const channel = open();
      channel.onerror = () => failures.push(name);
      return channel;
    });
    const failed = FakeHub.spawned[0]!;
    failed.onerror?.({ message: "boom" } as ErrorEvent);
    expect(failures).toEqual(["a", "b"]);
    expect(failed.terminated).toBe(1);
    const sent = failed.posted.length;
    // A failed channel posts nothing to the dead worker, closing it included.
    channels[0]!.postMessage({ type: "clear-cache" });
    channels[0]!.terminate();
    expect(failed.posted).toHaveLength(sent);
    // A second error from the same worker reaches nobody twice.
    failed.onerror?.({ message: "boom" } as ErrorEvent);
    expect(failures).toEqual(["a", "b"]);

    const next = open();
    expect(FakeHub.spawned).toHaveLength(2);
    const fresh = FakeHub.spawned[1]!;
    expect(fresh.posted).toEqual([{ kind: "open", channel: 3 }]);
    const heard = listen(next);
    fresh.emit({ channel: 3, message: { type: "booted" } });
    expect(heard).toEqual([{ type: "booted" }]);
  });
});
