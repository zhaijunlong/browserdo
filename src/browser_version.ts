/**
 * The oldest Embiody this BrowserDo works with; older, every tool fails. Raise it only when BrowserDo
 * cannot work at all with a browser that old (docs/browser-versions.md).
 */
export const MIN_EMBIODY_VERSION = "0.9.0.3";

/**
 * The first Embiody with everything this BrowserDo uses. Raise it, with docs/browser-versions.md, when
 * BrowserDo starts using something newer; that browser must then be released with at least this number.
 */
export const FULL_EMBIODY_VERSION = "1.0.0.0";

/** Where the browser checks for an update and offers to install it. */
export const BROWSER_UPDATE_URL = "chrome://settings/help";

/** The Embiody version in /json/version's Browser field ("Chrome/156.0.8078.12 Embiody/0.9.0.4"). */
export function parseEmbiodyVersion(browser: string | undefined): string | undefined {
  return /\bEmbiody\/(\d+(?:\.\d+)*)/.exec(browser ?? "")?.[1];
}

/** Numeric comparison, part by part; a missing part counts as 0, and 1.0.0-e2e.2 as 1.0.0. */
export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [a, b].map((v) => v.split("-")[0].split(".").map(Number));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/**
 * A browser's refusal of a command, parameter or value it does not know, with advice to update added when
 * it is older than FULL_EMBIODY_VERSION; any other text unchanged.
 */
export function withUpdateNote(refusal: string, version: string): string {
  const unknown = /' wasn't found$|\bhas no (parameter|field) "|\btakes no parameters, and was sent |^unknown action "|"(ControlOrMeta|Meta)" is not a modifier\b/i;
  if (compareVersions(version, FULL_EMBIODY_VERSION) >= 0 || !unknown.test(refusal)) return refusal;
  return (
    `${refusal}${/[.!?]$/.test(refusal) ? "" : "."} This Embiody is ${version}; it takes ` +
    `${FULL_EMBIODY_VERSION} or newer. Ask the person to update it at ${BROWSER_UPDATE_URL} and restart it. What else it can do still works.`
  );
}

/** Thrown for every command while the browser is too old or its version unreadable. */
export class BrowserVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserVersionError";
  }
}

export type VersionVerdict =
  | { ok: true; version: string }
  | { ok: false; tooOld: boolean; message: string };

export function checkEmbiodyVersion(browser: string | undefined): VersionVerdict {
  const version = parseEmbiodyVersion(browser);
  if (!version) {
    return {
      ok: false,
      tooOld: false,
      message:
        `Could not read the Embiody version from this browser (it reports "${browser ?? "nothing"}"). ` +
        `BrowserDo needs Embiody ${MIN_EMBIODY_VERSION} or newer.`,
    };
  }
  if (compareVersions(version, MIN_EMBIODY_VERSION) >= 0) return { ok: true, version };
  return {
    ok: false,
    tooOld: true,
    message:
      `This Embiody is ${version}; BrowserDo needs ${MIN_EMBIODY_VERSION} or newer. ` +
      `Update it from the browser's update page (${BROWSER_UPDATE_URL}), then restart the ` +
      `browser: BrowserDo checks again when it reconnects.`,
  };
}
