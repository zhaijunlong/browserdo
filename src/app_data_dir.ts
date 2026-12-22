// Read nothing from the environment at import time: config_file.ts imports this before the config file fills it in.
import os from "node:os";
import path from "node:path";

/**
 * The per-user application data folder: %LOCALAPPDATA% or %APPDATA% (roaming) on Windows,
 * ~/Library/Application Support for both on a Mac.
 */
export function appDataDir(kind: "local" | "roaming"): string {
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support");
  return kind === "local"
    ? (process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"))
    : (process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"));
}

/** BrowserDo's own folder on this computer: its config file, debug log, records of what it installed. */
export function browserDoDataDir(): string {
  return path.join(appDataDir("local"), "Embiody", "BrowserDo");
}
