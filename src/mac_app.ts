import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { compareVersions } from "./browser_version.js";
import { EMBIODY_MAC_TEAM_ID } from "./config.js";

const execFileAsync = promisify(execFile);

/** MAC_BUNDLE_ID in the browser's chrome/app/theme/embiody/BRANDING. */
export const MAC_BUNDLE_ID = "com.embiody.Embiody";

export const MAC_EXE = path.join("Contents", "MacOS", "Embiody");

/** Where an installed Embiody.app is looked for, and the first is where BrowserDo installs one. */
export function macAppDirs(): string[] {
  return ["/Applications", path.join(os.homedir(), "Applications")];
}

/** The program inside an installed Embiody.app, or null when there is none. */
export function installedMacExe(dirs: string[] = macAppDirs()): string | null {
  for (const dir of dirs) {
    const exe = path.join(dir, "Embiody.app", MAC_EXE);
    if (existsSync(exe)) return exe;
  }
  return null;
}

/** The bundle id and version in the app's Info.plist; null for one not Embiody's, most without starting plutil. */
async function bundleInfo(app: string): Promise<{ id?: string; version?: string } | null> {
  const plist = path.join(app, "Contents", "Info.plist");
  try {
    if (!(await readFile(plist)).includes(MAC_BUNDLE_ID)) return null;
    const { stdout } = await execFileAsync("plutil", ["-convert", "json", "-o", "-", plist], { timeout: 3000 });
    const info = JSON.parse(stdout);
    return { id: info.CFBundleIdentifier, version: info.CFBundleShortVersionString };
  } catch {
    return null;
  }
}

/** The Apple team that signed the app, read from its signature without verifying it; null when unsigned or signed ad hoc. */
async function signingTeam(app: string): Promise<string | null> {
  try {
    const { stderr } = await execFileAsync("codesign", ["-dv", app], { timeout: 3000 });
    const team = /^TeamIdentifier=(.+)$/m.exec(stderr)?.[1].trim();
    return team && team !== "not set" ? team : null;
  } catch {
    return null;
  }
}

/** Every bundle Spotlight knows by Embiody's bundle id; none when Spotlight is off. */
async function spotlightApps(): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("mdfind", [`kMDItemCFBundleIdentifier == '${MAC_BUNDLE_ID}'`], { timeout: 5000 });
    return stdout.split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Not where the person keeps a browser: mounted disks and temporary folders, where an installer's dmg
 * is mounted. The system's as well as this process's: another BrowserDo may have another TMPDIR.
 */
function setAsideDirs(): string[] {
  return ["/Volumes", "/tmp", "/private/tmp", "/var/folders", "/private/var/folders", os.tmpdir()];
}

export interface FindMacAppOptions {
  /** The version the browser's record names: an older copy is not the browser that was moved. */
  minVersion?: string;
  // The rest stand in for the system in tests.
  dirs?: string[];
  spotlight?: () => Promise<string[]>;
  team?: (app: string) => Promise<string | null>;
  asideDirs?: string[];
}

/**
 * An Embiody.app found by its bundle id, for when the one the browser's record names is gone: it
 * may have been moved or renamed (dragged from Downloads to Applications) rather than removed.
 * Looks at the top of the Applications folders, then asks Spotlight. Only one signed by Embiody's
 * Apple team and not older than minVersion counts, so not a developer's build or an old copy kept;
 * and not one in the Trash, in a hidden folder, under a hidden name (a copy BrowserDo is still
 * making, .Embiody.app.browserdo-<pid>) or in asideDirs.
 */
export async function findMacAppById({
  minVersion,
  dirs = macAppDirs(),
  spotlight = spotlightApps,
  team = signingTeam,
  asideDirs = setAsideDirs(),
}: FindMacAppOptions = {}): Promise<string | null> {
  const usable = async (app: string) => {
    if (app.split(path.sep).some((part) => part.startsWith("."))) return false;
    if (asideDirs.some((dir) => app.startsWith(dir + path.sep)) || !existsSync(path.join(app, MAC_EXE))) return false;
    const info = await bundleInfo(app);
    if (info?.id !== MAC_BUNDLE_ID) return false;
    if (minVersion && compareVersions(info.version ?? "0", minVersion) < 0) return false;
    return (await team(app)) === EMBIODY_MAC_TEAM_ID;
  };
  for (const dir of dirs) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const app = path.join(dir, name);
      if (name.endsWith(".app") && (await usable(app))) return app;
    }
  }
  for (const app of await spotlight()) if (await usable(app)) return app;
  return null;
}
