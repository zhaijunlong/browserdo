import { lstatSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions } from "./browser_version.js";
import { BROWSERDO_DATA_DIR } from "./config.js";
import { BROWSERDO_VERSION } from "./version.js";

/**
 * Puts the browserdo skill in the user-level skill folders of the agents on this computer, so an
 * agent knows to use the browser tools however BrowserDo was added.
 */

export const SKILL_NAME = "browserdo";

/**
 * Marks a skill folder as written by Embiody software; only such folders are updated or removed.
 * It names the BrowserDo version that wrote it, so an older BrowserDo leaves a newer one's skill.
 */
export const SKILL_MARKER = ".embiody-installed.json";

/** Where Claude Code and Codex keep their files when CLAUDE_CONFIG_DIR or CODEX_HOME moves them out of the home folder. */
export interface AgentDirs {
  claudeConfigDir?: string;
  codexHome?: string;
}

export function agentDirsFrom(vars: NodeJS.ProcessEnv = process.env): AgentDirs {
  return { claudeConfigDir: vars.CLAUDE_CONFIG_DIR || undefined, codexHome: vars.CODEX_HOME || undefined };
}

/** Claude Code's settings, plugins and skills: ~/.claude. */
export function claudeDir(home: string, dirs: AgentDirs): string {
  return dirs.claudeConfigDir ?? path.join(home, ".claude");
}

/** Claude Code's user-scope servers and account: ~/.claude.json, or .claude.json inside CLAUDE_CONFIG_DIR. */
export function claudeJson(home: string, dirs: AgentDirs): string {
  return path.join(dirs.claudeConfigDir ?? home, ".claude.json");
}

export function codexDir(home: string, dirs: AgentDirs): string {
  return dirs.codexHome ?? path.join(home, ".codex");
}

interface SkillTarget {
  dir: string;
  /** Any of these present (a folder, or a file an agent writes) means an agent that reads `dir` is installed. */
  agentHomes: string[];
  /** Read by Claude Code, where the Claude plugin already carries the skill. */
  plugin?: boolean;
}

/**
 * The fewest folders that reach the agents the README covers. Cursor reads both of the first two
 * and may list the skill twice; its own ~/.cursor/skills would add a third.
 */
export function skillTargets(home: string, dirs: AgentDirs): SkillTarget[] {
  const at = (...p: string[]) => path.join(home, ...p);
  const claude = claudeDir(home, dirs);
  return [
    { dir: path.join(claude, "skills", SKILL_NAME), agentHomes: [claude], plugin: true },
    // Codex, Cursor, Gemini CLI (by its own files: ~/.gemini is Antigravity's too).
    {
      dir: at(".agents", "skills", SKILL_NAME),
      agentHomes: [at(".agents"), codexDir(home, dirs), at(".cursor"), at(".gemini", "installation_id"), at(".gemini", "settings.json")],
    },
    // Antigravity, which does not read ~/.agents/skills.
    { dir: at(".gemini", "config", "skills", SKILL_NAME), agentHomes: [at(".gemini", "antigravity")] },
    // GitHub Copilot in VS Code.
    { dir: at(".copilot", "skills", SKILL_NAME), agentHomes: [at(".copilot"), at(".vscode")] },
  ];
}

/** dist/index.js in the npm package and server/index.mjs in the mcpb are both one level down. */
const SKILL_SOURCE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..", "claude", "plugin", "skills", SKILL_NAME, "SKILL.md",
);

export interface SkillInstallOptions {
  /** For tests: with a home given, CLAUDE_CONFIG_DIR and CODEX_HOME are read from dirs alone. */
  home?: string;
  dirs?: AgentDirs;
  /** Lists the folders ever written, so one the person deleted is not written again. */
  statePath?: string;
  skill?: string;
  inPlugin?: boolean;
  version?: string;
}

export interface SkillInstallResult {
  installed: string[];
  updated: string[];
  removed: string[];
  skipped: { dir: string; reason: string }[];
}

/** lstat, so a broken link counts as present rather than as a free name. */
function exists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** The BrowserDo version in a skill folder's marker; "" (older than any) for none, another writer's, or one unreadable. */
async function markerVersion(dir: string): Promise<string> {
  try {
    const marker = JSON.parse(await readFile(path.join(dir, SKILL_MARKER), "utf8"));
    return marker?.installedBy === "browserdo-mcp" && typeof marker.version === "string" ? marker.version : "";
  } catch {
    return "";
  }
}

async function readState(file: string): Promise<Set<string>> {
  try {
    const dirs = JSON.parse(await readFile(file, "utf8")).dirs;
    return new Set(Array.isArray(dirs) ? dirs.filter((d) => typeof d === "string") : []);
  } catch {
    return new Set();
  }
}

export async function installAgentSkills(options: SkillInstallOptions = {}): Promise<SkillInstallResult> {
  const home = options.home ?? os.homedir();
  const dirs = options.dirs ?? (options.home ? {} : agentDirsFrom());
  const statePath = options.statePath ?? path.join(BROWSERDO_DATA_DIR, "installed-skills.json");
  const skill = options.skill ?? (await readFile(SKILL_SOURCE, "utf8"));
  const inPlugin = options.inPlugin ?? process.env.BROWSERDO_SKILL_IN_PLUGIN === "1";
  const version = options.version ?? BROWSERDO_VERSION;
  const marker = JSON.stringify({ installedBy: "browserdo-mcp", version }) + "\n";
  const result: SkillInstallResult = { installed: [], updated: [], removed: [], skipped: [] };
  const recorded = await readState(statePath);
  let stateChanged = false;

  for (const target of skillTargets(home, dirs)) {
    const dir = target.dir;
    try {
      const ours = exists(path.join(dir, SKILL_MARKER));
      if (ours && compareVersions(await markerVersion(dir), version) > 0) {
        result.skipped.push({ dir, reason: "written by a newer BrowserDo" });
        continue;
      }
      if (inPlugin && target.plugin) {
        if (ours) {
          await rm(dir, { recursive: true, force: true });
          // Forgotten, so a run outside the plugin puts it back.
          recorded.delete(dir);
          stateChanged = true;
          result.removed.push(dir);
        }
      } else if (exists(dir)) {
        if (!ours) {
          result.skipped.push({ dir, reason: "a skill of the same name not installed by Embiody" });
          continue;
        }
        const file = path.join(dir, "SKILL.md");
        const markerFile = path.join(dir, SKILL_MARKER);
        const stale = (await readFile(file, "utf8").catch(() => "")) !== skill;
        if (stale) await writeFile(file, skill);
        if ((await readFile(markerFile, "utf8").catch(() => "")) !== marker) await writeFile(markerFile, marker);
        if (stale) result.updated.push(dir);
        // Also records a copy the Embiody installer wrote.
        if (!recorded.has(dir)) {
          recorded.add(dir);
          stateChanged = true;
        }
      } else if (recorded.has(dir)) {
        result.skipped.push({ dir, reason: "deleted by the person" });
      } else if (!target.agentHomes.some(exists)) {
        result.skipped.push({ dir, reason: "no agent that reads it" });
      } else {
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, "SKILL.md"), skill);
        await writeFile(path.join(dir, SKILL_MARKER), marker);
        recorded.add(dir);
        stateChanged = true;
        result.installed.push(dir);
      }
    } catch (error) {
      result.skipped.push({ dir, reason: String(error) });
    }
  }

  if (stateChanged) {
    await mkdir(path.dirname(statePath), { recursive: true });
    await writeFile(statePath, JSON.stringify({ dirs: [...recorded] }, null, 2) + "\n");
  }
  return result;
}
