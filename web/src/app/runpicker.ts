// The run picker: the run stamp under the title, made a control where the
// bucket keeps more than one cycle of the dataset on screen (the source
// Collection's `xue:runs`, docs/stac.md). Picking an older cycle pins the
// view to it (`page.requestedRun`, `?run=`): the stamp says "not latest" in
// the warning ink, and a newer cycle going live leaves it where it is. When
// the bucket stops keeping the pinned cycle (the next publish prunes it, or
// a link names one already gone) the view moves to the live cycle at the
// same valid time and says so once, under the stamp.
import type { ForecastModelId } from "../data/manifest";
import { fetchSourceRuns } from "../data/stacfetch";
import { dataBaseUrl } from "../site/site";
import { t } from "../ui/i18n/i18n";
import { createSheet } from "../ui/sheet";
import { formatStamp } from "../ui/timezone";
import type { PageState } from "./pagestate";

export interface RunPickerDeps {
  readonly page: Pick<PageState, "currentRun" | "requestedRun" | "selectedModelId" | "switching">;
  readonly trigger: HTMLButtonElement;
  /** "Not latest", beside the stamp. */
  readonly state: HTMLElement;
  readonly sheet: HTMLElement;
  readonly heading: HTMLElement;
  readonly list: HTMLElement;
  readonly notice: HTMLElement;
  /** Whether the view on screen is a live forecast, whose cycle can be
   * picked: not a case, a mosaic, an observation window or a record. */
  readonly pickable: () => boolean;
  /** The dataset's short name, for the sheet's heading. */
  readonly modelLabel: () => string;
  /** The address of the view on `run`, or on the live run for null. */
  readonly runHref: (run: string | null) => string;
  /** Open the run again at the playhead's valid time (`page.resume`). */
  readonly reopen: () => void;
  readonly syncUrl: () => void;
  /** Whether a swipe comparison can be opened on the view (`swipeview.ts`). */
  readonly canCompare: () => boolean;
  /** Open the swipe comparison with `run` (null: the live cycle) as B. */
  readonly compare: (run: string | null) => void;
}

/** How long the notice that a pinned cycle gave way stays up. */
const NOTICE_MS = 12_000;

/** `2026120512` as the instant it names. */
export function runInstant(run: string): string {
  return `${run.slice(0, 4)}-${run.slice(4, 6)}-${run.slice(6, 8)}T${run.slice(8, 10)}:00:00Z`;
}

/** A cycle as the stamp names it, in UTC (00Z is its name). */
export function runLabel(run: string): string {
  return formatStamp(runInstant(run), "UTC");
}

/** What the pinned cycle's poll does with the cycles the bucket keeps: stay
 * while it is among them, give way to the live one (the first) when it is
 * not. A Collection that lists nothing (published before `xue:runs`) says
 * nothing about the pin. */
export function pinnedRunVerdict(pinned: string, kept: readonly string[]): "stay" | "drop" | "live" {
  if (kept.length === 0) return "stay";
  if (kept[0] === pinned) return "live";
  return kept.includes(pinned) ? "stay" : "drop";
}

export function createRunPicker(deps: RunPickerDeps) {
  const { page, trigger, state, sheet, heading, list, notice } = deps;
  /** The cycles the bucket keeps of `keptModel`, newest (the live one)
   * first, as of the last read. */
  let kept: string[] = [];
  let keptModel: ForecastModelId | null = null;
  let noticeTimer: number | undefined;
  /** Whether a run has been on screen: a link naming a dropped cycle has
   * no valid time to keep, a pick or a poll does. */
  let shown = false;

  function render(): void {
    const pinned = page.requestedRun !== null;
    const offered = deps.pickable() && keptModel === page.selectedModelId && (kept.length > 1 || pinned);
    trigger.disabled = !offered || page.switching;
    trigger.classList.toggle("is-pinned", pinned);
    state.hidden = !pinned;
    if (trigger.disabled) control.close();
  }

  function renderList(): void {
    heading.textContent = `${t("runCycle")} · ${deps.modelLabel()}`;
    const live = kept[0] ?? null;
    const runs = kept.length > 0 ? kept : page.currentRun ? [page.currentRun] : [];
    const comparable = deps.canCompare();
    list.replaceChildren(
      ...runs.map((run) => {
        const line = document.createElement("div");
        line.className = "run-row";
        const row = document.createElement("a");
        row.href = deps.runHref(run === live ? null : run);
        row.dataset.run = run;
        if (run === page.currentRun) row.setAttribute("aria-current", "true");
        const when = document.createElement("span");
        when.className = "run-when";
        when.textContent = runLabel(run);
        const tag = document.createElement("span");
        tag.className = run === live ? "run-tag" : "run-tag is-pinned";
        tag.textContent = t(run === live ? "runLatest" : "runNotLatest");
        const check = document.createElement("span");
        check.className = "model-check";
        check.setAttribute("aria-hidden", "true");
        row.append(when, tag, check);
        row.addEventListener("click", (event) => {
          // A new tab or window is the browser's, on that cycle's address.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          control.close();
          pick(run === live ? null : run, run);
        });
        line.append(row);
        // Beside the run on screen there is nothing to set it against.
        if (comparable && run !== page.currentRun) {
          const swipe = document.createElement("button");
          swipe.type = "button";
          swipe.className = "swipe-button";
          swipe.textContent = t("swipe");
          swipe.setAttribute("aria-label", t("swipeWithAria", { name: runLabel(run) }));
          swipe.addEventListener("click", () => {
            control.close();
            deps.compare(run === live ? null : run);
          });
          line.append(swipe);
        }
        return line;
      }),
    );
  }

  // Before the sheet's own listener: the rows are built, and the panel
  // hung under the stamp, before it opens.
  trigger.addEventListener("click", () => {
    if (!control.isOpen()) {
      renderList();
      const box = trigger.getBoundingClientRect();
      sheet.style.setProperty("--run-sheet-left", `${Math.max(8, Math.round(box.left - 4))}px`);
    }
  });
  const control = createSheet({
    trigger,
    sheet,
    canOpen: () => !trigger.disabled && !page.switching,
    initialFocus: (panel) => panel.querySelector<HTMLElement>("a[aria-current]"),
  });

  /** Move the view to `pin` (null: the live cycle), `run` being the cycle
   * that names, at the playhead's valid time. */
  function pick(pin: string | null, run: string): void {
    if (run === page.currentRun || page.switching) return;
    page.requestedRun = pin;
    hideNotice();
    deps.syncUrl();
    deps.reopen();
  }

  function hideNotice(): void {
    window.clearTimeout(noticeTimer);
    notice.hidden = true;
  }

  /** Say `line` under the stamp, headed `title`, for a while. */
  function say(title: string, line: string): void {
    const head = document.createElement("b");
    head.textContent = title;
    notice.replaceChildren(head, line);
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(hideNotice, NOTICE_MS);
  }

  /** Say that the pinned `dropped` gave way to the live `live`, and that
   * the valid time stayed where a view was there to keep it. */
  function showNotice(dropped: string, live: string): void {
    const title = document.createElement("b");
    title.textContent = t("runUpdated");
    notice.replaceChildren(title, t("runUpdatedNow", { run: runLabel(live) }));
    if (shown) {
      const detail = document.createElement("small");
      detail.textContent = t("runUpdatedDropped", { old: runLabel(dropped) });
      notice.append(detail);
    }
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(hideNotice, NOTICE_MS);
  }
  notice.addEventListener("click", hideNotice);

  /** Read the cycles the bucket keeps of the dataset on screen. */
  async function readKept(): Promise<string[]> {
    const model = page.selectedModelId;
    const runs = await fetchSourceRuns(dataBaseUrl(), model);
    if (model === page.selectedModelId) {
      kept = runs;
      keptModel = model;
    }
    return runs;
  }

  return {
    /** A run is opening: nothing to pick until it is open. */
    opening(): void {
      trigger.disabled = true;
      control.close();
      trigger.classList.toggle("is-pinned", page.requestedRun !== null);
      state.hidden = page.requestedRun === null;
    },
    /** A run opened (or failed to): read the kept cycles and say what is
     * on screen. */
    opened(): void {
      shown = true;
      deps.syncUrl();
      render();
      if (!deps.pickable()) return;
      readKept()
        .catch(() => {
          // An unreadable Collection offers nothing to pick; a pin stays.
          kept = [];
          keptModel = page.selectedModelId;
        })
        .finally(render);
    },
    /** The live view moved to another dataset: a pin is of one dataset. */
    modelChanged(): void {
      page.requestedRun = null;
      kept = [];
      keptModel = null;
      hideNotice();
    },
    say,
    /** A pinned cycle could not be opened: the live one opened instead. */
    pinnedRunDropped(run: string, live: string): void {
      showNotice(run, live);
    },
    /** The poll, while a cycle is pinned (`runpoll.ts`). */
    async checkPinnedRun(): Promise<void> {
      const pinned = page.requestedRun;
      if (pinned === null) return;
      const runs = await readKept();
      if (page.requestedRun !== pinned || page.switching) return;
      const verdict = pinnedRunVerdict(pinned, runs);
      if (verdict === "drop") {
        showNotice(pinned, runs[0]!);
      }
      if (verdict !== "stay") {
        page.requestedRun = null;
        deps.syncUrl();
        deps.reopen();
        return;
      }
      render();
    },
  };
}
