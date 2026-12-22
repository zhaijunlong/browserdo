import { EMBIODY_GITHUB_DOWNLOAD_BASE, EMBIODY_INSTALLER_NAME } from "./config.js";

/**
 * How far an install BrowserDo started has got; idle when nothing is being installed. checking: at
 * startup, before it is known whether the browser is installed.
 */
export type InstallStatus =
  | { phase: "idle" }
  | { phase: "checking" }
  | {
      phase: "downloading";
      source: "GitHub" | "cnb";
      received: number;
      total: number | null;
      /** Not read here any more; a BrowserDo before 1.0.0 waiting on this install estimates from it. */
      startedAt: number;
      /** Bytes a second lately (paceMeter); absent until it can be told. */
      pace?: number;
    }
  | { phase: "installing" }
  | { phase: "elsewhere" }
  | { phase: "unsupported" }
  /** The person removed the browser: BrowserDo asks before installing it again (install_record). */
  | { phase: "removed"; app: string }
  | { phase: "declined" }
  | { phase: "failed"; error: string };

let status: InstallStatus = { phase: "idle" };
let recheck: () => Promise<void> = async () => {};

let checked: Array<() => void> = [];

export function setInstallStatus(next: InstallStatus): void {
  status = next;
  if (next.phase !== "checking") {
    for (const resolve of checked) resolve();
    checked = [];
  }
}

/** Resolves once the startup check has found out whether the browser is installed (a few tens of ms). */
export function installChecked(): Promise<void> {
  return status.phase === "checking" ? new Promise((resolve) => checked.push(resolve)) : Promise.resolve();
}

export function getInstallStatus(): InstallStatus {
  return status;
}

/** False on a system the browser does not run on: no tool will ever work there. */
export function canInstall(): boolean {
  return status.phase !== "unsupported";
}

/** How to look again for an installed browser after a failure; embiody-browser sets it, tests stub it. */
export function onInstallRecheck(fn: () => Promise<void>): void {
  recheck = fn;
}

/**
 * After a failed install, or while the browser is removed, look for a browser installed by hand
 * before answering, so the call made right after installing it can already use it. Nothing is
 * downloaded.
 */
export async function recheckFailedInstall(): Promise<void> {
  if (status.phase === "failed" || status.phase === "removed" || status.phase === "declined") await recheck();
}

const MB = 1024 * 1024;

/** The first seconds of a download (connecting, redirects) are slow and say little about the rest. */
const PACE_SKIP_MS = 3_000;
const PACE_WINDOW_MS = 5_000;
const PACE_MIN_SPAN_MS = 2_000;
/** The silent install after the download: 15 s on a fresh Windows VM. */
const INSTALL_SECONDS = 15;
/** The longest an agent is told to wait before checking: one told "about 3 min" slept it out, ready after one. */
const MAX_CHECK_SECONDS = 30;

/**
 * Takes the bytes received so far, at each chunk, and gives bytes a second over the last 5 s:
 * undefined for the first 3 s and until 2 s have been measured after them.
 */
export function paceMeter(startedAt: number): (received: number, now?: number) => number | undefined {
  const samples: { at: number; received: number }[] = [];
  return (received, now = Date.now()) => {
    if (now - startedAt < PACE_SKIP_MS) return undefined;
    samples.push({ at: now, received });
    // Keeps the last sample from before the window, so the window is covered in full.
    while (samples.length > 1 && samples[1].at <= now - PACE_WINDOW_MS) samples.shift();
    const first = samples[0];
    const span = now - first.at;
    return span < PACE_MIN_SPAN_MS ? undefined : ((received - first.received) * 1000) / span;
  };
}

/** When to look again: soon, since an estimate may run long and the agent may wait it out. */
function checkAgain(seconds: number): string {
  return ` Check with browser_status in about ${seconds} s; it is often ready sooner, so do not wait out the whole time.`;
}

/**
 * The install's state in a sentence, or null when nothing is being installed. A failed install is
 * not retried: downloading again on every call would repeat the same failure (see
 * recheckFailedInstall).
 */
export function installProgress(): string | null {
  switch (status.phase) {
    case "idle":
      return null;
    case "checking":
      return "BrowserDo is checking whether the Embiody browser is installed, and getting ready to install it if not; this takes a moment.";
    case "downloading": {
      const { source, received, total, pace } = status;
      const got = Math.round(received / MB);
      let detail = total ? `${got} of ${Math.round(total / MB)} MB` : `${got} MB so far`;
      let check = 15;
      if (total && pace) {
        // Rounded down: a short estimate costs one more check, a long one a wait for nothing.
        const left = (total - received) / pace + INSTALL_SECONDS;
        detail += left < 60 ? ", under a minute left" : `, about ${Math.floor(left / 60)} min left`;
        check = Math.min(MAX_CHECK_SECONDS, Math.floor(left));
      } else {
        detail += ", usually a minute or two in all";
      }
      return `The Embiody browser is being downloaded from ${source} (${detail}, the install after it included).${checkAgain(check)}`;
    }
    case "installing":
      return `The Embiody browser is downloaded and being installed; this usually takes under a minute.${checkAgain(15)}`;
    case "elsewhere":
      return `Another BrowserDo on this computer is downloading and installing the Embiody browser; this usually takes a minute or two.${checkAgain(MAX_CHECK_SECONDS)}`;
    case "unsupported":
      return process.platform === "darwin"
        ? "BrowserDo needs a Mac with Apple silicon (M1 or later), and this Mac has an Intel processor; no browser tool can work here."
        : `BrowserDo needs Windows 10 or 11, or a Mac with Apple silicon, and this computer runs ${process.platform}; no browser tool can work here.`;
    case "removed":
      return (
        `The Embiody browser was uninstalled from this computer (it was at ${status.app}), so BrowserDo did not ` +
        "install it again. Ask the person whether to install it again, then call browser_status with install: true " +
        "if they want it, or install: false if not, which also takes BrowserDo out of the agents the browser set it " +
        "up in and stops this question."
      );
    case "declined":
      return (
        "The person uninstalled the Embiody browser and chose not to install it again, so no browser tool works. " +
        "If they now ask for it, call browser_status with install: true."
      );
    case "failed":
      return (
        `Installing the Embiody browser failed: ${status.error}. browser_status with install: true tries again; ` +
        `to install it by hand: ${EMBIODY_GITHUB_DOWNLOAD_BASE}/${EMBIODY_INSTALLER_NAME}`
      );
  }
}
