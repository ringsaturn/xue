/** The day a page last changed, for the sitemap's `lastmod`: the latest
 * commit that touched any of the files the page is made from.
 *
 * A shallow clone answers every path with its one commit, which would date
 * every page to the build; such a checkout, a tree without git, or a path
 * with no history answers null, and the page goes without a date (or with
 * its caller's fallback) rather than a wrong one.
 *
 * Node-only: imported by the build tooling, never by a page. */

import { execFileSync } from "node:child_process";

/** Paths are relative to the repository root. */
export type RevisedDay = (paths: readonly string[]) => string | null;

function git(args: readonly string[], cwd: string): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** The UTC day (`YYYY-MM-DD`) of the latest commit touching any of `paths`,
 * or null when the history cannot say. `cwd` is anywhere in the work tree:
 * the paths are read from its top (`:(top)`). */
export function gitRevisedDay(cwd: string = process.cwd()): RevisedDay {
  let usable: boolean | undefined;
  const days = new Map<string, string | null>();
  return (paths) => {
    usable ??= git(["rev-parse", "--is-shallow-repository"], cwd) === "false";
    if (!usable || paths.length === 0) return null;
    const key = paths.join("\n");
    if (!days.has(key)) {
      const seconds = Number(
        git(["log", "-1", "--format=%ct", "--", ...paths.map((path) => `:(top)${path}`)], cwd) || Number.NaN,
      );
      days.set(key, Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString().slice(0, 10) : null);
    }
    return days.get(key) ?? null;
  };
}

/** The repository the build runs in. */
export const revisedDay: RevisedDay = gitRevisedDay();

/** The later of two days, either of which may be missing. */
export function laterDay(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}
