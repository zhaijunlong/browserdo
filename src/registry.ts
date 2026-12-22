import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** reg.exe by its full path: a bare "reg" is looked for in the working folder first. */
function regExe(): string | undefined {
  return process.env.SystemRoot ? path.join(process.env.SystemRoot, "System32", "reg.exe") : undefined;
}

const ROOTS: Record<string, string> = {
  HKCU: "HKEY_CURRENT_USER",
  HKLM: "HKEY_LOCAL_MACHINE",
  HKCR: "HKEY_CLASSES_ROOT",
  HKU: "HKEY_USERS",
};

/**
 * A string value of a registry key (name undefined: its default value), or null when there is none.
 * Read through reg export, whose file is UTF-16: reg query prints in the console's code page, which
 * turned a Chinese user name in a path into question marks.
 */
export function readRegistryString(key: string, name?: string): string | null {
  const reg = regExe();
  if (process.platform !== "win32" || !reg) return null;
  const dir = mkdtempSync(path.join(os.tmpdir(), "browserdo-reg-"));
  const file = path.join(dir, "key.reg");
  try {
    execFileSync(reg, ["export", key, file, "/y"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
    return registryValueIn(readFileSync(file, "utf16le"), key, name);
  } catch {
    return null; // No such key.
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A string value of key in the text of a .reg file, REG_SZ or REG_EXPAND_SZ (unexpanded). */
export function registryValueIn(text: string, key: string, name?: string): string | null {
  const [root, ...rest] = key.split("\\");
  const section = `[${[ROOTS[root.toUpperCase()] ?? root, ...rest].join("\\")}]`.toLowerCase();
  // Continued lines (a long hex value) joined first.
  const lines = text.replace(/^\uFEFF/, "").replace(/\\\r?\n\s*/g, "").split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().toLowerCase() === section);
  if (start < 0) return null;
  const lead = name === undefined ? "@=" : `${JSON.stringify(name).replace(/\\\\/g, "\\\\")}=`.toLowerCase();
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("[")) break;
    if (!line.toLowerCase().startsWith(lead)) continue;
    const v = line.slice(lead.length);
    if (v.startsWith('"')) return v.slice(1, v.lastIndexOf('"')).replace(/\\(.)/g, "$1");
    const hex = /^hex\(2\):(.*)$/i.exec(v);
    if (!hex) return null;
    const bytes = Buffer.from(hex[1].split(",").filter(Boolean).map((h) => parseInt(h, 16)));
    return bytes.toString("utf16le").replace(/\0+$/, "");
  }
  return null;
}
