import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { appDataDir, browserDoDataDir } from "./app_data_dir.js";
import { readRegistryString } from "./registry.js";

/**
 * Configurable constants and hard-coded paths, in one place. Most can be overridden by an
 * environment variable.
 */

export { appDataDir };

/** BrowserDo's own files on this computer: the debug log, the record of installed skills. */
export const BROWSERDO_DATA_DIR = browserDoDataDir();

/**
 * Written by the browser at every start and left by its uninstaller: where the browser is
 * (embiody.exe, or the .app on a Mac). See install_record. EMBIODY_INSTALLATION_FILE moves it for tests only.
 */
export const EMBIODY_INSTALLATION_FILE =
  process.env.EMBIODY_INSTALLATION_FILE ?? path.join(appDataDir("local"), "Embiody", "installation.json");

/** Debug log file: URLs and steps, never page content or the task text. EMBIODY_DEBUG_LOG moves it for tests only. */
export const DEBUG_LOG_PATH =
  process.env.EMBIODY_DEBUG_LOG ?? path.join(BROWSERDO_DATA_DIR, "logs", "debug.log");

/**
 * Save every snapshot (raw image, annotated image, annotatedContent) to SNAPSHOT_DIR. Off by
 * default: the files copy whatever was browsed, signed-in pages included, and nothing deletes them.
 */
export const SAVE_SNAPSHOTS = process.env.EMBIODY_SAVE_SNAPSHOTS === "1";

/** Where saved snapshots land. */
export const SNAPSHOT_DIR =
  process.env.EMBIODY_SNAPSHOT_DIR ??
  path.join(process.cwd(), "run", "browser_data");

/** Where Windows records an installed embiody.exe (App Paths): a per-user install first, then per-machine. */
export const EMBIODY_APP_PATHS_KEYS = [
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\embiody.exe",
  "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\embiody.exe",
];

/**
 * The main download source: the newest GitHub release. The installer name carries no version, so
 * `latest/download/<name>` always gets the newest one; SHA256SUMS.txt beside it holds its checksum.
 */
export const EMBIODY_GITHUB_DOWNLOAD_BASE =
  "https://github.com/zhaijunlong/embiody-dist/releases/latest/download";
/**
 * The statistics channel of the installer BrowserDo downloads: NPMX for the npm package; an mcpb
 * fixes its own at build time (scripts/build-mcpb.mjs --channel, e.g. CLDD for Claude Desktop);
 * the Claude plugin sets BROWSERDO_CHANNEL in claude/plugin/.mcp.json.
 */
export const EMBIODY_CHANNEL = process.env.BROWSERDO_CHANNEL || "NPMX";
/** The installer for this system: a Windows setup program, or on a Mac a dmg holding Embiody.app. */
export const EMBIODY_INSTALLER_NAME = process.platform === "darwin"
  ? `Embiody-mac-arm64-${EMBIODY_CHANNEL}.dmg`
  : `EmbiodySetup-Offline-${EMBIODY_CHANNEL}.exe`;

let system: "windows" | "mac" | null | undefined;

/**
 * Which build of the browser runs on this computer: Windows, a Mac with Apple silicon (there is no
 * Intel build), or none. Asks sysctl, not process.arch, which says x64 for a Node under Rosetta.
 */
export function browserSystem(): "windows" | "mac" | null {
  if (system !== undefined) return system;
  if (process.platform === "win32") return (system = "windows");
  if (process.platform !== "darwin") return (system = null);
  try {
    // By full path: without /usr/sbin on PATH, an Apple silicon Mac would pass for an Intel one.
    system = execFileSync("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" }).trim() === "1" ? "mac" : null;
  } catch {
    system = null; // An Intel Mac has no such key.
  }
  return system;
}

/** The Apple team that signs the Mac dmg (Developer ID Application: SELECTIOUS PTY LTD). */
export const EMBIODY_MAC_TEAM_ID = "56HJV346NY";

/**
 * The fallback source. Release page; the `latest=<url>` line in its Overview points at the newest
 * installer, whose release folder holds every system's installer.
 */
export const EMBIODY_RELEASES_PAGE_URL =
  "https://cnb.cool/selectious/embiody/release/embiody_releases/-/releases/tag/ReleaseList";

/**
 * A custom exe (browser.exePath) gets its own profile, derived from the exe path.
 *
 * It must not share the installed build's: DevToolsActivePort lives in user-data-dir and
 * ensureEmbiodyBrowser reuses any live port it finds there, so a shared profile silently
 * connects to the installed build while the custom exe never starts — and everything you then
 * debug is the old build's behaviour.
 */
function devUserDataDir(exePath: string): string {
  const tag = createHash("sha1")
    .update(path.resolve(exePath).toLowerCase())
    .digest("hex")
    .slice(0, 8);
  return path.join(appDataDir("roaming"), "embiody", `AgentUser-dev-${tag}`);
}

/**
 * By default BrowserDo shares the person's own Embiody: its Default profile, in the browser they
 * use. browser.userDataDir or a custom exe instead gives it a browser of its own on a separate
 * profile, which BrowserDo starts with its own flags.
 */
export const SHARED_PROFILE =
  !process.env.EMBIODY_USER_DATA_DIR?.trim() && !process.env.EMBIODY_EXE_PATH?.trim();

/** The UserDataDir policy, machine before user as the browser reads it (install_static/user_data_dir.cc). */
function userDataDirPolicy(): string | null {
  for (const root of ["HKLM", "HKCU"]) {
    const value = readRegistryString(`${root}\\SOFTWARE\\Policies\\Embiody\\Embiody`, "UserDataDir")?.trim();
    if (value) return value;
  }
  return null;
}

/** Expand the policy's ${...} variables that name a per-user folder; others are left as written. */
export function expandPolicyPath(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const vars: Record<string, string | undefined> = {
    local_app_data: env.LOCALAPPDATA,
    roaming_app_data: env.APPDATA,
    profile: env.USERPROFILE,
    user_name: env.USERNAME,
    machine_name: env.COMPUTERNAME,
  };
  return value.replace(/\$\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}

/**
 * The person's own user data folder: the policy's if one is set, else the browser's default,
 * the same for per-user and per-machine installs: install_static/user_data_dir.cc on Windows,
 * chrome_paths_mac.mm on a Mac (no "User Data" level there).
 */
export function sharedUserDataDir(policy: string | null = userDataDirPolicy()): string {
  if (policy) return expandPolicyPath(policy);
  const dir = path.join(appDataDir("local"), "Embiody", "Embiody");
  return process.platform === "darwin" ? dir : path.join(dir, "User Data");
}

export interface ChosenBrowser {
  exe: string;
  userDataDir: string;
  /** The profile's folder name in userDataDir: Default, Profile 1. */
  profile: string;
}

/**
 * The browser the person clicked Connect in, which the entry names: still their own browser, shared
 * with them. Null when it names none, or its exe is gone: the installed browser on the default folder
 * and its Default profile. A profile whose folder is gone (the person deleted it) is Default: the
 * browser would make an empty one by that name.
 */
export function chosenBrowser(env: NodeJS.ProcessEnv = process.env): ChosenBrowser | null {
  const exe = env.EMBIODY_BROWSER_EXE?.trim();
  const userDataDir = env.EMBIODY_BROWSER_USER_DATA_DIR?.trim();
  const named = env.EMBIODY_BROWSER_PROFILE?.trim();
  if (!exe || !userDataDir || !named || !existsSync(exe)) return null;
  const profile = existsSync(path.join(userDataDir, named)) ? named : "Default";
  return { exe, userDataDir, profile };
}

/** The profile an agent works in: the windows it takes and opens are this profile's. */
export function browserProfile(env: NodeJS.ProcessEnv = process.env): string {
  return chosenBrowser(env)?.profile ?? "Default";
}

/** Precedence: the browser.userDataDir setting > derived from exePath > the one the entry names > the person's own. */
export const EMBIODY_USER_DATA_DIR =
  process.env.EMBIODY_USER_DATA_DIR?.trim() ||
  (SHARED_PROFILE
    ? (chosenBrowser()?.userDataDir ?? sharedUserDataDir())
    : devUserDataDir(process.env.EMBIODY_EXE_PATH!.trim()));

/**
 * Reset the profile to a fixed starting state before every launch. Off by default.
 *
 * Pages remember the last run in the profile (cookies, localStorage), so one run's leftovers
 * carry into the next: three consecutive runs once each started from a different date left
 * behind by the run before, so they could not be compared.
 *
 * This only clears; with EMBIODY_PROFILE_BASELINE it then copies a fixed snapshot back, to
 * reproduce the "with leftovers" case on purpose.
 */
export const EMBIODY_RESET_PROFILE =
  process.env.EMBIODY_RESET_PROFILE === "1" ||
  process.env.EMBIODY_RESET_PROFILE === "true";

/** Copy the starting profile from here after a reset (empty = just clear). */
export const EMBIODY_PROFILE_BASELINE =
  process.env.EMBIODY_PROFILE_BASELINE?.trim() || undefined;

/** Default CDP host; the port comes from DevToolsActivePort at runtime. */
export const CDP_DEFAULT_HOST = process.env.EMBIODY_CDP_HOST ?? "localhost";

/**
 * How long to wait for one CDP command. **Must not go below 10s**: browserInputText waits up
 * to 10 seconds for input focus on a busy renderer, and timing out first cuts off a call that
 * was going to succeed. Click and input add a hit-test round trip on top, so leave room.
 * Commands that may ask the person first get 25 s more (cdp-client.ts, ASKS_PERSON).
 */
export const CDP_COMMAND_TIMEOUT_MS = Number(
  process.env.EMBIODY_CDP_COMMAND_TIMEOUT_MS ?? 30_000,
);

/**
 * Whole-command deadline for one snapshot; the kernel default is 7000.
 *
 * The kernel splits it: everything except a 2-second capture reserve goes to waiting for load,
 * so the default is "wait 5s, capture 2s". Below 2000 is raised to 2000; 0 means "capture this
 * instant".
 *
 * **Unlike browserNavigate's timeoutMs**, reaching this deadline may still return a usable
 * snapshot, with a message saying loading had not finished; only getting nothing is an error.
 */
export const SNAPSHOT_TIMEOUT_MS = Math.max(
  0,
  Number(process.env.EMBIODY_SNAPSHOT_TIMEOUT_MS ?? 7000),
);
