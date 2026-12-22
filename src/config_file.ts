// Config file loader: a config file (browserdo.config.yaml/json) instead of a long list of
// environment variables, because it is easier to edit.
//
// Precedence: code defaults < config file < environment variables, for the keys in CONFIG_ENV_MAP.
//
// It must run before modules that read process.env at import time (config.ts and friends), which
// is why index.ts imports those dynamically and calls this first.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
// A namespace import: js-yaml's ESM build has no default export. A static import also lets esbuild bundle it (the mcpb).
import * as yaml from "js-yaml";
import { browserDoDataDir } from "./app_data_dir.js";

/** Dotted config key -> environment variable. A file value is used only when the env has none. */
const CONFIG_ENV_MAP: Array<[string, string]> = [
  ["cdp.host", "EMBIODY_CDP_HOST"],
  ["cdp.commandTimeoutMs", "EMBIODY_CDP_COMMAND_TIMEOUT_MS"],
  ["debug.saveSnapshots", "EMBIODY_SAVE_SNAPSHOTS"],
  ["paths.snapshotDir", "EMBIODY_SNAPSHOT_DIR"],
  ["snapshot.timeoutMs", "EMBIODY_SNAPSHOT_TIMEOUT_MS"],
  ["browser.exePath", "EMBIODY_EXE_PATH"],
  ["browser.userDataDir", "EMBIODY_USER_DATA_DIR"],
  ["browser.extraFlags", "EMBIODY_EXTRA_FLAGS"],
  ["browser.resetProfile", "EMBIODY_RESET_PROFILE"],
  ["browser.profileBaseline", "EMBIODY_PROFILE_BASELINE"],
];

function getPath(obj: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((o, k) => {
    if (o && typeof o === "object") {
      return (o as Record<string, unknown>)[k];
    }
    return undefined;
  }, obj);
}

/** Expand Windows-style %VAR% references (%APPDATA%/embiody -> <your AppData\Roaming>/embiody). */
function expandEnvVars(str: string): string {
  return str.replace(/%(\w+)%/g, (_, name) => process.env[name] ?? "");
}

/**
 * Locate the config file: --config > EMBIODY_CONFIG > browserdo.config.yaml/.yml/.json in BrowserDo's
 * own folder (%LOCALAPPDATA%\Embiody\BrowserDo, ~/Library/Application Support/Embiody/BrowserDo on a Mac),
 * shared by every agent on this computer. Not the working directory: agents start BrowserDo wherever
 * they happen to be, so a file there would apply to some sessions and not others.
 */
function findConfigFile(configPath: string | undefined, dir: string): string | null {
  const named = configPath ?? process.env.EMBIODY_CONFIG;
  if (named) return named;
  for (const name of ["browserdo.config.yaml", "browserdo.config.yml", "browserdo.config.json"]) {
    const full = path.join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

/**
 * Read the config file and put its values into process.env (only where the env has none).
 * Returns why the file cannot be used: going on without it would drive the person's own browser
 * and sign-ins instead of the one it names. dir is for tests.
 */
export function loadConfigFile(configPath?: string, dir = browserDoDataDir()): string | undefined {
  const file = findConfigFile(configPath, dir);
  if (!file) {
    return undefined;
  }
  if (!existsSync(file)) {
    return `BrowserDo did not start: its config file ${file} does not exist. Correct the path given with --config or EMBIODY_CONFIG, then restart BrowserDo.`;
  }

  let raw: unknown;
  try {
    // yaml.load parses both YAML and JSON (JSON is a subset of YAML), with comments allowed.
    raw = yaml.load(readFileSync(file, "utf8")) as unknown;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return `BrowserDo did not start: its config file ${file} could not be read (${why}). Fix the file, then restart BrowserDo.`;
  }

  let applied = 0;
  let skipped = 0;
  for (const [dotted, envVar] of CONFIG_ENV_MAP) {
    const value = getPath(raw, dotted);
    if (value === undefined || value === null) {
      continue;
    }
    // The environment wins: a variable that is already set is not overridden by the file.
    //
    // This is required for MCP distribution. When a client (Claude Code, Codex, ...) starts
    // us, the only things it can reliably control are the env and args of the process it
    // spawns — it cannot touch our config file. If the file overrode the env unconditionally,
    // the shared browserdo.config.yaml would silently replace what the client passed, and
    // nothing on the client side would look wrong.
    if (process.env[envVar] !== undefined) {
      skipped += 1;
      continue;
    }
    // A YAML boolean is written the way the env switches read it ("1"/"0"), not as "true"/"false".
    // Strings get Windows-style %VAR% references expanded.
    process.env[envVar] = typeof value === "boolean" ? (value ? "1" : "0") : expandEnvVars(String(value));
    applied += 1;
  }
  const skipNote =
    skipped > 0 ? `, ${skipped} skipped because the environment already supplies them` : "";
  console.error(
    `[config] loaded config from ${file} (${applied} settings applied${skipNote})`,
  );
  return undefined;
}
