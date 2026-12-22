/**
 * Every field of the replies to the commands BrowserDo sends, as the embiody_protocol.pdl it was
 * built against declares them: a nested one with its type ("TabInfo[]"), "" for the rest. With the
 * versions matched no reply has a field outside these, so one is a sign this BrowserDo is behind.
 * The contract test holds this to the pdl, field for field; read or not, each is listed.
 */
type Fields = Record<string, string>;

const REPLIES: Record<string, Fields> = {
  browserNewWindow: { windowId: "", tabId: "", success: "" },
  browserCloseWindow: { success: "", extraInfo: "ExtraInfo" },
  browserShow: { success: "" },
  browserHide: { success: "" },
  browserIsHidden: { isHidden: "" },
  browserGetWindowInfo: { windows: "WindowInfo[]", success: "" },
  browserSelectTab: { success: "", extraInfo: "ExtraInfo" },
  browserNavigate: { windowId: "", tabId: "", title: "", url: "", loadStatus: "", extraInfo: "ExtraInfo", download: "DownloadStarted" },
  browserCloseTab: { remainingTabsCount: "", success: "", extraInfo: "ExtraInfo" },
  browserGoBack: { windowId: "", tabId: "", title: "", url: "", loadStatus: "", extraInfo: "ExtraInfo" },
  browserGoForward: { windowId: "", tabId: "", title: "", url: "", loadStatus: "", extraInfo: "ExtraInfo" },
  browserReload: { windowId: "", tabId: "", title: "", url: "", loadStatus: "", extraInfo: "ExtraInfo" },
  browserStopLoading: { wasLoading: "", extraInfo: "ExtraInfo" },
  browserSetAudioMuted: { muted: "", success: "", extraInfo: "ExtraInfo" },
  browserNewTab: { windowId: "", tabId: "", title: "", url: "", loadStatus: "", download: "DownloadStarted" },
  browserClick: { success: "", message: "", extraInfo: "ExtraInfo" },
  browserMove: { success: "", x: "", y: "", message: "", extraInfo: "ExtraInfo" },
  browserDrag: { success: "", x: "", y: "", toX: "", toY: "", message: "", extraInfo: "ExtraInfo" },
  browserInputText: { success: "", message: "", editedText: "", extraInfo: "ExtraInfo" },
  browserSelectEditableText: { success: "", message: "", selectedText: "", extraInfo: "ExtraInfo" },
  browserPressKey: { success: "", message: "", extraInfo: "ExtraInfo" },
  browserScroll: { success: "", message: "", extraInfo: "ExtraInfo" },
  browserClosePopupBubble: { closed: "", types: "", appliedAction: "", extraInfo: "ExtraInfo" },
  browserChooseFiles: { fileCount: "" },
  browserListFiles: { places: "FilePlace[]", path: "", entries: "FileEntry[]", more: "", cursor: "", message: "" },
  browserListDownloads: { downloads: "DownloadInfo[]" },
  browserTakeSnapshot: { windows: "SnapshotWindowResult[]", browserPopups: "PopupInfo[]" },
  browserStartHumanControl: { success: "" },
  // reason: kept for BrowserDo 0.9.7 and older; success says it already.
  browserStopHumanControl: { success: "", reason: "", extraInfo: "ExtraInfo" },
  browserSetClientInfo: { success: "" },
};

const TYPES: Record<string, Fields> = {
  ExtraInfo: { humanPrompt: "HumanPrompt" },
  HumanPrompt: { outcome: "", joined: "", queuedMs: "" },
  WindowInfo: { windowId: "", index: "", title: "", isHidden: "", windowState: "", hasGhostTab: "", profile: "", incognito: "", tabs: "TabInfo[]" },
  TabInfo: { tabId: "", index: "", title: "", url: "", isForeground: "", isGhost: "", canGoBack: "", canGoForward: "", isMuted: "", isAudible: "" },
  DownloadStarted: { id: "", fileName: "" },
  FilePlace: { name: "", path: "" },
  FileEntry: { name: "", kind: "", size: "", modified: "", cloudOnly: "" },
  DownloadInfo: { id: "", fileName: "", path: "", state: "", receivedBytes: "", totalBytes: "", url: "", tabId: "", startTime: "" },
  SnapshotWindowResult: { windowId: "", popups: "PopupInfo[]", tabs: "SnapshotTabResult[]" },
  PopupInfo: { type: "", mode: "", control: "", dialogType: "", defaultPrompt: "", accept: "", suggestedName: "", pageCanWrite: "", message: "", title: "", availableActions: "" },
  SnapshotTabResult: {
    windowId: "", tabId: "", success: "", url: "", pageType: "", snapshotId: "", image: "", annotatedImage: "",
    annotatedContent: "", popups: "PopupInfo[]", downloads: "DownloadStarted[]", pageAlerts: "", pageAlertsDropped: "", elapsedMs: "", message: "",
  },
};

export const REPLY_FIELDS: Readonly<Record<string, Fields>> = REPLIES;
export const TYPE_FIELDS: Readonly<Record<string, Fields>> = TYPES;

/** The fields of a reply to `command` (without "Embiody.") that are not in the table, as paths: "browserNavigate.loadTimeMs". */
export function unknownReplyFields(command: string, reply: unknown): string[] {
  const fields = REPLIES[command];
  const found: string[] = [];
  if (fields) walk(reply, fields, command, found);
  return found;
}

function walk(value: unknown, fields: Fields, at: string, found: string[]): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (!Object.hasOwn(fields, key)) {
      found.push(`${at}.${key}`);
      continue;
    }
    const type = fields[key];
    if (!type) continue;
    const nested = TYPES[type.replace(/\[\]$/, "")];
    for (const item of type.endsWith("[]") && Array.isArray(inner) ? inner : [inner]) walk(item, nested, `${at}.${key}`, found);
  }
}
