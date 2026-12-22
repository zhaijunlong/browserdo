import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { access, cp, mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { CdpClient } from "./cdp-client.js";
import {
  CDP_DEFAULT_HOST,
  EMBIODY_APP_PATHS_KEYS,
  EMBIODY_GITHUB_DOWNLOAD_BASE,
  EMBIODY_INSTALLER_NAME,
  EMBIODY_MAC_TEAM_ID,
  EMBIODY_PROFILE_BASELINE,
  EMBIODY_RELEASES_PAGE_URL,
  EMBIODY_RESET_PROFILE,
  EMBIODY_USER_DATA_DIR,
  SHARED_PROFILE,
  browserSystem,
  chosenBrowser,
  type ChosenBrowser,
} from "./config.js";
import { acquireInstallLock, launchLockPipe, readInstallLock } from "./install_lock.js";
import { noteInstalled } from "./install_notice.js";
import { onReinstall, readInstallation, reinstallApproved } from "./install_record.js";
import { MAC_EXE, installedMacExe, macAppDirs } from "./mac_app.js";
import {
  getInstallStatus,
  installProgress,
  onInstallRecheck,
  paceMeter,
  setInstallStatus,
  type InstallStatus,
} from "./install_status.js";
import { appendDebugLog } from "./logger.js";
import { readRegistryString } from "./registry.js";

const execFileAsync = promisify(execFile);

/**
 * Windows PowerShell 5.1 and the environment to run it in. Started from PowerShell 7, the
 * inherited PSModulePath points at 7's modules, which 5.1 then loads and fails in: the installer's
 * signature always read as invalid.
 */
export function windowsPowerShell(extra: NodeJS.ProcessEnv = {}): { exe: string; env: NodeJS.ProcessEnv } {
  const root = process.env.SystemRoot;
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (k.toLowerCase() === "psmodulepath") delete env[k];
  return { exe: root ? path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe", env };
}

/**
 * Default flags for launching Embiody: the smallest safe set for "visible, real browsing".
 * Keep headless/CI flags out (--disable-background-networking, the site-isolation entries of
 * --disable-features, --no-sandbox and so on): they break real page loads — typically the home
 * page opens while a heavier results page hangs on a white screen.
 * To check whether a particular flag is the culprit, override the whole list with the
 * EMBIODY_LAUNCH_FLAGS environment variable (space separated).
 */
const BASE_LAUNCH_FLAGS = [
  // Embiody-specific
  "--allow-pre-commit-input", // enable pre-commit input emulation
  // Suppress first-run and promotional prompts
  "--no-first-run", // skip the first-run wizard
  "--hide-crash-restore-bubble", // no "restore last session" prompt
  "--no-default-browser-check", // no "make default browser / choose Chrome" prompt
  "--disable-search-engine-choice-screen", // skip the EU search-engine choice screen
  "--disable-popup-blocking", // some sites need popups for sign-in or payment
  "--disable-prompt-on-repost", // no "resubmit form" confirmation
  // Credentials and reporting
  "--password-store=basic", // avoid keychain prompts (this and the next are Linux / macOS flags)
  "--use-mock-keychain",
  "--disable-breakpad", // no crash reporting
  "--metrics-recording-only",
  // Stability for visible browsing (verified not to break page loads)
  "--disable-renderer-backgrounding", // keep render priority when not in front, so pages keep loading
  "--disable-backgrounding-occluded-windows", // full speed when covered by other windows, keeping snapshots and loads stable
  "--disable-features=Translate", // no translate bar to cover or mis-click
  "--force-color-profile=srgb", // consistent screenshot colour, easier for the VLM
  // Not --disable-blink-features=AutomationControlled: it shows the "unsupported command-line
  // flag" bar, which pushes the viewport down so snapshot boxes no longer line up with click
  // coordinates. Not needed either: navigator.webdriver is false however the browser is
  // launched (a browser change of late September 2026).
];

/**
 * The launch command line: BASE_LAUNCH_FLAGS (or EMBIODY_LAUNCH_FLAGS in their place), then
 * EMBIODY_EXTRA_FLAGS, then the core arguments (user-data-dir, start maximized, remote
 * debugging port 0, about:blank last), which neither variable can drop.
 */
export function buildLaunchArgs(): string[] {
  const coreArgs = [
    `--user-data-dir=${EMBIODY_USER_DATA_DIR}`,
    "--start-maximized",
    "--remote-debugging-port=0",
    "about:blank",
  ];
  const override = process.env.EMBIODY_LAUNCH_FLAGS?.trim();
  const flags = override
    ? override.split(/\s+/).filter(Boolean)
    : BASE_LAUNCH_FLAGS;
  // extraFlags are appended after the defaults rather than replacing them, for things like --no-sandbox
  const extra = process.env.EMBIODY_EXTRA_FLAGS?.trim();
  const extraFlags = extra ? extra.split(/\s+/).filter(Boolean) : [];
  return [...flags, ...extraFlags, ...coreArgs];
}

/**
 * Starting the person's own browser: as a double-click would, plus the profile the agent works in
 * (Default, or the one the entry names, with its user data folder), so it opens that profile rather
 * than the last used one or the profile picker. Their browser opens CDP on its own (always-on CDP);
 * our flags would change how their browser behaves, and are ignored anyway when it is already running.
 */
export function sharedLaunchArgs(chosen: ChosenBrowser | null = chosenBrowser()): string[] {
  return chosen
    ? [`--user-data-dir=${chosen.userDataDir}`, `--profile-directory=${chosen.profile}`]
    : ["--profile-directory=Default"];
}

/**
 * The installed embiody.exe from its App Paths entry, or null when there is none or it points at
 * a file that is gone. Every install and update writes the entry and only uninstalling removes it
 * (setup's install.cc, shell_util.cc, uninstall.cc).
 * Not the updater's InstallerSuccessLaunchCmdLine: a one-shot hand-over the updater renames once
 * it has launched the browser. Stops holding if Beta/Dev channels ship: their exe is also
 * embiody.exe, so their entries would overwrite each other.
 */
export async function getInstalledExePath(): Promise<string | null> {
  for (const key of EMBIODY_APP_PATHS_KEYS) {
    const exePath = readRegistryString(key)?.replace(/"/g, "").trim();
    if (!exePath) continue;
    if (existsSync(exePath)) return exePath;
    // An update made while the browser was open moves new_embiody.exe over embiody.exe as it
    // exits, leaving no file for a few milliseconds; taking that for "not installed" would reinstall.
    await sleep(500);
    if (existsSync(exePath)) return exePath;
  }
  return null;
}

/** Parse the latest installer download URL from the `latest=<url>` line in the release page Overview. */
export async function resolveLatestInstallerUrl(): Promise<string> {
  const resp = await fetch(EMBIODY_RELEASES_PAGE_URL, { signal: AbortSignal.timeout(30_000) });
  if (!resp.ok) {
    throw new Error(`Could not read the releases page: HTTP ${resp.status}`);
  }
  const html = await resp.text();
  // The release page serialises the Overview body into JSON ("body":"latest=<url>..."), so match loosely for the installer URL.
  const match = html.match(/latest=(https?:\/\/[^\s"'<>=]+\.(?:exe|dmg))/);
  if (!match) {
    throw new Error("Could not find a latest= download URL on the releases page");
  }
  return match[1];
}

type OnProgress = (received: number, total: number | null) => void;

/** When a download is given up: so a stalled or crawling GitHub falls back to cnb instead of taking an hour. */
export interface DownloadLimits {
  /** No data for this long. */
  stallMs: number;
  /** For GitHub only: once this long in, give up if the whole file would take longer than slowTotalMs. */
  slowCheckMs: number;
  slowTotalMs: number;
}

export const DOWNLOAD_LIMITS: DownloadLimits = {
  stallMs: 30_000,
  slowCheckMs: 60_000,
  slowTotalMs: 10 * 60_000,
};

async function fetchBytes(
  url: string,
  limits: DownloadLimits,
  onProgress?: OnProgress,
  giveUpIfSlow = false,
): Promise<Buffer> {
  const controller = new AbortController();
  let why = "";
  let stall: ReturnType<typeof setTimeout> | undefined;
  const stop = (reason: string) => {
    why = reason;
    controller.abort();
  };
  const rearm = () => {
    clearTimeout(stall);
    stall = setTimeout(() => stop(`no data for ${limits.stallMs / 1000} s`), limits.stallMs);
  };
  rearm();
  const startedAt = Date.now();
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      throw new Error(`Downloading ${url} failed: HTTP ${resp.status}`);
    }
    if (!onProgress || !resp.body) {
      return Buffer.from(await resp.arrayBuffer());
    }
    const total = Number(resp.headers.get("content-length")) || null;
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const chunk of resp.body) {
      rearm();
      chunks.push(chunk);
      received += chunk.length;
      onProgress(received, total);
      const elapsed = Date.now() - startedAt;
      if (giveUpIfSlow && total && elapsed >= limits.slowCheckMs && (elapsed * total) / received > limits.slowTotalMs) {
        stop(`too slow (${Math.round(received / 1024 / (elapsed / 1000))} KB/s)`);
      }
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (why) throw new Error(`Downloading ${url} stopped: ${why}`);
    throw error;
  } finally {
    clearTimeout(stall);
  }
}

/** Report a download from source in the install status; returns the progress callback. */
function trackDownload(source: "GitHub" | "cnb"): OnProgress {
  const startedAt = Date.now();
  const pace = paceMeter(startedAt);
  const report: OnProgress = (received, total) =>
    setInstallStatus({ phase: "downloading", source, received, total, startedAt, pace: pace(received) });
  report(0, null);
  return report;
}

/**
 * Download EMBIODY_INSTALLER_NAME from a release folder and write it only once its SHA-256
 * matches the folder's SHA256SUMS.txt.
 */
async function downloadVerified(
  base: string,
  dest: string,
  limits: DownloadLimits,
  onProgress: OnProgress,
  giveUpIfSlow: boolean,
  verify: (file: string) => Promise<void>,
): Promise<void> {
  await appendDebugLog("embiody_browser", "downloading installer", { url: `${base}/${EMBIODY_INSTALLER_NAME}` });
  const sums = (await fetchBytes(`${base}/SHA256SUMS.txt`, limits)).toString("utf8");
  const line = sums
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+\*?/))
    .find((parts) => parts[1] === EMBIODY_INSTALLER_NAME);
  const expected = line?.[0]?.toLowerCase();
  if (!expected) {
    throw new Error(`SHA256SUMS.txt has no line for ${EMBIODY_INSTALLER_NAME}`);
  }
  const buffer = await fetchBytes(`${base}/${EMBIODY_INSTALLER_NAME}`, limits, onProgress, giveUpIfSlow);
  const actual = createHash("sha256").update(buffer).digest("hex");
  if (actual !== expected) {
    throw new Error(`Checksum mismatch: expected ${expected}, got ${actual}`);
  }
  await appendDebugLog("embiody_browser", "installer checksum verified", { sha256: actual });
  await writeFile(dest, buffer);
  try {
    await verify(dest);
  } catch (error) {
    await safeUnlink(dest);
    throw error;
  }
}

/** An error and what caused it: a failed download says only "fetch failed", its cause says why. */
export function withCauses(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error, n = 0; e !== undefined && e !== null && n < 4; e = (e as { cause?: unknown }).cause, n++) {
    const m = e instanceof Error ? e.message : String(e);
    if (m && !parts.includes(m)) parts.push(m);
    if (!(e instanceof Error)) break;
  }
  return parts.join(": ");
}

/** Who signs the Embiody installer; anything else is not run. */
export const EMBIODY_SIGNER = "SELECTIOUS PTY LTD";

/**
 * The checksum comes from the same folder as the installer, so it proves the download is whole,
 * not that we published it. The Authenticode signature does: it must be valid and its signer
 * must be EMBIODY_SIGNER.
 */
export async function verifyInstallerSignature(file: string): Promise<void> {
  if (!process.env.SystemRoot) throw new Error("The installer was not run: SystemRoot is not set, so its signature could not be checked");
  const ps = windowsPowerShell({ BROWSERDO_INSTALLER: file });
  let stdout: string;
  try {
    // The path goes in through the environment, so no quoting of it reaches PowerShell.
    ({ stdout } = await execFileAsync(
      ps.exe,
      [
        "-NoProfile", "-NonInteractive", "-Command",
        "$s = Get-AuthenticodeSignature -LiteralPath $env:BROWSERDO_INSTALLER; $s.Status; $s.SignerCertificate.Subject",
      ],
      { windowsHide: true, timeout: 60_000, env: ps.env },
    ));
  } catch (error) {
    throw new Error(`The installer was not run: its signature could not be checked (${error instanceof Error ? error.message : String(error)})`);
  }
  const problem = signatureProblem(stdout);
  if (problem) throw new Error(`The installer was not run: ${problem}`);
  await appendDebugLog("embiody_browser", "installer signature verified", { signer: EMBIODY_SIGNER });
}

/** What a Mac installer must meet: signed by a certificate Apple issued to EMBIODY_MAC_TEAM_ID. */
export const MAC_SIGNER_REQUIREMENT = `anchor apple generic and certificate leaf[subject.OU] = "${EMBIODY_MAC_TEAM_ID}"`;

/** As verifyInstallerSignature, for the Mac dmg: codesign checks it is whole and meets MAC_SIGNER_REQUIREMENT. */
export async function verifyDmgSignature(file: string): Promise<void> {
  try {
    await execFileAsync("codesign", ["--verify", "--strict", `-R=${MAC_SIGNER_REQUIREMENT}`, file], { timeout: 60_000 });
  } catch (error) {
    const said = String((error as { stderr?: string }).stderr ?? "").trim() || (error instanceof Error ? error.message : String(error));
    throw new Error(`The installer was not opened: it is not signed by Embiody's Apple team ${EMBIODY_MAC_TEAM_ID} (${said})`);
  }
  await appendDebugLog("embiody_browser", "installer signature verified", { team: EMBIODY_MAC_TEAM_ID });
}

/** Read Get-AuthenticodeSignature's status and subject lines; null when the signature is good. */
export function signatureProblem(stdout: string): string | null {
  const [status = "", subject = ""] = stdout.split(/\r?\n/).map((l) => l.trim());
  if (status !== "Valid") return `its digital signature is not valid (${status || "no status"})`;
  const cn = subject.split(/,\s*/).find((p) => p.startsWith("CN="))?.slice(3);
  if (cn !== EMBIODY_SIGNER) return `it is signed by ${cn ?? "an unnamed signer"}, not ${EMBIODY_SIGNER}`;
  return null;
}

/**
 * Download the newest installer to dest: GitHub first; on any failure there (network error,
 * HTTP error, checksum mismatch, bad signature, stalled or too slow) fall back to the same file in cnb's newest
 * release. Returns the source it came from.
 */
export async function downloadInstaller(
  dest: string,
  limits: DownloadLimits = DOWNLOAD_LIMITS,
  verify: (file: string) => Promise<void> = browserSystem() === "mac" ? verifyDmgSignature : verifyInstallerSignature,
): Promise<"github" | "cnb"> {
  let githubError: unknown;
  try {
    await downloadVerified(EMBIODY_GITHUB_DOWNLOAD_BASE, dest, limits, trackDownload("GitHub"), true, verify);
    return "github";
  } catch (err) {
    githubError = err;
    await appendDebugLog("embiody_browser", "GitHub download failed, trying cnb", {
      error: String(err),
    });
  }
  try {
    const onProgress = trackDownload("cnb");
    // latest= may name another channel's installer; only its release folder is taken from it.
    const url = await resolveLatestInstallerUrl();
    await downloadVerified(url.slice(0, url.lastIndexOf("/")), dest, limits, onProgress, false, verify);
    return "cnb";
  } catch (err) {
    throw new Error(
      `Downloading the installer failed. GitHub: ${String(githubError)}; cnb: ${String(err)}`,
    );
  }
}

/**
 * Install Embiody.app from the dmg as dragging it to Applications would: into /Applications, or
 * ~/Applications for an account that cannot write there. A copy not made by the Finder keeps the
 * download's quarantine mark, and macOS would then run the app from a temporary place where it does
 * not know where it is installed and sets up no updater (docs: packaging "G. Mac"): the mark is
 * left behind, as the Finder does; the signature was checked before.
 */
export async function installFromDmg(dmg: string, dirs: string[] = macAppDirs()): Promise<void> {
  const mount = await mkdtemp(path.join(os.tmpdir(), "embiody-dmg-"));
  await execFileAsync("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount], { timeout: 120_000 });
  try {
    let dir = dirs[0];
    try {
      await access(dir, constants.W_OK);
    } catch {
      dir = dirs[1];
      await mkdir(dir, { recursive: true });
    }
    const app = path.join(dir, "Embiody.app");
    // Copied under another name and renamed whole: a copy cut short must not pass for an installed browser.
    const partial = path.join(dir, `.Embiody.app.browserdo-${process.pid}`);
    // An Embiody.app without its program (installedMacExe passed it by) is moved aside, and back if this fails.
    const old = path.join(dir, `.Embiody.app.old-${process.pid}`);
    let movedOld = false;
    try {
      // --noqtn: without the quarantine mark (xattr -dr cannot take it off the read-only files);
      // every other attribute comes along, the channel the updater reads (com.apple.application-instance) included.
      await execFileAsync("ditto", ["--noqtn", path.join(mount, "Embiody.app"), partial], { timeout: INSTALL_TIMEOUT_MS });
      if (existsSync(app)) {
        await rename(app, old);
        movedOld = true;
      }
      await rename(partial, app);
    } catch (error) {
      await rm(partial, { recursive: true, force: true }).catch(() => {});
      if (movedOld) await rename(old, app).catch(() => {});
      throw error;
    }
    if (movedOld) await rm(old, { recursive: true, force: true }).catch(() => {});
    await appendDebugLog("embiody_browser", "copied Embiody.app", { app });
  } finally {
    await execFileAsync("hdiutil", ["detach", mount, "-force"], { timeout: 60_000 }).catch(() => {});
    await rm(mount, { recursive: true, force: true }).catch(() => {});
  }
}

/** The installed browser's program: App Paths on Windows, Applications on a Mac. */
export async function installedExe(): Promise<string | null> {
  return browserSystem() === "mac" ? installedMacExe() : getInstalledExePath();
}

/**
 * Run the installer silently and wait for it to exit; do not wait for its child processes. Without
 * --silent it shows a progress window and then opens the browser on the person's own profile (the
 * browser's installer documentation).
 *
 * Started outside the client's app container (startOutsideContainer); if that fails, it runs as
 * BrowserDo's own child.
 */
async function runInstaller(installerPath: string): Promise<void> {
  let pid: number;
  try {
    pid = await startOutsideContainer(`${quoteArg(installerPath)} --silent`);
  } catch (error) {
    await appendDebugLog("embiody_browser", "could not start the installer through WMI; running it directly", {
      error: error instanceof Error ? error.message : String(error),
    });
    await runInstallerDirectly(installerPath);
    return;
  }
  // WMI does not give the exit code; the caller checks the registry for the installed browser.
  const deadline = Date.now() + INSTALL_TIMEOUT_MS;
  while (processExists(pid)) {
    if (Date.now() > deadline) {
      throw new Error(`The installer did not finish within ${INSTALL_TIMEOUT_MS / 60_000} minutes`);
    }
    await sleep(2_000);
  }
}

/** A stuck installer is given up on after this long, so the install fails and the next call retries it. */
const INSTALL_TIMEOUT_MS = 20 * 60_000;

/**
 * Start a program through WMI's Win32_Process.Create, so that Windows' WMI service creates it
 * outside any app container; returns its process id. A client installed as an MSIX package (the
 * Microsoft Store build of Claude Desktop) runs BrowserDo in its package's registry view, where new
 * HKCU keys go to the package's private registry and the rest of Windows never sees them: the
 * installer then registered the browser's updater where Windows' COM service could not find it
 * (75003), and the browser would lose keys it creates, such as those for the default browser.
 * BrowserDo cannot detect this: its process gets the redirection without a package identity, so
 * every start goes this way.
 */
async function startOutsideContainer(commandLine: string): Promise<number> {
  const ps = windowsPowerShell({ BROWSERDO_COMMAND_LINE: commandLine });
  // The command line goes in through the environment, so it needs no quoting for PowerShell.
  const script =
    "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create " +
    "-Arguments @{ CommandLine = $env:BROWSERDO_COMMAND_LINE }; " +
    '"$($r.ReturnValue) $($r.ProcessId)"';
  const { stdout } = await execFileAsync(
    ps.exe,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { windowsHide: true, timeout: 60_000, env: ps.env },
  );
  const [returnValue, pid] = stdout.trim().split(" ").map(Number);
  if (returnValue !== 0 || !pid) {
    throw new Error(`Win32_Process.Create returned ${stdout.trim()}`);
  }
  return pid;
}

/** Quote one argument so that a Windows program's command-line parsing gives it back unchanged. */
export function quoteArg(arg: string): string {
  if (arg !== "" && !/[\s"]/.test(arg)) return arg;
  // Backslashes count only before a quote: double them there, then escape the quote.
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

async function runInstallerDirectly(installerPath: string): Promise<void> {
  try {
    await execFileAsync(installerPath, ["--silent"], { windowsHide: true, timeout: INSTALL_TIMEOUT_MS });
  } catch (error) {
    // execFile kills it at the timeout; say so rather than "Command failed".
    if ((error as { killed?: boolean }).killed) {
      throw new Error(`The installer did not finish within ${INSTALL_TIMEOUT_MS / 60_000} minutes`);
    }
    throw error;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The updater's record of the last install; per user, as BrowserDo installs per user. Cleared
 * before installing so that what is read after is this install's: an earlier attempt's record
 * would pass for it, with the very same values when the person retries without closing the program.
 */
const INSTALL_RESULT_KEY = "HKCU:\\Software\\Embiody\\Update";
const INSTALL_RESULT_VALUES = ["LastInstallerResult", "LastInstallerError", "LastInstallerExtraCode1", "LastInstallerResultUIString"];
/** The installer's error when another program holds a file it has to replace. */
export const FILE_IN_USE = 75900;

/** Run a PowerShell script and return what it prints, as UTF-8 so that any language comes through. */
async function powershell(script: string): Promise<string> {
  const ps = windowsPowerShell();
  const full = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`;
  const { stdout } = await execFileAsync(
    ps.exe,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(full, "utf16le").toString("base64")],
    { windowsHide: true, timeout: 60_000, env: ps.env },
  );
  return stdout;
}

/** Remove those four values only, keeping the key and its other values; false when that failed. */
async function clearInstallResult(): Promise<boolean> {
  try {
    await powershell(
      `Remove-ItemProperty -LiteralPath '${INSTALL_RESULT_KEY}' -Name ${INSTALL_RESULT_VALUES.join(",")} -ErrorAction SilentlyContinue; ` +
        `if (Get-ItemProperty -LiteralPath '${INSTALL_RESULT_KEY}' -Name ${INSTALL_RESULT_VALUES.join(",")} -ErrorAction SilentlyContinue) { exit 1 }`,
    );
    return true;
  } catch (error) {
    await appendDebugLog("embiody_browser", "could not clear the last install result", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** The installer's own words on a file in use, read from its record; null for any other outcome. */
async function readFileInUse(): Promise<string | null> {
  try {
    return fileInUse(
      await powershell(
        `Get-ItemProperty -LiteralPath '${INSTALL_RESULT_KEY}' -ErrorAction SilentlyContinue | ` +
          `Select-Object ${INSTALL_RESULT_VALUES.join(",")} | ConvertTo-Json -Compress`,
      ),
    );
  } catch {
    return null;
  }
}

/**
 * From the record as JSON: when LastInstallerError is FILE_IN_USE, the explanation the installer
 * wrote for the person (in the install's language), or one of our own when it wrote none; else null.
 */
export function fileInUse(json: string): string | null {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(json) ?? {};
  } catch {
    return null;
  }
  if (record.LastInstallerError !== FILE_IN_USE) return null;
  const said = typeof record.LastInstallerResultUIString === "string" ? record.LastInstallerResultUIString.trim() : "";
  if (said) return said;
  const pid = Number(record.LastInstallerExtraCode1);
  return `Another program${pid > 0 ? ` (process ${pid})` : ""} has a file open that the installer has to replace. Close it and try again.`;
}

/** Worded to sit in installProgress's "Installing the Embiody browser failed: <this>. It is tried again ...". */
function fileInUseError(said: string): Error {
  return new Error(`${said} Pass this on to the person: installing works once that program is closed`);
}

/** Poll the registry until the install is detected or we time out; returns the exe path or null. */
async function waitForInstall(timeoutMs: number, installedExe: () => Promise<string | null>): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const exePath = await installedExe();
    if (exePath) return exePath;
    if (Date.now() >= deadline) return null;
    await sleep(2_000);
  }
}

/**
 * Install Embiody unless another BrowserDo process is installing it, in which case wait for that
 * one; returns the exe path. If the other one ends without a browser, this one tries.
 */
async function installEmbiody(): Promise<string> {
  let waiting = false;
  for (;;) {
    const lock = await acquireInstallLock(() => JSON.stringify(getInstallStatus()));
    if (lock) {
      try {
        return (await installedExe()) ?? (await downloadAndInstall());
      } finally {
        lock.release();
      }
    }
    if (!waiting) {
      waiting = true;
      await appendDebugLog("embiody_browser", "another BrowserDo is installing Embiody; waiting");
    }
    setInstallStatus(holderProgress(await readInstallLock()));
    await sleep(2_000);
    const exePath = await installedExe();
    if (exePath) {
      await appendDebugLog("embiody_browser", "installed by another BrowserDo", { exePath });
      noteInstalled();
      return exePath;
    }
  }
}

/** The install status to show while another process installs: its own progress, when it sends one. */
function holderProgress(sent: string | null): InstallStatus {
  try {
    const status = JSON.parse(sent ?? "") as InstallStatus;
    if (status.phase === "downloading" || status.phase === "installing") return status;
  } catch {
    // An older BrowserDo sends nothing.
  }
  return { phase: "elsewhere" };
}

/** What an install does that touches the network, the installer or the registry; tests swap them. */
export interface InstallSteps {
  download: (dest: string) => Promise<string>;
  run: (installerPath: string) => Promise<void>;
  clearResult: () => Promise<boolean>;
  readFileInUse: () => Promise<string | null>;
  installedExe: () => Promise<string | null>;
  /** How long the browser may take to be registered once the installer has exited. */
  registerMs: number;
}

const INSTALL_STEPS: InstallSteps = browserSystem() === "mac"
  ? {
      download: (dest) => downloadInstaller(dest),
      run: (dmg) => installFromDmg(dmg),
      // No installer record on a Mac: what the copy did not do, it threw.
      clearResult: async () => false,
      readFileInUse: async () => null,
      installedExe: async () => installedMacExe(),
      registerMs: 0,
    }
  : {
      download: (dest) => downloadInstaller(dest),
      run: runInstaller,
      clearResult: clearInstallResult,
      readFileInUse,
      installedExe: getInstalledExePath,
      registerMs: 120_000,
    };

/** Download and silently install Embiody, returning the exe path; the install status follows each step. */
export async function downloadAndInstall(steps: InstallSteps = INSTALL_STEPS): Promise<string> {
  const installerPath = path.join(
    os.tmpdir(),
    `embiody_installer_${Date.now()}${path.extname(EMBIODY_INSTALLER_NAME)}`,
  );
  let exePath: string | null;
  try {
    const source = await steps.download(installerPath);
    await appendDebugLog("embiody_browser", "installer downloaded", { source });

    setInstallStatus({ phase: "installing" });
    await appendDebugLog("embiody_browser", "running silent install", { installerPath });
    const cleared = await steps.clearResult();
    try {
      await steps.run(installerPath);
    } finally {
      // The temp file can go once the installer has run.
      void safeUnlink(installerPath);
    }

    // A file in use stops the installer at once, its record written as it exits: no waiting for
    // a browser that will not come. A record not cleared may be an earlier one, so it is not read.
    const inUse = cleared ? await steps.readFileInUse() : null;
    if (inUse) throw fileInUseError(inUse);
    exePath = await waitForInstall(steps.registerMs, steps.installedExe);
    if (!exePath) {
      const late = cleared ? await steps.readFileInUse() : null;
      throw late ? fileInUseError(late) : new Error(
        browserSystem() === "mac" ? "Embiody.app is not in Applications after installing" : "Embiody is still not in the registry after installing",
      );
    }
  } catch (error) {
    const message = withCauses(error);
    setInstallStatus({ phase: "failed", error: message });
    await appendDebugLog("embiody_browser", "install failed", { error: message });
    throw error;
  }
  await appendDebugLog("embiody_browser", "install finished", { exePath });
  noteInstalled();
  return exePath;
}

/**
 * The browser's debugging port from the files it writes in the user data folder, or null.
 * EmbiodyAgentPort first: its third line is the browser's pid, which tells a live file from one
 * a crash left behind. DevToolsActivePort (port only) covers the moments before the browser
 * writes EmbiodyAgentPort (up to 10 s after start) and builds that do not write it.
 */
export const CONNECTIONS_OFF_MESSAGE =
  "The person turned off AI agent connections on the browser's chrome://dashboard page. Ask them to " +
  'turn "Let AI agents connect to the browser" back on there, then try again.';

/**
 * Whether the person turned agent connections off in chrome://dashboard: the browser then writes
 * "disabled" as EmbiodyAgentPort's first line and opens no port, even when started again.
 */
export function connectionsTurnedOff(dir: string = EMBIODY_USER_DATA_DIR): boolean {
  try {
    return readFileSync(path.join(dir, "EmbiodyAgentPort"), "utf8").split(/\r?\n/)[0]?.trim() === "disabled";
  } catch {
    return false;
  }
}

export function readExistingPort(dir: string = EMBIODY_USER_DATA_DIR): number | null {
  const agent = readPortFile(path.join(dir, "EmbiodyAgentPort"));
  if (agent) {
    return agent.pid && !isProcessAlive(agent.pid) ? null : agent.port;
  }
  return readPortFile(path.join(dir, "DevToolsActivePort"))?.port ?? null;
}

function readPortFile(file: string): { port: number; pid: number | null } | null {
  try {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    const port = Number(lines[0]?.trim());
    if (!Number.isInteger(port) || port <= 0) return null;
    const pid = Number(lines[2]?.trim());
    return { port, pid: Number.isInteger(pid) && pid > 0 ? pid : null };
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Probe whether a CDP service answers on the port, to tell whether the process is really running. */
async function isPortAlive(port: number): Promise<boolean> {
  try {
    const resp = await fetch(
      `http://${CDP_DEFAULT_HOST}:${port}/json/version`,
      { signal: AbortSignal.timeout(1_500) },
    );
    return resp.ok;
  } catch {
    return false;
  }
}

/**
 * Start the browser without waiting for it, so that it is not the client's: on Windows outside the
 * client's app container (startOutsideContainer), on a Mac through LaunchServices. BrowserDo finds
 * it through its port file, not as its child.
 */
async function launchExe(exePath: string): Promise<void> {
  const args = SHARED_PROFILE ? sharedLaunchArgs() : buildLaunchArgs();
  // On a Mac through LaunchServices, as the Dock starts it: a child of BrowserDo would be the
  // agent's app's (Terminal, Claude) for macOS privacy, which then asks about and grants Full Disk
  // Access, camera, files and folders by that app, not Embiody. `open` returns once the
  // app is launched; BrowserDo finds it through its port file anyway. -n: another instance, which
  // hands over to one already open on this profile, as a direct start does.
  const app = process.platform === "darwin" ? /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(exePath)?.[1] : undefined;
  if (app) {
    await execFileAsync("/usr/bin/open", ["-n", "-a", app, "--args", ...args], { timeout: 30_000 });
    return;
  }
  // Not in an app (a bare build output) or not a Mac: a detached child.
  if (process.platform !== "win32") {
    const child = spawn(exePath, args, { stdio: "ignore", detached: true });
    // A program that cannot start emits "error", which would otherwise end BrowserDo.
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    return;
  }
  try {
    await startOutsideContainer([exePath, ...args].map(quoteArg).join(" "));
    return;
  } catch (error) {
    await appendDebugLog("embiody_browser", "could not start Embiody through WMI; starting it directly", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // Through `cmd /c start` so the browser leaves the console process group: Ctrl+C on the
  // terminal then stops Node without taking the browser with it. (A plain spawn, even with
  // detached:true, still receives Ctrl+C in a Windows console.)
  // This browser may still be inside the client's container, so it must not start the updater
  // (EmbiodyUpdater --wake-all, 19 s after start): an updater there deletes its COM registration
  // in the real registry and recreates it in the private one, breaking updates for good. The
  // updater's own scheduled task still runs it.
  const child = spawn("cmd", ["/c", "start", '""', exePath, ...args, "--disable-updater-scheduler"], {
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

/** Poll until a port file appears and the port answers; returns the port. */
async function waitForPort(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (connectionsTurnedOff()) throw new Error(CONNECTIONS_OFF_MESSAGE);
    const port = readExistingPort();
    if (port && (await isPortAlive(port))) {
      return port;
    }
    await sleep(500);
  }
  throw new Error(
    `Timed out waiting for the Embiody debugging port (${timeoutMs}ms)` +
      // The person's browser opens it by itself unless a policy turns it off.
      (SHARED_PROFILE ? "; if Embiody is open, the RemoteDebuggingAllowed policy may have turned it off" : ""),
  );
}

/**
 * Reset the profile to a fixed starting state (only when `browser.resetProfile` is on).
 *
 * **This must happen before we reuse a running browser**, or the one we reuse still carries
 * the previous run's leftovers.
 *
 * When a browser already holds this profile we **fail rather than kill it**: the directory is
 * in use and cannot be cleaned, and that window may be one a person is looking at. The error
 * spells out the two ways forward.
 */
export async function resetUserDataDir(): Promise<void> {
  if (!EMBIODY_RESET_PROFILE) return;
  if (SHARED_PROFILE) {
    throw new Error(
      `browser.resetProfile would delete the person's own Embiody profile (${EMBIODY_USER_DATA_DIR}). ` +
        `It works only on a separate profile: set browser.userDataDir to a folder of its own.`,
    );
  }

  const port = readExistingPort();
  if (port && (await isPortAlive(port))) {
    throw new Error(
      `browser.resetProfile is on, but a browser is already using this profile ` +
        `(${EMBIODY_USER_DATA_DIR}, port ${port}). The directory cannot be cleared while it is ` +
        `in use. Close that window first, or point browser.userDataDir somewhere else.`,
    );
  }

  // Only a browser's own folder is emptied: a userDataDir pointing at any other folder would lose it.
  if (existsSync(EMBIODY_USER_DATA_DIR) && readdirSync(EMBIODY_USER_DATA_DIR).length && !existsSync(path.join(EMBIODY_USER_DATA_DIR, "Local State"))) {
    throw new Error(
      `browser.resetProfile is on, but ${EMBIODY_USER_DATA_DIR} is not a browser profile (it has no "Local State"), ` +
        `so it was not emptied. Point browser.userDataDir at a folder of its own.`,
    );
  }
  await rm(EMBIODY_USER_DATA_DIR, { recursive: true, force: true });
  if (EMBIODY_PROFILE_BASELINE) {
    if (!existsSync(EMBIODY_PROFILE_BASELINE)) {
      throw new Error(
        `browser.profileBaseline points at a directory that does not exist: ` +
          `${EMBIODY_PROFILE_BASELINE}. Save one first with scripts/save-profile-baseline.mjs.`,
      );
    }
    await cp(EMBIODY_PROFILE_BASELINE, EMBIODY_USER_DATA_DIR, { recursive: true });
  }
  await appendDebugLog("embiody_browser", "profile reset", {
    userDataDir: EMBIODY_USER_DATA_DIR,
    baseline: EMBIODY_PROFILE_BASELINE ?? "(none; starting from a fresh profile)",
  });
}

/** Whether BrowserDo would install the browser now: none configured or installed, and none the person removed. */
export async function willInstall(): Promise<boolean> {
  return !process.env.EMBIODY_EXE_PATH?.trim() && !(await installedExe()) && (await readInstallation()).state === "never";
}

let installing: Promise<string> | null = null;

/**
 * Make sure there is a browser to start, installing Embiody if need be, and return its exe path.
 * Never starts the browser. Concurrent callers (startup, a launch, an install retry) share one
 * attempt, so nothing installs twice.
 */
export function ensureEmbiodyInstalled(): Promise<string> {
  installing ??= findOrInstallExe().finally(() => {
    installing = null;
  });
  return installing;
}

let checkedOnce = false;

async function findOrInstallExe(): Promise<string> {
  // Only the startup check: a later one (each launch) must not hold tools back or change browser_status.
  if (!checkedOnce) {
    checkedOnce = true;
    setInstallStatus({ phase: "checking" });
  }
  try {
    return await findOrInstall();
  } finally {
    // A check that threw (a bad exePath, the registry unreadable) lets tools through to report it.
    if (getInstallStatus().phase === "checking") setInstallStatus({ phase: "idle" });
  }
}

async function findOrInstall(): Promise<string> {
  let exePath: string;
  const customExePath = process.env.EMBIODY_EXE_PATH?.trim();
  if (customExePath) {
    if (!existsSync(customExePath)) {
      throw new Error(`The configured browser.exePath does not exist: ${customExePath}`);
    }
    if (/\.app\/?$/i.test(customExePath)) {
      throw new Error(
        `The configured browser.exePath is an app bundle; name the program inside it: ${customExePath.replace(/\/?$/, "")}/Contents/MacOS/Embiody`,
      );
    }
    exePath = customExePath;
    await appendDebugLog("embiody_browser", "using custom exe path", { exePath });
  } else if (chosenBrowser()) {
    // The one the person clicked Connect in; chosenBrowser checked it is there.
    exePath = chosenBrowser()!.exe;
  } else if (!browserSystem()) {
    // No build of the browser runs here: downloading an installer would be wasted.
    setInstallStatus({ phase: "unsupported" });
    throw new Error(installProgress()!);
  } else {
    exePath = (await installedExe()) ?? (await recordedExe()) ?? (await installEmbiody());
  }
  // There is a browser now, whether just installed, installed by hand after a failed try, or configured.
  setInstallStatus({ phase: "idle" });
  return exePath;
}

/** The program of the browser the record names: the record's embiody.exe, or the program in its .app, if it is there. */
export async function recordedExe(): Promise<string | null> {
  const app = await recordedApp();
  if (!app || browserSystem() !== "mac") return app;
  const exe = path.join(app, MAC_EXE);
  return existsSync(exe) ? exe : null;
}

/** Where the browser's own record says it is, or null with no record; throws when the person removed it. */
async function recordedApp(): Promise<string | null> {
  const record = await readInstallation();
  if (record.state === "present") return record.app;
  if (record.state === "removed" && !reinstallApproved()) {
    setInstallStatus(record.declined ? { phase: "declined" } : { phase: "removed", app: record.app });
    throw new Error(installProgress()!);
  }
  return null;
}

// After a failed install, or while the browser is removed, a browser installed by hand ends it.
onInstallRecheck(async () => {
  if ((await installedExe().catch(() => null)) || (await readInstallation()).state === "present") {
    setInstallStatus({ phase: "idle" });
  }
});

onReinstall(() => void ensureEmbiodyInstalled().catch(() => {}));

/**
 * What the MCP server does at startup: install Embiody if it is missing, and return the port of
 * a browser already running, or null. It does not start one: the first tool that needs the
 * browser does (ensureEmbiodyBrowser through the CDP client), so a client that only connects or
 * checks the server does not open the person's browser.
 */
export async function prepareEmbiodyBrowser(): Promise<number | null> {
  await ensureEmbiodyInstalled();
  const port = readExistingPort();
  return port && (await isPortAlive(port)) ? port : null;
}

let ensuring: Promise<number> | null = null;

/**
 * Make sure the Embiody browser is installed and running under EMBIODY_USER_DATA_DIR, and
 * return its CDP port. Reuses a running one; downloads and silently installs when absent;
 * starts the exe when installed but not running. Concurrent callers share one attempt, so
 * nothing launches twice.
 */
export function ensureEmbiodyBrowser(): Promise<number> {
  ensuring ??= startEmbiodyBrowser().finally(() => {
    ensuring = null;
  });
  return ensuring;
}

async function startEmbiodyBrowser(): Promise<number> {
  await resetUserDataDir();
  const exePath = await ensureEmbiodyInstalled();
  // Starting the exe again would only open a window in the person's browser.
  if (connectionsTurnedOff()) throw new Error(CONNECTIONS_OFF_MESSAGE);

  const existingPort = readExistingPort();
  if (existingPort && (await isPortAlive(existingPort))) {
    await appendDebugLog("embiody_browser", "reusing a running Embiody", {
      port: existingPort,
      userDataDir: EMBIODY_USER_DATA_DIR,
      version: await readBrowserVersion(existingPort),
    });
    return existingPort;
  }

  // Another BrowserDo starting this browser: wait for it rather than start it twice.
  const lock = await acquireInstallLock(() => "", launchLockPipe(EMBIODY_USER_DATA_DIR));
  if (!lock) return waitForPort(30_000);
  try {
    // Its port file is there and its process alive, but it does not answer yet: still starting, or
    // busy. Started again, it would only open another window in it.
    if (readExistingPort()) {
      const port = await waitForPort(15_000).catch(() => null);
      if (port) return port;
    }
    await appendDebugLog("embiody_browser", "launching Embiody exe", {
      exePath,
      userDataDir: EMBIODY_USER_DATA_DIR,
    });
    await launchExe(exePath);
    const port = await waitForPort(30_000);
    await appendDebugLog("embiody_browser", "Embiody ready", {
      port,
      exePath,
      version: await readBrowserVersion(port),
    });
    return port;
  } finally {
    lock.release();
  }
}

/**
 * Read the browser's self-reported version string from /json/version, of the form
 * "Chrome/141.0.7390.123 Embiody/0.8.0.20". Used only for logs and error messages — "which
 * build am I actually connected to" must always be answerable.
 */
export async function readBrowserVersion(port: number): Promise<string> {
  try {
    const resp = await fetch(`http://${CDP_DEFAULT_HOST}:${port}/json/version`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!resp.ok) return `unknown (HTTP ${resp.status})`;
    return String(((await resp.json()) as { Browser?: string }).Browser ?? "unknown");
  } catch {
    return "unknown";
  }
}

/**
 * Confirm before starting that the browser build can carry this protocol.
 *
 * The probe is browserGetWindowInfo: it takes no arguments, is read-only and has no side
 * effects, and it is precisely the command the September 2026 protocol revision renamed from the plural
 * browserGetWindowInfos — an older build is guaranteed to answer "wasn't found".
 * /json/protocol does not publish the Embiody domain (measured: not among its 53 domains),
 * so the command list is unavailable and one representative command has to stand in.
 *
 * What this does not do: gate on the version number. There is no published mapping from
 * version to protocol round, so gating would only trade a clear "this command is missing"
 * for a magic number somebody has to maintain.
 */
export async function assertProtocolSupported(
  cdp: CdpClient,
  port?: number,
): Promise<void> {
  try {
    await cdp.sendCommand("Embiody.browserGetWindowInfo", {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/wasn't found|not found/i.test(message)) {
      // The command exists and this one call failed (a connection blip, say). Not a version
      // problem, so let the normal error path handle it.
      throw error;
    }
    const version = port ? await readBrowserVersion(port) : "unknown";
    throw new Error(
      [
        "This browser build is older than the protocol this project targets",
        "(the September 2026 revision of embiody_protocol.pdl).",
        `Current browser: ${version}`,
        "Embiody.browserGetWindowInfo is missing. That command was renamed from",
        "browserGetWindowInfos in that revision, and the same batch added or renamed browserNewWindow /",
        "browserNewTab / browserGoBack / browserGoForward / browserReload / browserStopLoading /",
        "browserSetAudioMuted / browserClosePopupBubble / browserStartHumanControl /",
        "browserStopHumanControl. An older build has none of them.",
        "",
        "Two ways out:",
        "  1. Install a newer release; or",
        "  2. Point browser.exePath in browserdo.config.yaml at your own build, for example",
        "     browser:",
        "       exePath: C:/path/to/embiody.exe",
        `     (a custom exe automatically uses its own profile: ${EMBIODY_USER_DATA_DIR})`,
      ].join("\n"),
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // A failed delete does not affect the main flow.
  }
}
