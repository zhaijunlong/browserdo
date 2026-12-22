import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { callBegan, CdpClient } from "../cdp-client.js";
import { browserProfile } from "../config.js";
import { appendDebugLog } from "../logger.js";
import type { ActionResult } from "../browser-actions.js";
import {
  browserAddNewTab,
  browserClick,
  browserChooseFiles,
  browserClosePopupBubble,
  browserCloseTab,
  browserCloseWindow,
  browserDrag,
  browserGetWindowInfo,
  browserGoBack,
  browserGoForward,
  browserInputText,
  browserListDownloads,
  browserListFiles,
  browserMinimize,
  browserMove,
  browserNavigate,
  browserNewWindow,
  browserPressKey,
  browserReload,
  browserScroll,
  browserSelectTab,
  browserSelectEditableText,
  browserSetAudioMuted,
  browserShow,
  browserStartHumanControl,
  browserStopLoading,
  browserStopHumanControl,
  browserWait,
  describePageType,
  snapshotRetryIsPointless,
  takeSnapshots,
  pageAlertsLine,
} from "../browser-actions.js";
import type { SnapshotBatchResult } from "../browser-actions.js";
import { footnoteList, footnotesIn, pageHeights, renderAnnotatedContent, renderWithLinks } from "../annotated_content.js";
import { blocksTab, MAX_SNAPSHOT_TABS } from "../browser_types.js";
import type { DownloadStarted, PopupInfo, TabSnapshot, WindowInfo } from "../browser_types.js";
import { strictArgs } from "../strict_args.js";
import { unknownValue } from "../unknown_values.js";
import { changedLines, findElement, onScreen, pageHasText, shownLines } from "../batch_conditions.js";

/**
 * The tool layer: one MCP tool per browser action, so the host agent runs the loop itself with
 * its own model. Nothing here calls a model, so BrowserDo needs no API key.
 *
 * Every observation lands in the host's context. browser_read_pages and the conditions of browser_batch and browser_wait keep what
 * they read on our side and hand back only the result.
 *
 * This layer is not a bare pass-through. The emsn batch check (see checkEmsnShown) stays on
 * our side, because a host can only be *persuaded* by a tool description, whereas this is a
 * check in our code that it cannot get around.
 *
 * Tool names mirror the browser's own command names (Embiody.browserInputText ->
 * browser_input_text) so that a name maps one-to-one onto a browser capability and nothing
 * is lost in translation.
 */

/** The result, saying first what happened before it (a tab opened for it). */
function withNote(note: string | undefined, result: ActionResult): ActionResult {
  return note ? { ...result, text: `${note}\n${result.text}` } : result;
}

/** Turn an ActionResult into an MCP tool result. */
function reply(result: ActionResult) {
  return {
    isError: !result.ok,
    content: [{ type: "text" as const, text: plainErrors(result.text) }],
  };
}

/** The connection's own words in terms an agent has: it calls tools, not the browser's commands. */
function plainErrors(text: string): string {
  return text
    .replace(/CDP command timeout: Embiody\.\w+/g, "the browser did not answer in time")
    .replace(/CDP command timeout(: [\w.]+)?/g, "the browser did not answer in time")
    .replace(/CDP not connected/g, "not connected to the browser")
    .replace(/\b(?:Embiody\.)?browser([A-Z][A-Za-z]+)\b/g, (_, n: string) => `browser${n.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`);
}

function errorReply(text: string) {
  return { isError: true, content: [{ type: "text" as const, text: plainErrors(text) }] };
}

/**
 * The element numbers we showed the host, per tab and page.
 *
 * The kernel refuses a number whose element is gone, but not one it knows and never rendered
 * into annotatedContent: a host model that invents a plausible number gets a real click — how
 * a date picker was once clicked on the wrong day. Only we know what was shown.
 *
 * Numbers keep across the snapshots of a page and any snapshotId of the page is accepted with an
 * emsn (since October 2026), so a page's record is the union of its snapshots. Pages are kept, not
 * replaced: going back restores a cached page with its numbers and its old ids.
 */
const shownByTab = new Map<string, Map<string, Set<number>>>();
/** Each tab's latest snapshotId: a step that names no element (a key press) acts on the page as it is. */
const latestByTab = new Map<string, string>();
/** Pages remembered per tab, oldest dropped first; well past what the back cache holds. */
const PAGES_PER_TAB = 20;

/** The page part of "<page id>-<n>"; an id not of that shape stands for itself. */
function pageOf(snapshotId: string): string {
  return /^(.+)-\d+$/.exec(snapshotId)?.[1] ?? snapshotId;
}

function recordSnapshot(
  tabId: string,
  snapshotId: string,
  shown: ReadonlySet<string> | undefined,
): void {
  latestByTab.set(tabId, snapshotId);
  // Content that would not parse reached the model as raw JSON: no record, so the kernel judges.
  if (!shown) return;
  const page = pageOf(snapshotId);
  const pages = shownByTab.get(tabId) ?? new Map<string, Set<number>>();
  const emsns = pages.get(page) ?? new Set<number>();
  for (const key of shown) emsns.add(Number(key));
  // Re-inserted so the most recently seen page is the last to go.
  pages.delete(page);
  pages.set(page, emsns);
  if (pages.size > PAGES_PER_TAB) pages.delete(pages.keys().next().value!);
  shownByTab.set(tabId, pages);
}

/** The emsn of a blank part of the screen, in the latest snapshot. */
const BLANK = -1;

/**
 * Refuse a number we never showed, before any input reaches the browser.
 *
 * A page we have no record of is left to the kernel: it refuses a snapshotId that is not of
 * the current page and names the one it holds, which beats anything we could say.
 */
function checkEmsnShown(
  tabId: string,
  snapshotId: string,
  emsn: number | undefined,
): string | null {
  // The blank area: the browser refuses it itself when the latest snapshot found none.
  if (emsn === undefined || emsn === BLANK) return null;
  const emsns = shownByTab.get(tabId)?.get(pageOf(snapshotId));
  if (!emsns || emsns.has(emsn)) return null;
  return (
    `emsn ${emsn} was not in any snapshot you were shown of this page. ` +
    `The browser kernel may still know that number and would act on it, which is how a click ` +
    `silently lands on the wrong element. Pick a number that appears in a snapshot, ` +
    `or take a fresh browser_take_snapshot.`
  );
}

/**
 * What recent snapshots rendered, by snapshotId, their tab, and whether they read around the
 * screen too: "changes" and changesSince are against one of them.
 */
interface Rendered { rendered: string; long: boolean; tabId: string }
const renderedById = new Map<string, Rendered>();
const RENDERED_KEPT = 50;

function rememberRendered(shot: TabSnapshot, long: boolean): void {
  renderedById.delete(shot.snapshotId);
  renderedById.set(shot.snapshotId, { rendered: shot.rendered, long, tabId: shot.tabId });
  if (renderedById.size > RENDERED_KEPT) renderedById.delete(renderedById.keys().next().value!);
}

/**
 * Downloads that snapshots for our own rules saw start, by tab: the browser tells each only once,
 * so the next snapshot the host reads says them, or the agent clicks the link again.
 */
const downloadsUnsaid = new Map<string, DownloadStarted[]>();

/**
 * A snapshot for our own rules (a wait, a find): around the screen too, as what is waited for or
 * aimed at may be below it; no picture. Not kept for "changes": the host never read it, and fifty
 * of a long wait would push out the ones it did. A failure is its reason.
 */
async function lookAt(
  cdp: CdpClient,
  target: { windowId: string; tabId: string },
  timeoutMs?: number,
): Promise<TabSnapshot | string> {
  try {
    const batch = await takeSnapshots(cdp, { targets: [{ ...target, image: false, long: true }], timeoutMs });
    const shot = batch.snapshots[0];
    if (!shot) return batch.failures[0]?.reason ?? "no snapshot came back";
    if (shot.downloads?.length) downloadsUnsaid.set(shot.tabId, [...(downloadsUnsaid.get(shot.tabId) ?? []), ...shot.downloads]);
    return shot;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const WAIT_TEXT_DEFAULT_MS = 5000;
const WAIT_TEXT_MAX_MS = 30_000;
const WAIT_TEXT_EVERY_MS = 500;
/**
 * How long one look may wait for the page to settle. The browser holds a snapshot until the
 * screen is quiet or this runs out: given the whole wait, a page that keeps changing (a ticker,
 * an animation) answered only at the end of it.
 */
const LOOK_SETTLE_MS = 2000;

/** Snapshot every half second until text is on the tab (or, gone, off it), or the time is up or the call is cancelled. */
async function waitForText(
  cdp: CdpClient,
  target: { windowId: string; tabId: string },
  text: string,
  gone: boolean,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<ActionResult> {
  const limit = Math.min(Math.max(timeoutMs ?? WAIT_TEXT_DEFAULT_MS, 100), WAIT_TEXT_MAX_MS);
  const started = Date.now();
  let failure = "";
  let seen = false;
  for (;;) {
    const shot = await lookAt(cdp, target, Math.min(LOOK_SETTLE_MS, Math.max(limit - (Date.now() - started), 100)));
    failure = typeof shot === "string" ? shot : "";
    // The browser was closed: waiting longer cannot find anything.
    if (failure.includes("closed during this call")) return { ok: false, text: `Stopped waiting after ${Date.now() - started}ms: ${failure}` };
    if (typeof shot !== "string") {
      const has = pageHasText(shot.annotatedContent, text);
      if (has !== gone) {
        const what = !gone ? "is on the page" : seen ? "is gone" : "is not on the page (nor was it when the wait began)";
        return { ok: true, text: `"${text}" ${what} after ${Date.now() - started}ms` };
      }
      seen ||= has;
    }
    if (signal?.aborted) return { ok: false, text: `Cancelled after ${Date.now() - started}ms.` };
    const left = limit - (Date.now() - started);
    if (left <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(WAIT_TEXT_EVERY_MS, left)));
  }
  return {
    ok: false,
    text: `"${text}" ${gone ? "still on the page" : "not on the page"} after ${limit}ms${failure ? ` (the last snapshot failed: ${failure})` : ""}`,
  };
}

/** Browsers that said they have no profile by the entry's name: the person deleted it. */
const profileGone = new WeakSet<CdpClient>();

/** The profile the agent works in: the entry's, or Default once the browser said it has no such profile. */
function agentProfile(cdp: CdpClient): string {
  return profileGone.has(cdp) ? "Default" : browserProfile();
}

/**
 * Opens a window in the agent's profile. A profile the browser does not have falls back to Default from
 * then on, as an exe that is gone falls back to the installed browser, taking a Default window of
 * `windows` if there is one. Any other failure is tried once more without a profile, which is what a
 * browser too old for profiles needs; that second answer is the one given.
 */
async function newWindowInProfile(
  cdp: CdpClient,
  params: { url?: string; hideWindow?: boolean; incognito?: boolean } = {},
  windows: WindowInfo[] = [],
): Promise<ActionResult> {
  const open = (profile?: string) =>
    browserNewWindow(cdp, { ...params, profile }).catch(
      (e): ActionResult => ({ ok: false, text: e instanceof Error ? e.message : String(e) }),
    );
  const profile = agentProfile(cdp);
  let opened = await open(profile);
  // The browser's words for a profile it does not have; one too old for profiles refuses the parameter.
  if (!opened.ok && profile !== "Default" && /No profile/.test(opened.text)) {
    profileGone.add(cdp);
    const defaults = windows.filter((w) => w.profile === "Default" && !w.incognito);
    const taken = defaults.find((w) => !w.isHidden) ?? defaults[0];
    if (taken) return { ok: true, text: "", data: { windowId: taken.windowId } };
    opened = await open("Default");
  }
  return opened.ok ? opened : open();
}

/**
 * The window a new tab goes in: windowId, else the frontmost window of the agent's profile
 * (browserProfile: the one the person clicked Connect in), not incognito, opening one there if it
 * has none. `newTabId` is the tab a window opened here came with, to be used rather than add another.
 */
async function resolveWindow(
  cdp: CdpClient,
  windowId?: string,
  layout?: WindowInfo[],
): Promise<{ windowId: string; newTabId?: string } | { error: string }> {
  layout ??= await browserGetWindowInfo(cdp);
  if (windowId) {
    return layout.some((w) => w.windowId === windowId) ? { windowId } : { error: `Window ${windowId} does not exist.` };
  }
  // A browser that does not say whose windows are whose: any of them.
  const says = layout.some((w) => w.profile !== undefined);
  const mine = says ? layout.filter((w) => w.profile === agentProfile(cdp) && !w.incognito) : layout;
  const win = mine.find((w) => !w.isHidden) ?? mine[0];
  if (win) return { windowId: win.windowId };
  const created = await newWindowInProfile(cdp, {}, layout);
  if (!created.ok) return { error: created.text };
  const id = created.data?.windowId as string | undefined;
  if (!id) return { error: "No browser window is open and one could not be created." };
  return { windowId: id, newTabId: created.data?.tabId as string | undefined };
}

type Target = { windowId: string; tabId: string; title?: string; note?: string };

/** A tab of the layout and its window. */
function findTab(layout: WindowInfo[], tabId: string): { windowId: string; title: string; url: string } | undefined {
  for (const w of layout) {
    const t = w.tabs.find((t) => t.tabId === tabId);
    if (t) return { windowId: w.windowId, title: t.title, url: t.url };
  }
  return undefined;
}

function isTargetError(v: unknown): v is { error: string } {
  return typeof v === "object" && v !== null && "error" in v;
}

/** A readable layout dump, so the host can see every window and tab with its id. */
function describeLayout(layout: WindowInfo[]): string {
  if (layout.length === 0) return "No browser window is open.";
  const lines: string[] = [];
  for (const w of layout) {
    const flags = [
      w.isHidden ? "hidden" : null,
      w.windowState !== "normal" ? w.windowState : null,
    ]
      .filter(Boolean)
      .join(", ");
    lines.push(`window ${w.windowId}${flags ? ` (${flags})` : ""} — ${w.title}`);
    for (const t of w.tabs) {
      const marks = [
        t.isForeground ? "foreground" : null,
        t.canGoBack ? "can go back" : null,
      ]
        .filter(Boolean)
        .join(", ");
      lines.push(`  tab ${t.tabId}${marks ? ` (${marks})` : ""} — ${t.title} — ${t.url}`);
    }
  }
  return lines.join("\n");
}

/**
 * The pageType line, for a PDF, error or crashed page. The browser's note on such a page says
 * what the page is, so when that note is shown our own explanation is left out.
 */
function pageTypeLine(pageType: string | undefined, browserNoteShown: boolean): string[] {
  const kind = describePageType(pageType);
  if (!kind) return [];
  return [browserNoteShown ? `pageType: ${pageType}` : `pageType: ${pageType} — ${kind}`];
}

const CHOOSER_MODES: Record<string, string> = {
  single: "one file",
  multiple: "one or more files",
  folder: "one folder, the page getting every file under it",
};

function fileChooserLine(p: PopupInfo): string {
  const accept =
    p.mode === "folder" ? "" : p.accept?.length ? `, types ${JSON.stringify(p.accept)}` : ", any type";
  const cancel = ", or cancel with browser_close_popup_bubble";
  const write = p.pageCanWrite
    ? ". The page gets the file or folder itself, not a copy, and can change it without asking again"
    : "";
  if (p.mode === "save") {
    const name = p.suggestedName ? ` "${p.suggestedName}"` : "";
    return (
      `file chooser open (mode save): the page asks where to save${name}${accept}${write}. ` +
      "Answer with browser_choose_files giving one absolute path shorter than 248 characters (a missing folder is made, " +
      `an existing file replaced)${cancel}`
    );
  }
  if (p.mode !== "save" && !Object.hasOwn(CHOOSER_MODES, p.mode ?? "")) unknownValue("fileChooser mode", p.mode);
  const what = p.mode === "folder" && p.pageCanWrite ? "one folder" : CHOOSER_MODES[p.mode ?? ""] ?? p.mode;
  return (
    `file chooser open (mode ${p.mode}): the page asks for ${what}${accept}${write}. ` +
    `Answer with browser_choose_files (find the files with browser_list_files)${cancel}`
  );
}

function pickerLine(p: PopupInfo, json: boolean): string {
  const where = json ? "in annotatedContent's picker" : 'after the page under "picker opened by"';
  return (
    `picker open${p.control ? ` (${p.control})` : ""}: not on the screen; its items are listed ${where}. ` +
    "Click one by number; a list shows only some items, browser_scroll with deltaY on it brings the rest. " +
    `${pickerEscape(p.control)} browser_close_popup_bubble closes it, keeping the value it has now`
  );
}

/** What Escape does, as the browser's own pickers do it (Windows, 2026-12-19): a list applies arrow keys at once. */
function pickerEscape(control: string | undefined): string {
  if (control === "select") return "Escape closes it; a choice made with arrow keys stays.";
  if (control && ["date", "time", "datetime-local", "month", "week", "color"].includes(control)) {
    return "Escape closes it; if the value changed while it was open, the first Escape puts it back and a second closes it.";
  }
  return "Escape closes it.";
}

function downloadsLine(downloads: DownloadStarted[] | undefined): string[] {
  if (!downloads?.length) return [];
  const list = downloads.map((d) => `"${d.fileName}" (id ${d.id})`).join(", ");
  return [`downloads started since the last snapshot: ${list}; browser_list_downloads shows where each is saved and whether it finished`];
}

/** One snapshot as the host reads it. */
/** Popups of the tab's window (a menu, the address bar's list, a bubble) and of the whole browser: they take the keys and clicks too. */
function popupsAround(batch: { windowPopups: Map<string, PopupInfo[]>; browserPopups: PopupInfo[] }, windowId: string): string[] {
  const own = batch.windowPopups.get(windowId) ?? [];
  return [
    ...(own.length ? [`popups on this window: ${JSON.stringify(own)}; browser_close_popup_bubble closes a bubble or menu`] : []),
    ...(batch.browserPopups.length ? [`popups over the whole browser: ${JSON.stringify(batch.browserPopups)}`] : []),
  ];
}

function describeShot(shot: TabSnapshot, includeImage: boolean, format?: "text" | "json", links = false, around: string[] = []): string {
  const parts = [
    `windowId: ${shot.windowId}`,
    `tabId: ${shot.tabId}`,
    `snapshotId: ${shot.snapshotId}`,
    `url: ${shot.url}`,
    `title: ${shot.title}`,
  ];
  const browserNote = shot.loadingMessage || (includeImage && shot.noImageReason);
  parts.push(...pageTypeLine(shot.pageType, !!browserNote));
  if (shot.loadingMessage) parts.push(`note: ${shot.loadingMessage}`);
  if (includeImage && shot.noImageReason) parts.push(`no image: ${shot.noImageReason}`);
  const blocking = shot.popups.filter(blocksTab);
  if (blocking.length > 0) {
    parts.push(`popups blocking this tab: ${JSON.stringify(blocking)}`);
  }
  for (const chooser of shot.popups.filter((p) => p.type === "fileChooser")) {
    parts.push(fileChooserLine(chooser));
  }
  for (const picker of shot.popups.filter((p) => p.type === "picker")) parts.push(pickerLine(picker, format === "json"));
  parts.push(...around);
  parts.push(...downloadsLine([...(downloadsUnsaid.get(shot.tabId) ?? []), ...(shot.downloads ?? [])]));
  parts.push(...pageAlertsLine(shot.tabId));
  downloadsUnsaid.delete(shot.tabId);
  if (format === "json") {
    parts.push("", shot.annotatedContent);
  } else {
    if (shot.position) parts.push(`page position: ${shot.position}`);
    if (shot.focus) parts.push(`keyboard focus: ${shot.focus}`);
    parts.push("", links ? renderAnnotatedContent(shot.annotatedContent, { links: true }) : shot.rendered);
  }
  return parts.join("\n");
}

/** Pages per browser_read_pages: each page's text lands in the host's context. */
const READ_PAGES_MAX = 10;
const READ_PAGE_TIMEOUT_MS = 15_000;
/** Characters of each page per call; a long page runs to 150K, and the rest is a call away. */
const READ_PAGE_MAX_CHARS = 15_000;
/** Characters of all the pages of a call by default: several pages share it, down to READ_PAGE_MIN_SHARE each. */
const READ_PAGES_TOTAL_CHARS = 45_000;
const READ_PAGE_MIN_SHARE = 4_500;

/** Each page's default share: 15000 for up to three pages, 4500 each for ten. */
export function readPageShare(pages: number): number {
  return Math.min(READ_PAGE_MAX_CHARS, Math.max(READ_PAGE_MIN_SHARE, Math.floor(READ_PAGES_TOTAL_CHARS / Math.max(1, pages))));
}
/** The kernel's deadline for reading a whole page (87000px took 1.7-3.7s). */
const READ_PAGE_SNAPSHOT_MS = 20_000;
const READ_PAGE_SNAPSHOT_MIN_MS = 5_000;
/** After a read, the page is scrolled to its end and looked at again this much later, to see whether it loads more. */
const READ_PAGE_GROW_WAIT_MS = 1_000;
const READ_PAGE_GROW_SCROLL_MS = 3_000;

/**
 * The tabs whose page grew when scrolled to its end, by more than half a screen: a list that
 * loads as it is scrolled, so the read has only its start. Each with the heights before and after.
 */
async function grownWhenScrolled(
  cdp: CdpClient,
  shots: readonly TabSnapshot[],
): Promise<Map<string, [number, number]>> {
  const grown = new Map<string, [number, number]>();
  await Promise.all(
    shots.map(async (shot) => {
      const before = pageHeights(shot.annotatedContent);
      if (!before || before.page <= before.screen + 1) return;
      // Fast: nobody watches a tab being read. Stopping short is fine: what matters is whether more came.
      await browserScroll(cdp, { windowId: shot.windowId, tabId: shot.tabId, toY: 999_999, speed: 300, timeoutMs: READ_PAGE_GROW_SCROLL_MS });
      await new Promise((r) => setTimeout(r, READ_PAGE_GROW_WAIT_MS));
      const again = await takeSnapshots(cdp, { targets: [{ windowId: shot.windowId, tabId: shot.tabId, image: false }] }).catch(() => undefined);
      const after = again?.snapshots[0] ? pageHeights(again.snapshots[0].annotatedContent) : undefined;
      if (after && after.page - before.page > before.screen / 2) grown.set(shot.tabId, [before.page, after.page]);
    }),
  );
  return grown;
}

/** How often a page that loaded but drew nothing is looked at again. */
const READ_PAGE_EMPTY_RETRY_MS = 500;

/**
 * Snapshot, then snapshot the empty tabs again until they draw or `until` passes: the snapshot
 * waits only for the first paint, and pages built by scripts may draw nothing until later. about:blank is not retried.
 */
async function snapshotUntilDrawn(
  cdp: CdpClient,
  targets: Parameters<typeof takeSnapshots>[1]["targets"],
  until: number,
): Promise<SnapshotBatchResult> {
  // What the load left of the caller's time, but enough to read a long page.
  const left = () => Math.min(READ_PAGE_SNAPSHOT_MS, Math.max(until - Date.now(), READ_PAGE_SNAPSHOT_MIN_MS));
  const batch = await takeSnapshots(cdp, { targets, timeoutMs: left() });
  for (;;) {
    const empty = new Set(
      batch.failures.filter((f) => f.empty && !snapshotRetryIsPointless(f)).map((f) => f.tabId),
    );
    if (empty.size === 0 || Date.now() + READ_PAGE_EMPTY_RETRY_MS > until) return batch;
    await new Promise((r) => setTimeout(r, READ_PAGE_EMPTY_RETRY_MS));
    // A failed retry keeps the pages already read.
    const again = await takeSnapshots(cdp, {
      targets: targets.filter((t) => empty.has(t.tabId)),
      timeoutMs: left(),
    }).catch(() => undefined);
    if (!again) return batch;
    batch.failures = batch.failures.filter((f) => !empty.has(f.tabId)).concat(again.failures);
    batch.snapshots.push(...again.snapshots);
  }
}

/**
 * Up to max characters of text from `from`, ending at a line break when the part has one and
 * never inside a footnote mark. next is where the following part starts; absent at the end.
 */
export function pageSlice(text: string, from: number, max: number): { part: string; next?: number } {
  const start = Math.min(Math.max(0, Math.floor(from)), text.length);
  const size = Math.max(1, Math.floor(max));
  if (text.length - start <= size) return { part: text.slice(start) };
  let end = text.lastIndexOf("\n", start + size);
  if (end <= start) {
    end = start + size;
    const mark = text.lastIndexOf("[^", end);
    if (mark > start && text.indexOf("]", mark) >= end) end = mark;
  }
  return { part: text.slice(start, end), next: text[end] === "\n" ? end + 1 : end };
}

/** One page read by browser_read_pages. */
function describeReadPage(p: {
  url: string;
  head: string;
  shot: TabSnapshot;
  title?: string;
  opened: ActionResult;
  deadline: number;
  from: number;
  maxChars: number;
  links: boolean;
  /** A tab that was open already, and stays. */
  kept?: boolean;
  /** Its height before and after it was scrolled to the end, when that made it grow. */
  grew?: [number, number];
}): string {
  const { shot, opened, deadline } = p;
  const lines = [p.head];
  if (shot.url && shot.url !== p.url) lines.push(`landed at: ${shot.url}`);
  if (p.title) lines.push(`title: ${p.title}`);
  lines.push(...pageAlertsLine(shot.tabId));
  const loadStatus = String(opened.data?.loadStatus ?? "");
  // firstPaint is as far as the tab was asked to get; the snapshot waited for the rest to draw.
  const drawn = loadStatus === "loaded" || loadStatus === "firstPaint";
  lines.push(...pageTypeLine(shot.pageType, drawn && !!shot.loadingMessage));
  if (!drawn) {
    lines.push(
      loadStatus === "failed"
        ? "note: the page did not load: a network error, or not a page at all (a download, a 204). What is read below is what the tab showed instead."
        : loadStatus === "timeout"
          ? `note: nothing had arrived after ${deadline} ms; what is read below is what the tab showed then.`
          : `note: read before the page finished loading (after ${deadline} ms it had reached ${loadStatus || "an unknown stage"})`,
    );
  } else if (shot.loadingMessage) {
    // The browser's own note (frames still loading, a PDF...). It speaks of snapshots; this tab is closed.
    lines.push(p.kept ? `note: ${shot.loadingMessage}` : `note: ${shot.loadingMessage} (The tab is closed now: where this says to snapshot again, read the page again; to do anything else it says in the tab, such as handing it to a person, open the address with browser_new_tab first.)`);
  }
  const { text, links } = renderWithLinks(shot.annotatedContent, { numbers: false, links: p.links });
  if (p.from >= text.length && p.from > 0) {
    lines.push(`from=${p.from} is past the end: the page has ${text.length} characters.`);
    return lines.join("\n");
  }
  const { part, next } = pageSlice(text, p.from, p.maxChars);
  if (p.from > 0) lines.push(`from character ${p.from} of ${text.length}`);
  lines.push("", part);
  // Each part lists the addresses of its own marks, so no part needs another.
  const used = footnotesIn(part);
  if (used.length > 0) lines.push("", footnoteList(links, used));
  if (next !== undefined) {
    lines.push("", `[${text.length - next} more characters: call again with from=${next} to read on]`);
  }
  if (p.grew) {
    lines.push(
      "",
      `[The page grew from ${Math.round(p.grew[0])}px to ${Math.round(p.grew[1])}px when scrolled to its end: a list that ` +
        "loads more as it is scrolled, of which this is the start. For more, open it with browser_new_tab, then " +
        "browser_batch browser_scroll toY 999999 and browser_wait durationMs 1000: its snapshot's page position gives the " +
        "page's height. Repeat until that stops growing, then read the tab with tabIds.]",
    );
  }
  return lines.join("\n");
}

/** The optional windowId / tabId of the tools that act on a tab. */
const TARGET = {
  windowId: z
    .string()
    .optional()
    .describe("The tab's window; not needed with tabId."),
  tabId: z
    .string()
    .optional()
    .describe("Tab to act on; defaults to the tab you last opened or named."),
};

/** The id of the snapshot the numbers or coordinates were read from. */
const SNAPSHOT_ID = z
  .string()
  .describe(
    "The snapshotId the emsn or x,y came from. An emsn holds while the page stays (no " +
      "navigation or reload), so any snapshot of it will do; x,y need the latest.",
  );

/** A tool's handler, kept so browser_batch can run the same code a single call runs. */
type Handler = (args: any) => Promise<{ isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }>;

/**
 * What browser_batch may chain: every tool that acts on the batch's one tab or its window.
 * Left out are the ones that change which tab is being acted on (new, select, close a tab or
 * a window), that hand the tab to a person (nothing but a snapshot works until it comes
 * back), and the ones with nothing to do inside a batch (the closing snapshot is taken
 * anyway; window info changes nothing).
 */
export const BATCHABLE = [
  "browser_click",
  "browser_input_text",
  "browser_press_key",
  "browser_select_editable_text",
  "browser_scroll",
  "browser_move",
  "browser_drag",
  "browser_wait",
  "browser_close_popup_bubble",
  "browser_choose_files",
  "browser_navigate",
  "browser_go_back",
  "browser_go_forward",
  "browser_reload",
  "browser_stop_loading",
  "browser_set_audio_muted",
  "browser_show",
  "browser_minimize",
] as const;

const WAIT_UNTIL = z
  .enum(["commit", "title", "firstPaint", "load"])
  .optional()
  .describe("How far to wait for loading: commit, title (default), firstPaint or load.");

/** For the tools whose kernel command takes a snapshotId with or without an emsn. */
const SNAPSHOT_ID_ALWAYS = SNAPSHOT_ID.describe(
  `${SNAPSHOT_ID.description} Needed without an emsn too: give the latest snapshot's.`,
);

/** A batch step's find: the element showing a text, in place of its emsn. */
const FIND = strictArgs("find", {
  text: z.string().min(1),
  tag: z.string().min(1).optional(),
  nth: z.number().int().min(1).optional(),
});

/**
 * A snapshot reply cut to what changed since the snapshot `before`: its heading lines, then the
 * changed lines, over the part of the page this reply covers. The whole reply, saying why, when
 * there is nothing of that page to compare with (`none`: why when no snapshot was given).
 * `old` is what `before` rendered, looked up when the call began.
 */
function changesOnly(
  reply: string,
  before: string | undefined,
  old: Rendered | undefined,
  none = "changes need the snapshotId they are from",
): string {
  const cut = reply.indexOf("\n\n");
  const after = /^snapshotId: (\S+)$/m.exec(reply)?.[1];
  const [head, body] = cut < 0 ? [reply, ""] : [reply.slice(0, cut), reply.slice(cut + 2)];
  const whole = (why: string) => `${head}\nthe whole snapshot: ${why}\n\n${body}`;
  if (!before) return whole(none);
  if (!old) return whole(`snapshot ${before} is no longer kept`);
  if (!after || pageOf(after) !== pageOf(before)) return whole(`this is another page than the one ${before} is from`);
  const now = renderedById.get(after);
  const narrowed = old.long && now !== undefined && !now.long;
  const { text, added, gone } = changedLines(narrowed ? onScreen(old.rendered) : old.rendered, now?.rendered ?? body);
  const since = narrowed ? `${before} (its lines on the screen)` : before;
  if (!added && !gone) return `${head}\nno line changed since ${since}`;
  // After a scroll most lines are new and gone alike, and the whole is the shorter read.
  if (text.length >= body.length) return whole(`the changes since ${since} are longer than it`);
  return `${head}\nchanges since ${since}: ${added} new or changed (+), ${gone} gone (-); unchanged lines left out but those the new ones sit in\n\n${text}`;
}

/** Batch steps after which the snapshot's numbers no longer apply. */
const NAVIGATING = new Set<string>(["browser_navigate", "browser_go_back", "browser_go_forward", "browser_reload"]);

/** Whether a step names an element or a point from the snapshot. */
function aimsWithNumbers(args: Record<string, unknown> | undefined): boolean {
  return ["emsn", "toEmsn", "x"].some((k) => args?.[k] !== undefined);
}

function isMiddleClick(step: { tool: string; args?: Record<string, unknown> }): boolean {
  return step.tool === "browser_click" && step.args?.button === "middle";
}

/** The rest, each with why. A test holds every tool to one list or the other. */
export const NOT_BATCHABLE: Readonly<Record<string, string>> = {
  browser_new_tab: "changes which tab is acted on",
  browser_new_window: "changes which tab is acted on",
  browser_select_tab: "changes which tab is acted on",
  browser_close_tab: "the tab the later steps act on is gone",
  browser_close_window: "the tab the later steps act on is gone",
  browser_start_human_control: "only a snapshot works until the person hands it back",
  browser_stop_human_control: "pairs with start, which cannot be in a batch",
  browser_take_snapshot: "the batch takes one at the end anyway",
  browser_get_window_info: "changes nothing",
  browser_list_files: "takes no tab, and its list is what the call is for",
  browser_list_downloads: "takes no tab, and its list is what the call is for",
  browser_read_pages: "opens and closes tabs of its own",
  browser_batch: "no nesting",
};

export function registerThinBrowserTools(
  server: McpServer,
  cdp: CdpClient,
): void {
  // Record every handler and its argument schema as it is registered, so browser_batch reuses
  // the tools' own checks (the emsn batch check above all) instead of a second copy of them.
  const handlers = new Map<string, Handler>();
  const shapes = new Map<string, z.ZodRawShape>();
  const register = server.tool.bind(server) as (...a: unknown[]) => unknown;
  // Over SSE one server serves several agents; each call runs knowing whose it is.
  const session = new AsyncLocalStorage<string>();
  // The call's cancel signal: set when the person stops it or the client gives up waiting.
  const call = new AsyncLocalStorage<AbortSignal | undefined>();
  const cancelled = (): AbortSignal | undefined => call.getStore();
  server = Object.create(server, {
    tool: {
      value: (...a: unknown[]) => {
        const handler = a[a.length - 1] as Handler;
        handlers.set(a[0] as string, handler);
        a[a.length - 1] = (args: unknown, extra?: { sessionId?: string; signal?: AbortSignal }) =>
          session.run(extra?.sessionId ?? "", () => call.run(extra?.signal, () => callBegan.run(Date.now(), () => handler(args))));
        const tool = register(...a) as RegisteredTool;
        const shape = (tool.inputSchema as { shape?: z.ZodRawShape } | undefined)?.shape;
        if (shape) shapes.set(a[0] as string, shape);
        return tool;
      },
    },
  }) as McpServer;
  void appendDebugLog("thin_tools", "registerTools", {});

  /**
   * The tabs each session opened or named, most recent last. A call naming no tab works in the
   * most recent one, never in a tab the session did not use: the person's, or another agent's,
   * which the browser marks alike. Not in an older one either when it is closed: the agent may be
   * keeping that page.
   */
  const tabsUsed = new Map<string, string[]>();
  const used = (): string[] => {
    const key = session.getStore() ?? "";
    let list = tabsUsed.get(key);
    if (!list) tabsUsed.set(key, (list = []));
    return list;
  };
  const touch = (tabId: unknown): void => {
    if (typeof tabId !== "string" || !tabId) return;
    const list = used();
    const at = list.indexOf(tabId);
    if (at >= 0) list.splice(at, 1);
    list.push(tabId);
    if (list.length > 100) list.shift();
  };
  /** Why there is no tab to work in, and the session's tabs still open. */
  const noTab = (layout: WindowInfo[], last: string | undefined): string => {
    const open = used()
      .filter((id) => id !== last)
      .map((id) => [id, findTab(layout, id)] as const)
      .filter(([, t]) => t)
      .reverse()
      .map(([id, t]) => `${id} "${t!.title}" ${t!.url}`);
    const why = !last
      ? "No tab is yours to work in yet."
      : `Tab ${last}, the one you last worked in, is closed.`;
    return `${why}${open.length ? ` Your tabs still open: ${open.join("; ")}.` : ""}`;
  };

  /**
   * Fill in windowId / tabId when the caller left them out: the tab this session last opened or
   * named (in windowId, when given). With none, `open` (a navigation) opens a tab rather than take
   * someone's; anything else is refused, saying which tabs are the session's.
   */
  async function resolveTarget(
    windowId?: string,
    tabId?: string,
    open = false,
  ): Promise<Target | { error: string }> {
    const layout = await browserGetWindowInfo(cdp);
    if (tabId) {
      const t = findTab(layout, tabId);
      if (!t) return { error: `Tab ${tabId} does not exist.` };
      touch(tabId);
      // The person may have dragged the tab into another window: the tab is what was meant.
      const moved = windowId && t.windowId !== windowId ? `Tab ${tabId} is in window ${t.windowId} now, not ${windowId}.` : undefined;
      return { windowId: t.windowId, tabId, title: t.title, ...(moved ? { note: moved } : {}) };
    }
    const last = used().at(-1);
    const t = last ? findTab(layout, last) : undefined;
    if (t && (!windowId || t.windowId === windowId)) return { windowId: t.windowId, tabId: last!, title: t.title };
    const why = t
      ? `Tab ${last}, the one you last worked in, is in window ${t.windowId}, not ${windowId}.`
      : noTab(layout, last);
    if (!open) {
      return {
        error:
          `${why} Pass the tabId of the tab to work in (browser_get_window_info lists them, the person's ` +
          "too), or open a page with browser_navigate, which opens a tab.",
      };
    }
    const win = await resolveWindow(cdp, windowId, layout);
    if (isTargetError(win)) return win;
    let newTabId = win.newTabId;
    if (!newTabId) {
      const opened = await browserAddNewTab(cdp, { windowId: win.windowId });
      if (!opened.ok) return { error: opened.text };
      newTabId = opened.data?.tabId as string | undefined;
      if (!newTabId) return { error: "Opening a tab gave no tabId." };
    }
    touch(newTabId);
    return { windowId: win.windowId, tabId: newTabId, note: `${why} Opened tab ${newTabId} for it.` };
  }

  // ------------------------------------------------------------- Observing

  server.tool(
    "browser_take_snapshot",
    "Look at a tab: returns one line per element, the page position, the tab's URL and " +
      "title, any popups blocking it, and a snapshotId. Every actionable element carries a " +
      "number (emsn) at the start of its line; a link inside a sentence stays in it as " +
      "[words](#12), number 12 — act on the number, never on pixel " +
      "coordinates. A table row is one line, its cells split by | and an empty cell left as a gap. Take a fresh snapshot after anything that changes the page, to see what it " +
      "became: elements that appear have no number until then. Says so when the page is a PDF " +
      "(its pages, links and form fields have lines of their own), a browser error page or a " +
      "crashed tab. Give tabIds to look at several tabs in one call; each comes back with its own " +
      "snapshotId. Marks on a line: collapsed (in a closed section: open it first), modal (the " +
      "page outside it takes no clicks), hover-only (may do nothing on a click), also dblclick / " +
      "drag / ... (other listeners, perhaps only tracking; the list misses some: a list item " +
      "without drag may still drag, a spreadsheet cell without right_click may still take one: " +
      "try it and snapshot), also key (a click will not do: use browser_press_key with this emsn; " +
      "a slider is focused, not clicked, so its value stays; on a slider arrows step once, " +
      "PageUp/PageDown more, Home/End go to the ends, if the page follows the convention: snapshot " +
      "after), range (a slider's ends; =\"...\" is its value), " +
      "options (a dropdown's choices), readonly (takes no typing; clicking it " +
      "often opens the page's picker), aria-readonly (the page says not to type, typing still goes in), " +
      "covered / partly covered (the words lie under a bar, button or dialog that stays put as the page " +
      "scrolls: a person cannot see them now, and a click there hits the cover; scroll them out first). " +
      "A line with no words and no name (12 DIV, 12 svg) may be an icon or an unlabeled image: look at it " +
      "with includeImage; if its look does not tell, hover it with browser_move and snapshot again to read any tooltip.",
    {
      ...TARGET,
      tabIds: z
        .array(z.string())
        .min(1)
        .max(MAX_SNAPSHOT_TABS)
        .optional()
        .describe("Several tabs at once, in any windows, instead of tabId."),
      includeImage: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Also return the annotated screenshot. Off by default because images are large; " +
            "turn it on when the page needs looking at (dates, layout, visual confirmation).",
        ),
      readWholePage: z
        .boolean()
        .optional()
        .describe(
          "Read the page around the screen too (about 8000px each way), not just the screen. " +
            "The image stays one screen; lines off it are marked offscreen and are still acted " +
            "on by emsn. Several times larger, so use it to search or read a " +
            "whole page, not on every look.",
        ),
      format: z
        .enum(["text", "json"])
        .optional()
        .describe(
          "text (default): one line per element, several times smaller. json: the browser's " +
            "raw annotatedContent tree, for tools that parse it themselves.",
        ),
      showLinks: z
        .boolean()
        .optional()
        .describe(
          "Mark each link with a footnote, [^3], and list the addresses after the elements. Turn " +
            "it on when you need addresses: to hand search results to browser_read_pages, or to " +
            "see where a link goes. A page may change a link on click; to be sure of the address, open it.",
        ),
      changesSince: z
        .array(z.string())
        .min(1)
        .optional()
        .describe(
          "snapshotIds of earlier snapshots, at most one per tab: each tab then gives only the lines " +
            "new or changed (+) and gone (-) since its own, with the lines they sit in. A tab with " +
            "none, on another page now, or whose changes would be longer than it, comes whole and says why. " +
            "Not with showLinks or format json.",
        ),
      timeoutMs: z.number().optional().describe("How long to wait for the page to settle."),
    },
    async ({ windowId, tabId, tabIds, includeImage, readWholePage, showLinks, format, changesSince, timeoutMs }) => {
      if (tabId && tabIds) return errorReply("Give tabId or tabIds, not both.");
      if (changesSince && (showLinks || format === "json")) {
        return errorReply("changesSince compares the plain lines; take it without showLinks and format json.");
      }

      // The snapshot reply has no title; only the layout knows it. Missing a title is no reason to fail the snapshot.
      let targets: Array<{ windowId: string; tabId: string; title?: string }>;
      if (tabIds) {
        const layout = await browserGetWindowInfo(cdp).catch(() => [] as WindowInfo[]);
        targets = [];
        for (const id of new Set(tabIds)) {
          const win = layout.find((w) => w.tabs.some((t) => t.tabId === id));
          if (!win) return errorReply(`Tab ${id} does not exist.`);
          targets.push({ windowId: win.windowId, tabId: id, title: win.tabs.find((t) => t.tabId === id)?.title });
        }
      } else {
        const target = await resolveTarget(windowId, tabId);
        if (isTargetError(target)) return errorReply(target.error);
        const title =
          target.title ??
          (await browserGetWindowInfo(cdp).catch(() => []))
            .flatMap((w) => w.tabs)
            .find((t) => t.tabId === target.tabId)?.title;
        targets = [{ ...target, title }];
      }

      // Each earlier snapshot goes to the tab it was taken in.
      const sinceByTab = new Map<string, [string, Rendered]>();
      for (const id of changesSince ?? []) {
        const old = renderedById.get(id);
        if (!old) continue;
        const twin = sinceByTab.get(old.tabId)?.[0];
        if (twin) return errorReply(`changesSince has ${twin} and ${id}, both of tab ${old.tabId}; give one per tab.`);
        sinceByTab.set(old.tabId, [id, old]);
      }
      const lost = (changesSince ?? []).filter((id) => !renderedById.has(id));
      const noSince = `none of changesSince is from this tab${lost.length ? ` (${lost.join(", ")} no longer kept)` : ""}`;

      let batch;
      try {
        batch = await takeSnapshots(cdp, {
          targets: targets.map((t) => ({
            ...t,
            long: readWholePage,
            // A picture only when asked: in a minimized window one waits out the whole deadline.
            image: includeImage === true,
            href: showLinks === true,
          })),
          timeoutMs,
        });
      } catch (error) {
        return errorReply(
          `Snapshot failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const content: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [];
      for (const t of targets) {
        const shot = batch.snapshots.find((s) => s.tabId === t.tabId);
        if (!shot) {
          const around = popupsAround(batch, t.windowId);
          const reason = (batch.failures.find((f) => f.tabId === t.tabId)?.reason ?? "no snapshot came back") + (around.length ? `. ${around.join(". ")}` : "");
          if (targets.length === 1) return errorReply(`Snapshot failed: ${reason}`);
          content.push({ type: "text", text: `tabId: ${t.tabId}\nsnapshot failed: ${reason}` });
          continue;
        }
        recordSnapshot(shot.tabId, shot.snapshotId, shot.emsns);
        rememberRendered(shot, readWholePage === true);
        const text = describeShot(shot, includeImage, format, showLinks === true, popupsAround(batch, shot.windowId));
        const since = sinceByTab.get(t.tabId);
        content.push({ type: "text", text: changesSince ? changesOnly(text, since?.[0], since?.[1], noSince) : text });
        if (includeImage && shot.annotatedImage) {
          content.push({ type: "image", data: shot.annotatedImage, mimeType: "image/png" });
        }
      }
      return { isError: batch.snapshots.length === 0, content };
    },
  );

  server.tool(
    "browser_read_pages",
    "Read web pages; use it instead of a built-in fetch tool (WebFetch): it returns the page's " +
      "own text, not a summary, including pages built by scripts and sites the person is " +
      "signed in to. Each URL opens in a background tab of an existing " +
      "window, the whole page is read and the tab closed again, so nothing is left open; tabIds " +
      "reads tabs already open, as they stand. " +
      "Returns each page's text with no element numbers — to act on a page, open it with " +
      "browser_new_tab instead. " +
      `Each page gives up to ${READ_PAGE_MAX_CHARS} characters, fewer when reading several (${READ_PAGES_TOTAL_CHARS} in all), ` +
      "and says how to read on. One page failing does not fail the others. Not for " +
      "search results URLs: engines often answer those with a captcha, so search by typing " +
      "into the engine's own search box.",
    {
      urls: z
        .array(z.string())
        .min(1)
        .max(READ_PAGES_MAX)
        .optional()
        .describe(`The pages to read, up to ${READ_PAGES_MAX}; they load in parallel.`),
      tabIds: z
        .array(z.string())
        .min(1)
        .max(READ_PAGES_MAX)
        .optional()
        .describe(
          "Tabs already open to read as they are, with urls or instead: a page the person has open or signed in to, " +
            "or one you worked in. They are left open; browser_get_window_info lists them.",
        ),
      windowId: z
        .string()
        .optional()
        .describe("Window to open the tabs for urls in; defaults to the frontmost."),
      timeoutMs: z
        .number()
        .optional()
        .describe(
          `How long each URL may take to load and draw, default ${READ_PAGE_TIMEOUT_MS}. A page still ` +
            "loading then is read as it stands, and says so.",
        ),
      from: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Start each page's text at this character, to read on where a page said it stopped."),
      maxChars: z
        .number()
        .int()
        .min(100)
        .optional()
        .describe(`Characters per page; by default ${READ_PAGE_MAX_CHARS} for up to three pages, ${READ_PAGE_MIN_SHARE} each for ten.`),
      showLinks: z
        .boolean()
        .optional()
        .describe("Mark each link [^3] and list the addresses after the text, to follow links from the page. Off by default: addresses take many characters."),
    },
    async ({ urls = [], tabIds = [], windowId, timeoutMs, from, maxChars, showLinks }) => {
      const count = urls.length + tabIds.length;
      if (count === 0) return errorReply("Give urls to open and read, or tabIds of open tabs to read.");
      if (count > READ_PAGES_MAX) return errorReply(`At most ${READ_PAGES_MAX} pages at once, urls and tabIds together.`);
      const win = urls.length ? await resolveWindow(cdp, windowId) : undefined;
      if (win && isTargetError(win)) return errorReply(win.error);
      const deadline = timeoutMs ?? READ_PAGE_TIMEOUT_MS;
      const started = Date.now();
      const layout = tabIds.length ? await browserGetWindowInfo(cdp) : [];
      const kept = tabIds.map((tabId) => ({ tabId, tab: findTab(layout, tabId) }));

      // TODO: put these tabs in a tab group of their own once the kernel has tab groups.
      const opened = win
        ? await Promise.all(
            urls.map((url) =>
              browserAddNewTab(cdp, {
                windowId: win.windowId,
                url,
                foreground: false,
                // Not load: ads and trackers hold it back for the whole wait. The snapshot then waits
                // for the screen to be quiet, so what scripts draw after the first paint is in it.
                waitUntil: "firstPaint",
                timeoutMs: deadline,
              }),
            ),
          )
        : [];
      const openedIds = opened.map((r) => (r.data?.tabId ? String(r.data.tabId) : undefined));

      try {
        // A download leaves its tab blank: nothing to snapshot.
        const downloads = opened.map((r) => r.data?.download as DownloadStarted | undefined);
        const href = showLinks === true;
        const targets = [
          ...openedIds.flatMap((tabId, i) =>
            tabId && !downloads[i] ? [{ windowId: win!.windowId, tabId, wholePage: true, href, image: false }] : [],
          ),
          ...kept.flatMap(({ tabId, tab }) => (tab ? [{ windowId: tab.windowId, tabId, wholePage: true, href, image: false }] : [])),
        ];
        const batch =
          targets.length > 0
            ? await snapshotUntilDrawn(cdp, targets, started + deadline)
            : undefined;
        // The snapshot reply has no title; only the layout knows it.
        const titles = new Map(
          (await browserGetWindowInfo(cdp).catch(() => [] as WindowInfo[]))
            .flatMap((w) => w.tabs)
            .map((t) => [t.tabId, t.title]),
        );
        const share = maxChars ?? readPageShare(count);
        // Only on a first read of pages opened here: a tab of the person's is not scrolled.
        const readable = openedIds.flatMap((tabId, i) => {
          const shot = tabId && !downloads[i] ? batch?.snapshots.find((s) => s.tabId === tabId) : undefined;
          return shot && shot.pageType !== "error" ? [shot] : [];
        });
        const grown = (from ?? 0) === 0 ? await grownWhenScrolled(cdp, readable) : new Map<string, [number, number]>();
        const notRead = (tabId: string, head: string): string => {
          const failure = batch?.failures.find((f) => f.tabId === tabId);
          const reason =
            failure?.empty && !snapshotRetryIsPointless(failure)
              ? `the page loaded but had drawn nothing ${Date.now() - started} ms after it was opened. A page built by scripts may need longer (raise timeoutMs); otherwise it is empty`
              : failure?.reason;
          return `${head}\nnot read: ${reason ?? "no snapshot came back"}`;
        };

        let read = 0;
        const blocks = urls.map((url, i) => {
          const head = `=== ${i + 1}/${count} ${url}`;
          const tabId = openedIds[i];
          if (!tabId) return `${head}\nnot read: ${opened[i].text}`;
          const download = downloads[i];
          if (download) {
            return `${head}\nnot read: the address is a download, not a page: "${download.fileName}" (download id ${download.id}); browser_list_downloads shows where it is saved and whether it finished`;
          }
          const shot = batch?.snapshots.find((s) => s.tabId === tabId);
          if (!shot) {
            // Nothing committed: the tab is still blank, which the snapshot's own reason would put as an empty page.
            return opened[i].data?.loadStatus === "timeout"
              ? `${head}\nnot read: the site sent no page within ${deadline} ms (timeoutMs); it may be down or slow`
              : notRead(tabId, head);
          }
          if (opened[i].data?.loadStatus === "failed" && shot.pageType === "error") {
            // The browser's error page: its words are the reason (DNS_PROBE_FINISHED_NXDOMAIN...), not the page.
            const said = renderWithLinks(shot.annotatedContent, { numbers: false }).text.replace(/^BUTTON .*$/gm, "").trim();
            return `${head}\nnot read: the address could not be reached. The browser's error page says:\n${said}`;
          }
          read++;
          return describeReadPage({
            url,
            head,
            shot,
            title: titles.get(tabId),
            opened: opened[i],
            deadline,
            from: from ?? 0,
            maxChars: share,
            links: href,
            grew: grown.get(tabId),
          });
        });
        for (const [k, { tabId, tab }] of kept.entries()) {
          const head = `=== ${urls.length + k + 1}/${count} tab ${tabId}${tab ? ` ${tab.url}` : ""}`;
          if (!tab) {
            blocks.push(`${head}\nnot read: tab ${tabId} does not exist`);
            continue;
          }
          const shot = batch?.snapshots.find((s) => s.tabId === tabId);
          if (!shot) {
            blocks.push(notRead(tabId, head));
            continue;
          }
          read++;
          blocks.push(describeReadPage({
            url: tab.url,
            head,
            shot,
            title: titles.get(tabId),
            // Read as it stands: whatever loading it does is the page's own.
            opened: { ok: true, text: "", data: { loadStatus: "loaded" } },
            deadline,
            from: from ?? 0,
            maxChars: share,
            links: href,
            kept: true,
          }));
        }

        const closed = urls.length ? (tabIds.length ? "; the tabs opened for urls are closed again" : "; their tabs are closed again") : "";
        return {
          isError: read === 0,
          content: [
            {
              type: "text" as const,
              text: [`Read ${read} of ${count} pages${closed}.`, ...blocks].join("\n\n"),
            },
          ],
        };
      } catch (error) {
        return errorReply(
          `Reading the pages failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        // A window opened for the reading came with a blank tab: it goes too, leaving nothing open.
        if (win) {
          await Promise.allSettled(
            [...openedIds, win.newTabId].flatMap((tabId) =>
              tabId ? [browserCloseTab(cdp, { windowId: win.windowId, tabId })] : [],
            ),
          );
        }
      }
    },
  );

  server.tool(
    "browser_get_window_info",
    "List every browser window and its tabs, with the windowId and tabId of each. When the " +
      "person says a page is already open, call this to find its tab and work there rather than " +
      "opening it again: they may have got it to a state that takes steps to reach.",
    {},
    async () => {
      try {
        const layout = await browserGetWindowInfo(cdp);
        return { content: [{ type: "text" as const, text: describeLayout(layout) }] };
      } catch (error) {
        return errorReply(
          `Reading the window layout failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  );

  // ---------------------------------------------------------------- Input

  server.tool(
    "browser_click",
    "Click an element by its number (emsn) from the latest snapshot. The kernel asks the page " +
      "where that element is right now and refuses if it has gone, moved out of reach, or is " +
      "covered by something else — it does not pretend to succeed. Passing x/y instead skips " +
      "all of that checking, so prefer emsn.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID,
      emsn: z.number().optional().describe("Element number from the snapshot; -1 a blank part of the page, with the latest snapshotId: closes a menu or popup that closes on a click outside it."),
      x: z.number().optional().describe("Fallback pixel X; only when no emsn fits."),
      y: z.number().optional().describe("Fallback pixel Y; only when no emsn fits."),
      button: z.enum(["left", "right", "middle"]).optional().describe("Default left."),
      clickCount: z.number().int().min(1).max(3).optional().describe("1 (default) to 3: 2 a double click, 3 a triple click (selects a paragraph)."),
    },
    async ({ windowId, tabId, snapshotId, emsn, x, y, button, clickCount }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      const shown = checkEmsnShown(target.tabId, snapshotId, emsn);
      if (shown) return errorReply(shown);
      return reply(
        await browserClick(cdp, {
          ...target,
          snapshotId,
          emsn,
          x,
          y,
          button,
          clickCount,
        }),
      );
    },
  );

  server.tool(
    "browser_input_text",
    "Type text into an element by its number (emsn), or into whatever has focus when no emsn " +
      "is given. Fails, typing nothing, when the field does not take focus. Also sets a " +
      "dropdown (SELECT, or its label): text is the option exactly as listed in its options; " +
      "a text field with options (suggestions), filled whole (clearText, or it was empty): one of them exactly, " +
      "filled in as a person picking it from the list does; " +
      "and a date (YYYY-MM-DD), time (HH:MM), date and time (YYYY-MM-DDTHH:MM), month (YYYY-MM), " +
      "week (YYYY-Www) or colour (#rrggbb) field, " +
      "without opening a picker. Or click the field (a date field's button at its right end): when the " +
      "next snapshot lists a picker, pick from it by number.\n" +
      "To edit a text field or editable area (a mail body, a rich-text editor) in the middle, give " +
      "one of before / after / replace / at with its emsn. Copy the words from its snapshot value " +
      "as they are written there: \\n for a line break, ¤ escapes kept; ‸ (the caret) and ⟦⟧ (the " +
      "selection) are ignored. Not found, or found in several places without occurrence: nothing " +
      "is typed and the places are listed. The text is read back afterwards and the reply quotes " +
      "the changed lines; if they differ (the editor reformatted it), it fails saying the text was " +
      "typed. Without these, text goes in at the caret; the element is clicked first unless focus is already in it.\n" +
      "Text is typed key by key, about 50 characters a second: a few thousand take a minute or more, and the call waits for it.\n" +
      "Give method \"paste\" for long text, code, a block for a spreadsheet (\\t between cells, \\n between rows) and " +
      "formatted text (format \"text/html\", text then being HTML: line breaks as <br> or <p>, pictures as <img src=\"URL\">): " +
      "it goes in at once as a person pastes, no keys pressed, so a chat box does not send on its line breaks and a code " +
      "editor does not indent or close brackets. The person's clipboard is untouched. When the page did not take the paste, " +
      "type it instead (method left out).\n" +
      "A \\n in text goes in as a character, no key pressed. To type several lines in a chat box, give " +
      "newline \"Shift+Enter\" from the start: some chat boxes send on the default line break (ChatGPT). " +
      "Some editors make no line that way: the call fails at the first line break and, when it says what " +
      "was typed was taken out again, the field is as before, so send the whole text again with newline: " +
      "the key the page says, else \"Enter\" in a post, mail, document or comment box, \"Shift+Enter\" in a chat box. " +
      "When it says words it took were not typed back, they are no longer in the field and a message may have been " +
      "sent: snapshot, then type what the field should hold in one go, with newline.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID_ALWAYS,
      text: z.string().describe("The text to type, as it is; empty with replace deletes."),
      emsn: z.number().optional().describe("Element number to type into; without one, typing goes where the snapshot's keyboard focus line says."),
      clearText: z
        .boolean()
        .optional()
        .describe("Clear the field first instead of appending. Not with a place: it clears a whole mail body, quote and signature too."),
      pressEnter: z
        .boolean()
        .optional()
        .describe("Press Enter after typing, as a person does: it submits a form, and adds a line in a multi-line box."),
      before: z.string().optional().describe("Type just before these words."),
      after: z.string().optional().describe("Type just after these words."),
      replace: z.string().optional().describe("Replace these words with text."),
      at: z.enum(["start", "end"]).optional().describe("Type at the start or end of the element's text."),
      occurrence: z
        .number()
        .int()
        .optional()
        .describe("Which place, from 1, when the words are in several; overlaps count."),
      newline: z
        .enum(["InsertNewline", "Enter", "Shift+Enter", "Ctrl+Enter", "Alt+Enter", "Meta+Enter"])
        .optional()
        .describe(
          "How each \\n starts a line: InsertNewline makes the line Enter makes without a key; the others press that key. " +
            "Left out: typed as a character. Not with method \"paste\".",
        ),
      method: z
        .enum(["type", "paste"])
        .optional()
        .describe("\"type\" (default) key by key, about 20 ms a character (1000 take 20 s), or \"paste\" all at once: use it for long text."),
      format: z
        .enum(["text/plain", "text/html"])
        .optional()
        .describe("With method \"paste\": \"text/plain\" (default) or \"text/html\", text then being HTML."),
    },
    async ({ windowId, tabId, snapshotId, text, emsn, clearText, pressEnter, before, after, replace, at, occurrence, newline, method, format }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      const shown = checkEmsnShown(target.tabId, snapshotId, emsn);
      if (shown) return errorReply(shown);
      return reply(
        await browserInputText(cdp, {
          ...target,
          snapshotId,
          text,
          emsn,
          clearText,
          pressEnter,
          before,
          after,
          replace,
          at,
          occurrence,
          newline,
          method,
          format,
        }),
      );
    },
  );

  server.tool(
    "browser_press_key",
    "Press keys, in order, where focus is: Escape closes a dialog on the page, Tab moves to the next field, " +
      "ArrowDown/Enter pick from a suggestion list, End or arrows move the caret before " +
      "browser_input_text without emsn types there, ControlOrMeta+Z undoes. Not for typing text. Refused, " +
      "nothing pressed: copy/cut/paste, and the browser's own shortcuts (use browser_close_tab, " +
      "browser_reload and so on). Replies once the page has handled the last key; it does not " +
      "say what the keys did, so snapshot to see. A list highlighted under the pointer counts " +
      "arrows from that item, which a snapshot does not show: to pick a given item, click it.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID_ALWAYS,
      keys: z
        .array(
          strictArgs("each entry of keys", {
            key: z
              .string()
              .describe(
                'An event.key name, modifiers joined with "+": "Escape", "Enter", "Tab", "Shift+Tab", ' +
                  '"ArrowDown", "Home", "End", "Backspace", "Delete", "ControlOrMeta+A", "ControlOrMeta+Z", or one ASCII character. ' +
                  "ControlOrMeta is Command on a Mac and Control elsewhere.",
              ),
            repeatCount: z.number().int().optional().describe("Times in a row; default 1."),
          }),
        )
        .describe("At most 100 presses in all."),
      emsn: z
        .number()
        .optional()
        .describe(
          "Focus this element first: clicked unless focus is already in it, so a button or link " +
            "acts and a field's caret moves to the click; a slider marked also key is focused " +
            "without a click, so its value stays. Leave out to press where focus is: the snapshot's keyboard focus line says where.",
        ),
      repeatDelayMs: z.number().optional().describe("Pause between presses, default 80."),
    },
    async ({ windowId, tabId, snapshotId, keys, emsn, repeatDelayMs }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      const shown = checkEmsnShown(target.tabId, snapshotId, emsn);
      if (shown) return errorReply(shown);
      return reply(await browserPressKey(cdp, { ...target, snapshotId, keys, emsn, repeatDelayMs }));
    },
  );

  server.tool(
    "browser_select_editable_text",
    "Select words in a text field or editable area (a mail body, a rich-text editor), as a person " +
      "drags over them, so a toolbar button (bold, colour, link) acts on them next: a click on it " +
      "can follow in the same batch. Nothing else changes, except that a click giving it focus stays. " +
      "Give one of select, from with to, or all. " +
      "Copy the words from the element's snapshot value as for browser_input_text's before/after. " +
      "The reply quotes the lines the selection is on, marked ⟦…⟧. Refused, nothing selected: not " +
      "found, or in several places without occurrence (the places are listed); an end inside a " +
      "picture, a list number or an @mention; across table cells where the editor keeps a selection " +
      "in one cell (select cell by cell); over a picture with its own editable caption (click the " +
      "picture instead); a password, read-only or disabled field.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID,
      emsn: z.number().describe("The field or editable area, from the snapshot."),
      select: z.string().optional().describe("Select these words."),
      from: z.string().optional().describe("Select from these words through those of to, both included."),
      to: z.string().optional().describe("Where a from selection ends: the first place after from."),
      all: z.boolean().optional().describe("All of the element's text (not the page). To select only your own part of a rich editor, use from/to."),
      occurrence: z
        .number()
        .int()
        .optional()
        .describe("Which place, from 1, of select's or from's words when they are in several; overlaps count."),
      toOccurrence: z.number().int().optional().describe("Which place of to's words after from, from 1."),
    },
    async ({ windowId, tabId, snapshotId, emsn, select, from, to, all, occurrence, toOccurrence }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      const shown = checkEmsnShown(target.tabId, snapshotId, emsn);
      if (shown) return errorReply(shown);
      return reply(
        await browserSelectEditableText(cdp, { ...target, snapshotId, emsn, select, from, to, all, occurrence, toOccurrence }),
      );
    },
  );

  server.tool(
    "browser_scroll",
    "Scroll. Give deltaY (how far; positive is down, as scrollTop counts) or toY (where to end " +
      "up; 0 is the top, 999999 the bottom), not both; deltaX / toX are the horizontal ones. " +
      "What scrolls is whatever is under the pointer: to scroll a pane that scrolls on its own " +
      "(a mail list, a results panel), give its emsn; emsn -1 scrolls the whole page, only when " +
      "the snapshot's page position line offers it. Replies once the scroll is at rest, saying " +
      "when it moved less than asked (at the end, or the page took the wheel); coordinates are " +
      "void after a scroll, so take a fresh snapshot to see where you are.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID.optional().describe("Required with emsn or x,y; see browser_click."),
      deltaX: z.number().optional().describe("Horizontal pixels; positive scrolls right."),
      deltaY: z.number().optional().describe("Vertical pixels; positive scrolls down."),
      toX: z.number().optional().describe("Horizontal offset to end up at."),
      toY: z.number().optional().describe("Vertical offset to end up at; past the end is the end."),
      emsn: z.number().optional().describe("The scrollable element to scroll, from the snapshot; -1 for the page."),
      x: z.number().optional().describe("With y, a viewport point to scroll at instead of an emsn; with an emsn, a spot inside it."),
      y: z.number().optional().describe("See x."),
      repeatCount: z.number().int().optional().describe("Repeat a deltaY/deltaX scroll this many times."),
      repeatDelayMs: z.number().optional().describe("Pause between repeats, default 300."),
      speed: z.number().optional().describe("Percent of human hand speed, default 100. Changes duration, not distance."),
      timeoutMs: z.number().optional().describe("How long it may take to come to rest or arrive; default 7000, more with repeatCount."),
    },
    async ({ windowId, tabId, snapshotId, emsn, x, y, ...rest }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      if (snapshotId && emsn !== BLANK) {
        const shown = checkEmsnShown(target.tabId, snapshotId, emsn);
        if (shown) return errorReply(shown);
      }
      return reply(
        await browserScroll(cdp, { ...target, ...rest, snapshotId, onEmsn: emsn, onX: x, onY: y }),
      );
    },
  );

  server.tool(
    "browser_move",
    "Hover the pointer over an element, for a menu or a tooltip that only appears under it. " +
      "Whatever appears is not numbered until you take a fresh snapshot, so hover first, then " +
      "snapshot, then act. A tooltip often shows a moment late: wait a second or two before that " +
      "snapshot (in browser_batch, a browser_wait step after the hover). The reply says where the " +
      "pointer ended up.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID,
      emsn: z.number().optional().describe("Element to hover, from the snapshot; -1 a blank part of the page, to move off a menu or card that shows under the pointer."),
      x: z
        .number()
        .optional()
        .describe("With an emsn, a spot inside that element; on its own, a viewport point."),
      y: z.number().optional().describe("See x."),
    },
    async ({ windowId, tabId, snapshotId, emsn, x, y }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      const shown = checkEmsnShown(target.tabId, snapshotId, emsn);
      if (shown) return errorReply(shown);
      return reply(await browserMove(cdp, { ...target, snapshotId, emsn, x, y }));
    },
  );

  server.tool(
    "browser_drag",
    "Press on something, carry it somewhere, let go. The one gesture a click cannot make, so " +
      "this is for sliders, panning a canvas, split bars and lists that reorder. Give the " +
      "destination exactly one way: toEmsn (with toX and toY for a spot inside it), or toX and " +
      "toY, or dx and dy. **Both ends must " +
      "already be on screen** — the far end is not scrolled into view, so scroll first.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID,
      emsn: z.number().optional().describe("Element to press on."),
      x: z
        .number()
        .optional()
        .describe("With an emsn, a spot inside it; on its own, the point to press."),
      y: z.number().optional().describe("See x."),
      toEmsn: z.number().optional().describe("Element to release over."),
      toX: z.number().optional().describe("Point to release at; needs toY."),
      toY: z.number().optional().describe("See toX."),
      dx: z.number().optional().describe("Release this far from the press, horizontally."),
      dy: z.number().optional().describe("See dx."),
      button: z.enum(["left", "right", "middle"]).optional().describe("Default left."),
      holdMs: z
        .number()
        .optional()
        .describe("How long to hold before moving. Raise it for a list that needs a long press."),
      settleMs: z
        .number()
        .optional()
        .describe("How long to rest at the far end before releasing."),
    },
    async ({ windowId, tabId, snapshotId, emsn, toEmsn, ...rest }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      for (const n of [emsn, toEmsn]) {
        const shown = checkEmsnShown(target.tabId, snapshotId, n);
        if (shown) return errorReply(shown);
      }
      return reply(
        await browserDrag(cdp, { ...target, snapshotId, emsn, toEmsn, ...rest }),
      );
    },
  );

  server.tool(
    "browser_wait",
    "Wait a set time (durationMs, 100–10000 ms), or until a text is on the page (forText) or gone " +
      "from it (gone: true): every half second the screen and about 8000px around it are read, " +
      "words, names and values alike, as whole words, case and spacing aside; not what is being " +
      "typed in the focused field. Fails when the time runs out " +
      "(timeoutMs, default 5000, at most 30000).",
    {
      ...TARGET,
      durationMs: z.number().optional().describe("Milliseconds to wait; default 2000. Not with forText."),
      forText: z.string().min(1).optional().describe("Wait until this text is on the page."),
      gone: z.boolean().optional().describe("With forText: wait until it is no longer on the page."),
      timeoutMs: z.number().optional().describe("With forText: how long to wait for it."),
    },
    async ({ windowId, tabId, durationMs, forText, gone, timeoutMs }) => {
      if (forText === undefined) {
        if (gone !== undefined || timeoutMs !== undefined) {
          return errorReply("gone and timeoutMs go with forText; for a set time give durationMs.");
        }
        return reply(await browserWait(cdp, { durationMs }));
      }
      if (durationMs !== undefined) return errorReply("durationMs is for a set time; with forText give timeoutMs.");
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await waitForText(cdp, target, forText, gone === true, timeoutMs, cancelled()));
    },
  );

  // ----------------------------------------------------------- Navigation

  server.tool(
    "browser_navigate",
    "Open a URL in a tab; with no tab of yours open, in a new tab. Element numbers from before the navigation are void afterwards.",
    {
      ...TARGET,
      url: z.string().describe("The URL to open."),
      waitUntil: WAIT_UNTIL,
      timeoutMs: z.number().optional().describe("How long to wait for the load."),
    },
    async ({ windowId, tabId, url, waitUntil, timeoutMs }) => {
      const target = await resolveTarget(windowId, tabId, true);
      if (isTargetError(target)) return errorReply(target.error);
      const { note, ...at } = target;
      return reply(withNote(note, await browserNavigate(cdp, { ...at, url, waitUntil, timeoutMs })));
    },
  );

  server.tool(
    "browser_go_back",
    "Go back one step in this tab's history. browser_get_window_info reports whether a tab " +
      "can go back; calling this when it cannot will fail.",
    { ...TARGET },
    async ({ windowId, tabId }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserGoBack(cdp, target));
    },
  );

  server.tool(
    "browser_go_forward",
    "Go forward one step in this tab's history.",
    { ...TARGET },
    async ({ windowId, tabId }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserGoForward(cdp, target));
    },
  );

  server.tool(
    "browser_reload",
    "Reload the tab. Element numbers from before the reload are void afterwards.",
    {
      ...TARGET,
      resubmitForm: z
        .boolean()
        .optional()
        .describe(
          "A page reached by submitting a form is not reloaded unless this is true, since reloading sends the form again. " +
            "True only when sending it again just asks again (a search, filter, query or list page); never after an order, " +
            "a payment, a message or a post.",
        ),
    },
    async ({ windowId, tabId, resubmitForm }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserReload(cdp, { ...target, resubmitForm }));
    },
  );

  server.tool(
    "browser_stop_loading",
    "Stop the page loading in this tab, like the browser's stop button.",
    { ...TARGET },
    async ({ windowId, tabId }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserStopLoading(cdp, target));
    },
  );

  // ------------------------------------------------------ Tabs and windows

  server.tool(
    "browser_new_tab",
    "Open a new tab. Returns the new tabId.",
    {
      url: z.string().optional().describe("URL to open; defaults to a blank tab."),
      windowId: z
        .string()
        .optional()
        .describe("Window to open it in; defaults to the frontmost."),
      foreground: z.boolean().optional().describe("Bring the new tab to the front."),
      waitUntil: WAIT_UNTIL,
      timeoutMs: z.number().optional().describe("How long to wait for the load."),
    },
    async ({ windowId, ...rest }) => {
      const win = await resolveWindow(cdp, windowId);
      if (isTargetError(win)) return errorReply(win.error);
      const opened = await browserAddNewTab(cdp, { windowId: win.windowId, ...rest });
      touch(opened.data?.tabId);
      return reply(opened);
    },
  );

  server.tool(
    "browser_select_tab",
    "Bring a tab to the front of its window, so a person looking at that window sees it. Not " +
      "needed before a snapshot or an action: every tool works on background tabs and hidden " +
      "windows as they are, given the tabId. It does not bring the window itself on screen; " +
      "browser_show does that. browser_get_window_info lists the ids. If the window is the " +
      "person's, they may be asked first; the reply says so.",
    {
      windowId: z.string().describe("The tab's window."),
      tabId: z.string().describe("The tab to bring forward."),
    },
    async ({ windowId, tabId }) => {
      // browserSelectTab signals failure by throwing.
      let note: string;
      try {
        note = await browserSelectTab(cdp, { windowId, tabId });
      } catch (error) {
        return errorReply(
          `Selecting the tab failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      touch(tabId);
      return {
        content: [{ type: "text" as const, text: `Tab ${tabId} is now in front${note}.` }],
      };
    },
  );

  server.tool(
    "browser_close_tab",
    "Close a tab, to clean up the tabs you opened once you are done with them. Returns how many " +
      "tabs its window has left. A tab no agent is working in is brought to the front and the " +
      "person is asked first: they may keep it, and it closes if nobody answers within 10 s. If " +
      "the page asks \"Leave site?\" to keep unsaved input, the tab stays open and the reply says " +
      "so: do not close it again, hand it to the person or leave it. To close a whole window use " +
      "browser_close_window.",
    { ...TARGET },
    async ({ windowId, tabId }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      shownByTab.delete(target.tabId);
      return reply(await browserCloseTab(cdp, target));
    },
  );

  server.tool(
    "browser_new_window",
    "Open a new browser window. Returns the new windowId.",
    {
      url: z.string().optional().describe("URL to open in the first tab."),
      hideWindow: z.boolean().optional().describe("Keep the window off screen."),
      incognito: z.boolean().optional().describe("Open an incognito window."),
    },
    async (params) => {
      const opened = await newWindowInProfile(cdp, params);
      touch(opened.data?.tabId);
      return reply(opened);
    },
  );

  server.tool(
    "browser_close_window",
    "Close a browser window and every tab in it. Other windows are unaffected. To close a " +
      "single tab use browser_close_tab.",
    { windowId: z.string().describe("The window to close.") },
    async ({ windowId }) => reply(await browserCloseWindow(cdp, { windowId })),
  );

  server.tool(
    "browser_show",
    "Bring a window on screen. Windows driven by an agent are often hidden or off screen, so " +
      "show one before asking a person to look at it.",
    {
      windowId: z.string().describe("The window to show."),
      toState: z.enum(["Restore", "Maximized"]).optional().describe("Default Restore."),
    },
    async ({ windowId, toState }) => {
      // browserShow returns void and signals failure by throwing.
      try {
        await browserShow(cdp, { windowId, toState });
      } catch (error) {
        return errorReply(
          `Showing the window failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return {
        content: [{ type: "text" as const, text: `Window ${windowId} is on screen.` }],
      };
    },
  );

  server.tool(
    "browser_minimize",
    "Minimize one of your windows (every tab in it yours), to keep it out of a person's way while you work in it. Pages in it " +
      "keep running at full speed and snapshots keep working. browser_show brings it back.",
    {
      windowId: z.string().describe("The window to minimize."),
    },
    async ({ windowId }) => reply(await browserMinimize(cdp, { windowId })),
  );

  server.tool(
    "browser_set_audio_muted",
    "Mute or unmute one tab, as the speaker icon on the tab does, for example a video page playing " +
      "sound while you work. The page keeps playing, only silent. It belongs to the tab, not the " +
      "site: it lasts through navigation in that tab and leaves other tabs on the same site alone. " +
      "The reply gives the mute state read back from the tab.",
    { ...TARGET, muted: z.boolean().describe("true mutes, false unmutes.") },
    async ({ windowId, tabId, muted }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserSetAudioMuted(cdp, { ...target, muted }));
    },
  );

  // ------------------------------------------- Popups and human handover

  server.tool(
    "browser_close_popup_bubble",
    "Answer the popup blocking a tab (permission bubbles, dialogs, a page's own confirm or prompt). browser_take_snapshot " +
      "reports which popups are open and what each one accepts. When unsure use dismiss: it " +
      "refuses without writing a decision into the browser profile, where it would outlive " +
      "the task.",
    {
      ...TARGET,
      action: z
        .enum(["accept", "allowOnce", "allow", "deny", "dismiss", "ignore"])
        .optional()
        .describe("Default dismiss, the most conservative one. On a page's own confirm or prompt (pageDialog): accept is OK, dismiss Cancel."),
      promptText: z
        .string()
        .optional()
        .describe("For a page's prompt with accept: the text to answer; without it, the text already in its box."),
    },
    async ({ windowId, tabId, action, promptText }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserClosePopupBubble(cdp, { ...target, action, promptText }));
    },
  );

  // ------------------------------------------------------------ Files

  server.tool(
    "browser_choose_files",
    "Give a page the files it asks for, to upload, attach or open them, or say where to save. " +
      "Click the site's own upload, attach, open or save button: no system dialog opens, and the " +
      "snapshot shows a \"file chooser open\" line with its mode (single, multiple, folder or " +
      "save) and the file types the page accepts. Downloads that ask where to save, and the PDF " +
      "viewer's download button, show it too. The line can show a second after the click: when " +
      "it is not there, snapshot again before clicking again. Find the files with " +
      "browser_list_files and pass their absolute paths here; the page gets them as if the person " +
      "had picked them. When the button opens nothing, click the file field (INPUT:file) the " +
      "snapshot shows at the same place; never type a path into one. In folder mode give one " +
      "folder. In save mode give one path shorter than 248 characters: a missing folder is " +
      "made, an existing file replaced. When the line says the page gets the file itself, the " +
      "page can change it later without asking. Refused, the chooser staying open, when a path " +
      "is relative or missing or does not fit the mode, or is a place or file type the browser " +
      "keeps pages from (system folders, .exe). Cancel with browser_close_popup_bubble. A file " +
      "field the snapshot shows then lists the chosen names.",
    {
      ...TARGET,
      paths: z
        .array(z.string().min(1))
        .min(1)
        .describe("Absolute paths on this computer: one file for single, any number for multiple, one folder for folder, the path to save to for save."),
    },
    async ({ windowId, tabId, paths }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserChooseFiles(cdp, { ...target, paths }));
    },
  );

  server.tool(
    "browser_list_files",
    "List files on this computer, to find the ones to give a page with browser_choose_files. " +
      "Without path it lists places to start from: Desktop, Documents, Downloads (where this " +
      "browser saves), Pictures and the drives. With path it lists that folder, one line per " +
      "entry with its size and time, newest first. Names, sizes and times only; no file is " +
      "opened. To search, give pattern: \"*.pdf\" in this folder, \"**/*invoice*\" up to 5 " +
      "levels below. types takes a file chooser's types as they are.",
    {
      path: z.string().min(1).optional().describe("An absolute folder path. Left out: the places to start from."),
      pattern: z
        .string()
        .min(1)
        .optional()
        .describe("Name pattern, any case: \"*.pdf\" this folder only, \"**/*.pdf\" up to 5 levels below too."),
      types: z
        .array(z.string().min(1))
        .optional()
        .describe("Only files of these types (\".pdf\", \"image/*\"); folders are still listed."),
      sortBy: z
        .enum(["modified", "name", "size"])
        .optional()
        .describe("\"modified\" (default, newest first), \"name\" or \"size\" (largest first)."),
      limit: z.number().int().min(1).max(1000).optional().describe("Entries per page, default 100."),
      cursor: z
        .string()
        .min(1)
        .optional()
        .describe("For the next page: the cursor the last reply gave, with the same other parameters."),
      showHidden: z
        .boolean()
        .optional()
        .describe("Also hidden and system files, and the folders a ** search skips (node_modules, names starting with \".\")."),
    },
    async (args) => reply(await browserListFiles(cdp, args)),
  );

  server.tool(
    "browser_list_downloads",
    "List this browser's latest downloads, newest first: id, file name, state, size, start time " +
      "and where it is saved. A download a click set off shows in the tab's next snapshot by id, " +
      "and browser_navigate, browser_new_tab and browser_read_pages say when a URL is a download; follow them here. A download the " +
      "browser holds as possibly harmful waits for a person; you cannot keep it.",
    {
      limit: z.number().int().min(1).max(100).optional().describe("How many, default 10."),
    },
    async (args) => reply(await browserListDownloads(cdp, args)),
  );

  server.tool(
    "browser_batch",
    "Run several page actions on one tab in a row, then get a fresh snapshot back — one call " +
      "instead of one per step; worth it for a single action too. Steps aim with the numbers of " +
      "one snapshot. For something an earlier step makes appear (a suggestion list, a menu), " +
      "wait for it with browser_wait forText, then aim with find instead of emsn: " +
      '{"tool": "browser_click", "args": {"find": {"text": "Bluetooth headphones"}}}. ' +
      "Stops at the first failure, unless the step says onFail: skip (a banner that may not " +
      "show). After a step the browser says changed the page, the later steps that aim by number " +
      "are not run; waits and finds still are.",
    {
      ...TARGET,
      snapshotId: SNAPSHOT_ID.optional().describe("From the snapshot the numbers were read from; required when any step names an emsn (a step may carry its own in args instead)."),
      actions: z
        .array(
          strictArgs("each step", {
            tool: z.enum(BATCHABLE, {
              errorMap: () => ({ message: `each step is {"tool": "browser_click", "args": {"emsn": 9}}; tool is one of ${BATCHABLE.join(", ")}` }),
            }),
            args: z
              .record(z.string(), z.any())
              .optional()
              .describe(
                "That tool's own arguments, without windowId/tabId: browser_wait {durationMs} or {forText}, " +
                  "browser_scroll {deltaY} or {toY}, browser_press_key {keys: [{key}]}. In place of emsn, find " +
                  "{text, tag?, nth?}: the element showing that text as whole words (its words, name, value or hint; " +
                  "the innermost, an exact match first) in a snapshot taken at that step, the " +
                  "screen and about 8000px around it. Several " +
                  "matching fail the step, listing them: add tag (BUTTON, A, INPUT...) or nth (from 1).",
              ),
            onFail: z
              .enum(["stop", "skip"])
              .optional()
              .describe("stop (default): end the batch at this step's failure. skip: note it and go on. Invalid arguments stop it either way."),
          }),
        )
        .min(1),
      snapshot: z
        .enum(["full", "changes", "none"])
        .optional()
        .describe(
          "The snapshot after the steps. full (default): the whole of it. changes: only the lines " +
            "new or changed (+) and gone (-) since snapshotId's snapshot, with the lines they sit " +
            "in; the whole of it, saying why, when there is none to compare with (another page, " +
            "no snapshotId) or the changes would be longer. none: no snapshot.",
        ),
      showLinks: z.boolean().optional().describe("The snapshot after the steps lists link addresses, as browser_take_snapshot's showLinks. Not with snapshot: changes."),
      includeImage: z.boolean().optional().describe("The snapshot after the steps comes with its screenshot, as browser_take_snapshot's includeImage."),
    },
    async ({ windowId, tabId, snapshotId, actions, snapshot, showLinks, includeImage }) => {
      if (snapshot === "changes" && showLinks) {
        return errorReply("snapshot: changes compares the plain lines; ask for it without showLinks.");
      }
      // Held now: the snapshots a long wait takes push it out of the kept ones.
      const before = snapshotId ? renderedById.get(snapshotId) : undefined;
      const resolved = await resolveTarget(windowId, tabId, actions[0]?.tool === "browser_navigate");
      if (isTargetError(resolved)) return errorReply(resolved.error);
      const { note, ...target } = resolved;
      const lines: string[] = note ? [note] : [];
      let failed = false;
      const once = "windowId and tabId are given once, for the whole batch";
      // Where the page changed or navigated: steps after it that aim by number were planned on a
      // page that is gone, so the batch stops at the first of them. Waits and finds still run.
      let changed: { at: number; navigated: boolean } | undefined;
      for (const [i, step] of actions.entries()) {
        if (cancelled()?.aborted) {
          lines.push(`Cancelled before step ${i + 1}: it and the later ones were not run.`);
          return { isError: true, content: [{ type: "text" as const, text: lines.join("\n") }] };
        }
        if (changed && aimsWithNumbers(step.args)) {
          lines.push(
            changed.navigated
              ? `Stopped at step ${i + 1}: step ${changed.at} navigated, so the numbers this step and the later ones use no longer apply.` +
                  (snapshot === "none" ? " Take a snapshot for new ones." : " Read them off the snapshot below.")
              : `Stopped at step ${i + 1}: step ${changed.at} changed the page, so this step and the later ones, aimed with numbers from before the change, were not run.`,
          );
          break;
        }
        const run = handlers.get(step.tool)!;
        const skip = step.onFail === "skip";
        /** Reports a failed step; true when the batch stops at it. */
        const fails = (text: string): boolean => {
          lines.push(`${i + 1}. ${step.tool} ${skip ? "FAILED, skipped" : "FAILED"}: ${text}`);
          if (!skip) failed = true;
          return !skip;
        };
        let args: Record<string, unknown> = step.args ?? {};
        const own = typeof args.snapshotId === "string" && args.snapshotId.trim() ? args.snapshotId : undefined;
        let stepSnapshotId =
          own ?? (aimsWithNumbers(args) || args.find !== undefined ? snapshotId : (latestByTab.get(target.tabId) ?? snapshotId));
        const shape = shapes.get(step.tool);
        let found = "";
        if (args.find !== undefined) {
          const { find, ...rest } = args;
          const f = FIND.safeParse(find);
          const why = !shape?.emsn
            ? `${step.tool} takes no element, so no find`
            : ["emsn", "x", "y"].some((k) => rest[k] !== undefined)
              ? "find is in place of emsn or x/y, not with them"
              : f.success
                ? ""
                : f.error.issues.map((e) => `find${e.path.length ? `.${e.path.join(".")}` : ""}: ${e.message}`).join("; ");
          if (why || !f.success) {
            lines.push(`${i + 1}. ${step.tool} FAILED: invalid arguments (${why})`);
            failed = true;
            break;
          }
          const shot = await lookAt(cdp, target);
          const hit = typeof shot === "string" ? { error: `no snapshot to find it in: ${shot}` } : findElement(shownLines(shot.annotatedContent), f.data);
          if ("error" in hit) {
            if (fails(hit.error)) break;
            continue;
          }
          // Found by our rule in a snapshot the host never saw, so it is recorded as shown.
          const seen = shot as TabSnapshot;
          recordSnapshot(seen.tabId, seen.snapshotId, seen.emsns);
          args = { ...rest, emsn: hit.emsn };
          stepSnapshotId = seen.snapshotId;
          found = ` (found emsn ${hit.emsn}: ${hit.shown})`;
        }
        // Held to the tool's own schema as a single call is; the batch gives the window and tab.
        if (shape) {
          const { windowId: _w, tabId: _t, snapshotId: _s, ...own } = shape;
          const parsed = strictArgs(
            step.tool,
            { ...own, ...(_s ? { snapshotId: z.string().optional() } : {}) },
            { windowId: once, tabId: once },
          ).safeParse(args);
          if (!parsed.success) {
            const why = parsed.error.issues.map((e) => `${e.path.join(".") || "args"}: ${e.message}`).join("; ");
            lines.push(`${i + 1}. ${step.tool} FAILED: invalid arguments (${why})`);
            failed = true;
            break;
          }
          args = parsed.data;
        }
        const res = await run({ ...args, ...target, snapshotId: stepSnapshotId });
        const text = res.content.map((c) => c.text ?? "").join(" ");
        if (res.isError) {
          if (fails(`${text}${found}`)) break;
          continue;
        }
        lines.push(`${i + 1}. ${step.tool}${found}: ${text}`);
        if (NAVIGATING.has(step.tool)) {
          changed = { at: i + 1, navigated: true };
        } else if (!changed && /page has changed/i.test(text)) {
          // A run of middle clicks goes on: each opens a link elsewhere and leaves this page alone
          // (the change reported is the link scrolled into view); a stray one costs a background tab.
          const aiming = actions.slice(i + 1).filter((s) => aimsWithNumbers(s.args));
          if (!(isMiddleClick(step) && aiming.every(isMiddleClick))) changed = { at: i + 1, navigated: false };
        }
      }
      const done = { type: "text" as const, text: lines.join("\n") };
      if (snapshot === "none") return { isError: failed, content: [done] };
      // Some clients join the blocks with nothing between them.
      done.text += "\n";
      const shot = await handlers.get("browser_take_snapshot")!({ ...target, showLinks, includeImage: includeImage === true });
      const content = shot.content.map((c) => ({ ...c }));
      if (snapshot === "changes" && !shot.isError && content[0]?.type === "text") {
        content[0].text = changesOnly(content[0].text ?? "", snapshotId, before);
      }
      // The snapshot tool's blocks as it made them: text, and the screenshot when asked for.
      return { isError: failed, content: [done, ...(content as CallToolResult["content"])] };
    },
  );

  server.tool(
    "browser_start_human_control",
    "Hand the tab to a person so they can use the real keyboard and mouse on it. Required for " +
      "anything only a person can do — a password, a code sent to them, a captcha, proving who " +
      "they are — because while the agent drives the tab their physical input does not reach " +
      "the page at all. The window is brought on screen. While the person has it, every " +
      "command on that tab fails except browser_take_snapshot and browser_wait, which is how you tell " +
      "when they are done: wait for a text the page shows afterwards. Call browser_stop_human_control to resume.",
    {
      ...TARGET,
      showWindow: z
        .boolean()
        .optional()
        .describe("Bring the window on screen. Default true; leave it on."),
    },
    async ({ windowId, tabId, showWindow }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserStartHumanControl(cdp, { ...target, showWindow }));
    },
  );

  server.tool(
    "browser_stop_human_control",
    "Take the tab back and resume automating it. A tab you handed over with " +
      "browser_start_human_control comes back at once; for any other tab the person is asked " +
      "first and may refuse.",
    { ...TARGET },
    async ({ windowId, tabId }) => {
      const target = await resolveTarget(windowId, tabId);
      if (isTargetError(target)) return errorReply(target.error);
      return reply(await browserStopHumanControl(cdp, target));
    },
  );
}
