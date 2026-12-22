import { existsSync, readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { EMBIODY_INSTALLATION_FILE } from "./config.js";
import { getInstallStatus, installProgress, setInstallStatus } from "./install_status.js";
import { findMacAppById } from "./mac_app.js";

/**
 * The browser writes installation.json at every start and its uninstaller leaves it, so a missing
 * browser that has one was removed by the person: BrowserDo asks before installing it again. On a
 * Mac it first looks for the .app by its bundle id, in case it was only moved or renamed.
 */

/** BrowserDo's field: when the person said not to install the browser again. */
export const DECLINED_FIELD = "browserdoDeclined";

export type Installation =
  /** Never installed, or removed together with its data. */
  | { state: "never" }
  | { state: "present"; app: string }
  | { state: "removed"; app: string; declined: boolean };

function readRecord(file: string): Record<string, unknown> | undefined {
  try {
    const record = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return record && typeof record === "object" && !Array.isArray(record) ? record : undefined;
  } catch {
    return undefined;
  }
}

export async function readInstallation(file = EMBIODY_INSTALLATION_FILE, findMoved = findMacAppById): Promise<Installation> {
  const record = readRecord(file);
  const app = typeof record?.app === "string" ? record.app : "";
  if (!app) return { state: "never" };
  if (existsSync(app)) return { state: "present", app };
  const version = typeof record?.version === "string" ? record.version : undefined;
  const moved = app.endsWith(".app") ? await findMoved({ minVersion: version }) : null;
  if (moved) return { state: "present", app: moved };
  return { state: "removed", app, declined: record![DECLINED_FIELD] !== undefined };
}

/** Sets or clears DECLINED_FIELD, keeping the browser's fields. */
async function recordDeclined(declined: boolean, file: string): Promise<void> {
  const record = readRecord(file);
  if (!record || (DECLINED_FIELD in record) === declined) return;
  if (declined) record[DECLINED_FIELD] = new Date().toISOString();
  else delete record[DECLINED_FIELD];
  const tmp = `${file}.browserdo-${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(record, null, 2) + "\n");
  await rename(tmp, file);
}

let approved = false;

/** Whether the person said to install the browser again in this process. */
export function reinstallApproved(): boolean {
  return approved;
}

export interface ReinstallSteps {
  file: string;
  /** Starts installing; embiody-browser sets it. */
  install: () => void;
  /** Takes BrowserDo out of the agents the browser set it up in (setup remove). */
  remove: () => Promise<{ removed: { name: string }[]; kept: { name: string; file: string | null; via: string }[] }>;
}

const steps: ReinstallSteps = {
  file: EMBIODY_INSTALLATION_FILE,
  install: () => {},
  remove: async () => {
    const { defaultEnv, setupRemove } = await import("./agent_setup.js");
    return setupRemove(defaultEnv());
  },
};

export function onReinstall(install: () => void): void {
  steps.install = install;
}

/**
 * The person's answer to whether to install the browser again after they removed it, and what to
 * tell them; null when BrowserDo had not asked.
 */
export async function answerReinstall(install: boolean, stubs: Partial<ReinstallSteps> = {}): Promise<string | null> {
  const use = { ...steps, ...stubs };
  const phase = getInstallStatus().phase;
  // A failed install is tried again when asked, without waiting for the client to restart BrowserDo.
  if (phase === "failed" && install) {
    setInstallStatus({ phase: "checking" });
    use.install();
    return "Trying to install the Embiody browser again; this usually takes a minute or two. Check with browser_status in about 30 s.";
  }
  if (phase !== "removed" && phase !== "declined") return null;
  if (install) {
    approved = true;
    await recordDeclined(false, use.file);
    // Tools wait out "checking" until the download starts, rather than reach for a browser not there yet.
    setInstallStatus({ phase: "checking" });
    use.install();
    return "Installing the Embiody browser again; this usually takes a minute or two. Check with browser_status in about 30 s.";
  }
  if (phase === "declined") return installProgress();
  await recordDeclined(true, use.file);
  setInstallStatus({ phase: "declined" });
  let text = "Noted: BrowserDo will not install the Embiody browser again or ask about it.";
  try {
    const { removed, kept } = await use.remove();
    const names = [...new Set(removed.map((r) => r.name))];
    if (names.length) text += ` It took itself out of ${names.join(", ")}.`;
    if (kept.length) {
      const left = kept.map((k) => `${k.name} (${k.file ?? k.via})`);
      text += ` Still set up to start BrowserDo, by the person or a plugin, so left for them to remove: ${left.join(", ")}.`;
    }
  } catch (e) {
    text += ` It could not take itself out of the agents' settings: ${e instanceof Error ? e.message : String(e)}`;
  }
  return text;
}
