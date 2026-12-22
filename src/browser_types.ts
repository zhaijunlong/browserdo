// Shapes the browser's replies are read into (embiody_protocol.pdl), shared by browser-actions and the tools.

/**
 * A popup currently open on a tab (or on the window it belongs to); matches the pdl's PopupInfo.
 *
 * browserTakeSnapshot hands this over as "what is in the way on the page", so the model need
 * not infer it after the fact from "click failed: obscured".
 */
export interface PopupInfo {
  /**
   * One of permission / bubble / pageDialog / modalDialog / omnibox / nativeDialog / menu /
   * systemMenu / taskManager / beforeUnload / fileChooser / picker.
   */
  type: string;
  /** picker: the control that opened it, "date", "time", "datetime-local", "month", "week", "color", "select" or "suggestions". */
  control?: string;
  /** pageDialog: the page's alert, confirm or prompt. */
  dialogType?: string;
  /** pageDialog of a prompt: what its box holds already. */
  defaultPrompt?: string;
  /** fileChooser: "single", "multiple", "folder" or "save". */
  mode?: string;
  /** fileChooser: the page's accept list ("image/*", ".pdf"); empty for any file. */
  accept?: string[];
  /** fileChooser in "save" mode: the name offered. */
  suggestedName?: string;
  /** fileChooser: the page gets the files or folder themselves and can change them, not copies. */
  pageCanWrite?: boolean;
  /** The popup's text, only when Chromium provides structured text (permission popups only). */
  message?: string;
  /** The popup's title, likewise only when the layer below gives one (some bubbles have no title). */
  title?: string;
  /**
   * Which actions browserClosePopupBubble accepts for **this** popup.
   * permission takes allowOnce/allow/deny/dismiss/ignore (allowOnce appears only on
   * permissions that really have session-scoped grants, which today means geolocation);
   * pageDialog takes accept (OK) and dismiss (Cancel); beforeUnload accepts none (it is the
   * person's to answer); every other type accepts dismiss only.
   */
  availableActions: string[];
}

/** A download an action set off (DownloadStarted in embiody_protocol.pdl). */
export interface DownloadStarted {
  id: string;
  fileName: string;
}

/** One tab (matching TabInfo in embiody_protocol.pdl). */
export interface TabInfo {
  tabId: string;
  index: number;
  title: string;
  url: string;
  isForeground: boolean;
  isAgentTab: boolean;
  /** Whether browserGoBack will do anything: false means there is no earlier history entry and calling it must fail. */
  canGoBack: boolean;
  /** Likewise for browserGoForward; only true after going back at least once. */
  canGoForward: boolean;
  isMuted: boolean;
  /** Whether the page is making sound right now. A muted tab that is still playing is still true here. */
  isAudible: boolean;
}

/** One browser window and its tabs (matching WindowInfo in embiody_protocol.pdl). */
export interface WindowInfo {
  windowId: string;
  index: number;
  title: string;
  isHidden: boolean;
  /** One of "minimized" | "fullscreen" | "maximized" | "normal". */
  windowState: string;
  hasAgentTab: boolean;
  /** Its profile's folder name (Default, Profile 1); undefined from a browser that does not say. */
  profile?: string;
  incognito: boolean;
  tabs: TabInfo[];
}

/**
 * One tab's snapshot: the annotated image, the raw image, annotatedContent and this batch's
 * snapshotId — all one set.
 *
 * **The authority on numbers is annotatedContent, not the annotated image.** The image draws
 * only some of them: one snapshot of Ctrip's home page had 138 emsn in annotatedContent while
 * the big orange Search button (emsn 66) carried no label at all. The image answers "which
 * one"; annotatedContent answers "what is its number".
 */
export interface TabSnapshot {
  windowId: string;
  tabId: string;
  /**
   * The id of this snapshot, "<page id>-<n>". **Required by every element action** (click,
   * inputText, pressKey, selectEditableText, move, drag; scroll when it names a pane).
   *
   * An element keeps its emsn across the snapshots of a page, so with an emsn any snapshot of
   * the current page is accepted and a number whose element is gone is refused; with
   * coordinates only the latest one is. A navigation or reload starts a new page.
   */
  snapshotId: string;
  /**
   * Where the tab was at capture time, as the snapshot entry itself reports it.
   *
   * Not the address the caller asked for: a navigation ending in a download or a 204 leaves the
   * tab on the page it was already showing, and a redirect lands somewhere else again. The
   * layout read before the capture can therefore name a different page than the one photographed.
   */
  url: string;
  title: string;
  /**
   * What kind of page was photographed: normal / error / plugin / crashed.
   *
   * Deliberately a plain string — the kernel may add values, and a union type here would refuse
   * a page the browser can already show. Only the three non-normal ones are acted on; see
   * describePageType.
   */
  pageType?: string;
  /**
   * The annotated image (pdl: annotatedImage).
   *
   * Absent when none was asked for, or when the browser could not get a picture in time: a
   * window off the screen (minimized) paints nothing for a page it navigated to meanwhile.
   * The element numbers are good either way; noImageReason carries the browser's words.
   */
  annotatedImage?: string;
  /** Why a requested picture is missing, in the browser's words. */
  noImageReason?: string;
  annotatedContent: string;
  /**
   * annotatedContent rendered into the flat text a model reads (see annotated_content.ts), and
   * the one-line page position above it: raw JSON is several times larger, carries no position
   * line, and has emsn as strings where the actions take integers.
   */
  rendered: string;
  position: string;
  /** Where the next key goes (renderFocus); "" from a browser too old to say. */
  focus: string;
  /**
   * The popups open on **this tab itself** at capture time: permission, modalDialog and
   * beforeUnload.
   *
   * Popups are scoped in three layers. Menus, the address bar dropdown and
   * toolbar bubbles belong to the **window** (SnapshotBatchResult.windowPopups); the
   * task manager belongs to the **whole browser** (browserPopups). Reporting a
   * window's menu on a tab tells a falsehood about every tab in that window.
   */
  popups: PopupInfo[];
  /** Downloads this tab started since its previous snapshot (a click on a download link). */
  downloads?: DownloadStarted[];
  /** How long this item took from command arrival to data ready (including time queued behind other items' PNG encoding). */
  elapsedMs?: number;
  /**
   * Every emsn **shown to the model**, used to block a number we never showed; undefined when
   * the content would not parse.
   *
   * The kernel only validates that a number belongs to this batch; its table holds more numbers
   * than annotatedContent renders, so an unshown number is still clicked (see recordSnapshot in
   * tools/thin.ts).
   */
  emsns?: ReadonlySet<string>;
  /**
   * The kernel's note on what this capture lacks: the page or frames in it still loading, a PDF
   * whose text is not in it, a crashed or error page. When present it must reach the model.
   */
  loadingMessage?: string;
}

/** A tab that could not be captured. A soft failure: tell the model why so it can change approach, rather than failing the whole call. */
export interface TabSnapshotFailure {
  tabId: string;
  /** The wording for the model: already phrased so it can act on it. */
  reason: string;
  /**
   * The kernel's own words, used only to judge "is this worth retrying".
   *
   * reason cannot be used for that: reason is translated ("No Tab found" becomes "the tab no
   * longer exists"), while isDeterministicSnapshotFailure matches the kernel's original text.
   * Matching a translation against the original means a deterministic failure is taken for a
   * transient one and retried for nothing — which is measurably what happened.
   */
  raw?: string;
  /**
   * The entry's pageType, when the kernel could still read it off a failed tab. A crashed or
   * error page is a second reason recapturing is pointless, independent of the message text.
   */
  pageType?: string;
  /** The tab answered, with no elements. */
  empty?: boolean;
}

/** How many tabs one browser_take_snapshot may capture. */
export const MAX_SNAPSHOT_TABS = 20;

/**
 * Whether a popup is in the way of the tab. A file chooser waits for an answer, and a picker is
 * read in the snapshot and clicked by number; neither takes the page's clicks.
 */
export function blocksTab(p: PopupInfo): boolean {
  return p.type !== "fileChooser" && p.type !== "picker";
}
