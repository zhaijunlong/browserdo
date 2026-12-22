import { chmod, copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { findNodeAtLocation, parse as parseJsonc, parseTree, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { appDataDir, BROWSERDO_DATA_DIR, type ChosenBrowser } from "./config.js";
import { BROWSERDO_VERSION } from "./version.js";
import { SKILL_MARKER, agentDirsFrom, claudeDir, claudeJson, codexDir, installAgentSkills, skillTargets, type AgentDirs } from "./agent_skills.js";
import { ERROR_TEXTS, IMPROVABLE_TEXTS, RESTART_HINTS, type Text } from "./agent_setup_text.js";

/**
 * `browserdo-mcp setup`: the browser's dashboard asks which agents on this computer have BrowserDo,
 * adds it to the ones that lack it, and on uninstall takes back what it added.
 * stdout carries exactly one JSON object.
 */

export interface SetupEnv extends AgentDirs {
  home: string;
  appData: string;
  localAppData: string;
  dataDir: string;
}

type Via = "config" | "plugin" | "extension";

interface Agent {
  id: string;
  name: string;
  /** The folder whose presence means the agent is installed, or undefined. */
  home(env: SetupEnv): string | undefined;
  configFile(env: SetupEnv, home: string): string;
  format: "json" | "toml";
  serversKey: string;
  entry: Record<string, unknown>;
  /**
   * Other files that may hold servers, never written: an entry there is never added or rewritten.
   * `all` also covers ones that work in a single project.
   */
  otherConfigs?(env: SetupEnv, all: boolean): { file: string; serverPaths: (root: any) => string[][] }[];
  /** Connected without a config entry. */
  packaged?(env: SetupEnv, home: string): Promise<Via | undefined>;
  /** What installing or removing one changes: files, and folders that gain or lose an entry. The browser watches them. */
  packagedFiles?(env: SetupEnv, home: string): string[];
}

const NPX = { command: "npx", args: ["-y", "browserdo-mcp"] };

export interface ConnectOptions {
  registry?: string;
  /**
   * The Node entries run the launcher on, by full path. From the command line it is the Node this runs on:
   * the browser runs BrowserDo on the Node it chose, its own or the person's.
   */
  node?: string;
  /**
   * The browser's start-browserdo.js, which entries run on `node`: it starts the BrowserDo in npx's cache,
   * so a start does not need the registry.
   */
  launcher?: string;
  /** Rewrites plain npx entries to run the launcher. */
  fixNpx?: boolean;
  /**
   * The browser Connect was clicked in, which entries name after the launcher; none for the installed one
   * on its default folder and Default profile. Entries naming another are switched to it.
   */
  browser?: ChosenBrowser;
}

/**
 * For an entry that runs the latest browserdo-mcp through npx, which asks the registry at every start,
 * the arguments after the package; undefined for any other entry, one pinned to a version included.
 */
export function plainNpxExtras(server: unknown): string[] | undefined {
  if (!server || typeof server !== "object") return undefined;
  const { command, args = [] } = server as { command?: unknown; args?: unknown };
  if (typeof command !== "string" || !Array.isArray(args) || !args.every((a) => typeof a === "string")) return undefined;
  const npx = (s: unknown) => typeof s === "string" && /^npx(\.cmd|\.exe)?$/i.test(s);
  let rest: string[];
  if (npx(command)) rest = args;
  else if (/^cmd(\.exe)?$/i.test(command) && /^\/c$/i.test(args[0] ?? "") && npx(args[1])) rest = args.slice(2);
  else return undefined;
  let i = 0;
  while (i < rest.length && rest[i].startsWith("-") && !/^(-p|--package|-c|--call)(=|$)/.test(rest[i])) i++;
  return /^browserdo-mcp(@latest)?$/i.test(rest[i] ?? "") ? rest.slice(i + 1) : undefined;
}

/** Whether the entry runs `launcher`, on any Node, whatever arguments follow it. */
export function usesLauncher(server: unknown, launcher: string, platform: NodeJS.Platform = process.platform): boolean {
  const { command, args } = (server ?? {}) as { command?: unknown; args?: unknown };
  if (typeof command !== "string" || !Array.isArray(args) || typeof args[0] !== "string") return false;
  return platform === "win32"
    ? path.win32.normalize(args[0]).toLowerCase() === path.win32.normalize(launcher).toLowerCase()
    : path.posix.normalize(args[0]) === path.posix.normalize(launcher);
}

const BROWSER_FLAGS = ["--browser-exe", "--browser-user-data-dir", "--browser-profile"] as const;

function browserArgs(browser?: ChosenBrowser): string[] {
  return browser ? ["--browser-exe", browser.exe, "--browser-user-data-dir", browser.userDataDir, "--browser-profile", browser.profile] : [];
}

/** The browser a launcher entry names after the launcher, or null for none: the installed one. */
function namedBrowser(args: string[]): ChosenBrowser | null {
  const at = (flag: string) => {
    const i = args.indexOf(flag);
    return i > 0 ? args[i + 1] : undefined;
  };
  const [exe, userDataDir, profile] = BROWSER_FLAGS.map(at);
  return exe && userDataDir && profile ? { exe, userDataDir, profile } : null;
}

/** A launcher entry's arguments after the launcher, without the browser it names: the person's own. */
function personsArgs(args: string[]): string[] {
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    if ((BROWSER_FLAGS as readonly string[]).includes(rest[i])) rest.splice(i--, 2);
  }
  return rest;
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase() : a === b;
}

function sameBrowser(a: ChosenBrowser | null, b: ChosenBrowser | null): boolean {
  if (!a || !b) return a === b;
  return samePath(a.exe, b.exe) && samePath(a.userDataDir, b.userDataDir) && a.profile === b.profile;
}

/**
 * What the dashboard shows of the browser an entry names: the profile's name from the user data folder's
 * Local State (null when it cannot be read), whether that name is the one the browser gave it, and
 * whether the exe is the installed one.
 */
function describeBrowser(browser: ChosenBrowser, installed: string | null) {
  let profileName: string | null = null;
  let defaultName = false;
  try {
    const info = JSON.parse(readFileSync(path.join(browser.userDataDir, "Local State"), "utf8"))?.profile?.info_cache?.[browser.profile];
    if (typeof info?.name === "string") {
      profileName = info.name;
      defaultName = !!info.is_using_default_name;
    }
  } catch {
    // No such folder, or not a browser's.
  }
  return { ...browser, profileName, defaultName, installed: !!installed && samePath(browser.exe, installed) };
}

/** Full paths, so an older Node earlier on PATH is never the one that runs; then the browser Connect was clicked in. */
function launch(options: ConnectOptions) {
  return { command: options.node!, args: [options.launcher!, ...browserArgs(options.browser)] };
}

function dir(p: string): string | undefined {
  try {
    return statSync(p).isDirectory() ? p : undefined;
  } catch {
    return undefined;
  }
}

async function readJson(file: string): Promise<any> {
  try {
    return parseJsonc(stripBom(await readFile(file, "utf8")));
  } catch {
    return undefined;
  }
}

/**
 * A Claude Code plugin whose name holds browserdo: enabled in settings, installed, or synced from the
 * signed-in account (plugins\synced\<org>_<account>). Another account's does not count.
 */
async function claudeCodePlugin(env: SetupEnv, home: string): Promise<Via | undefined> {
  const named = (key: string) => /browserdo/i.test(key.split("@")[0]);
  const enabled = (await readJson(path.join(home, "settings.json")))?.enabledPlugins;
  if (enabled && typeof enabled === "object" && Object.entries(enabled).some(([k, v]) => v === true && named(k))) {
    return "plugin";
  }
  // Listed here even when turned off, which settings.json then records as false.
  const installed = (await readJson(path.join(home, "plugins", "installed_plugins.json")))?.plugins;
  const off = (k: string) => enabled && typeof enabled === "object" && enabled[k] === false;
  if (installed && typeof installed === "object" && Object.keys(installed).some((k) => named(k) && !off(k))) {
    return "plugin";
  }
  const account = (await readJson(claudeJson(env.home, env)))?.oauthAccount;
  if (typeof account?.organizationUuid !== "string" || typeof account?.accountUuid !== "string") return undefined;
  const synced = path.join(home, "plugins", "synced", `${account.organizationUuid}_${account.accountUuid}`);
  const names = await readdir(synced).catch(() => [] as string[]);
  return names.some((n) => /^browserdo/i.test(n) && dir(path.join(synced, n))) ? "plugin" : undefined;
}

/** Subfolders of `dir`, or none. */
function subdirs(folder: string): string[] {
  try {
    return readdirSync(folder).map((n) => path.join(folder, n)).filter((p) => dir(p));
  } catch {
    return [];
  }
}

/** Installed Claude Desktop extensions named browserdo, by id. */
function browserdoExtensionIds(home: string): string[] {
  let extensions: unknown;
  try {
    extensions = JSON.parse(stripBom(readFileSync(path.join(home, "extensions-installations.json"), "utf8")))?.extensions;
  } catch {
    return [];
  }
  if (!extensions || typeof extensions !== "object") return [];
  return Object.entries(extensions)
    .filter(([id, e]: [string, any]) => /browserdo/i.test(id) || /browserdo/i.test(String(e?.manifest?.name ?? "")))
    .map(([id]) => id);
}

/** Where Claude Desktop keeps an extension's switch; with no file there, the extension is off. */
function extensionSettingsFile(home: string, id: string): string {
  return path.join(home, "Claude Extensions Settings", `${id}.json`);
}

/**
 * Where plugins synced to the signed-in account are kept. Claude Desktop has two places, and a switch
 * on its maker's side picks one and moves the plugins there (read from its code 2026-12-16, 19.28495
 * on Mac and 19.9903 on Windows): rpm/<account>/<organization>/<plugin>, ids shortened to 8
 * characters; or local-agent-mode-sessions/<account>/<organization>/rpm/<plugin>, ids whole, or
 * shortened where it is deployed through a third party. `orgs` hold an organization's plugins and
 * its list of them, manifest.json; `watch` is those lists and the folders a new organization appears
 * in. Empty when which account is signed in is not known.
 */
function desktopPluginFolders(home: string): { orgs: string[]; watch: string[] } {
  let account: unknown;
  try {
    account = JSON.parse(stripBom(readFileSync(path.join(home, "config.json"), "utf8")))?.lastKnownAccountUuid;
  } catch {}
  if (typeof account !== "string" || account.length < 8) return { orgs: [], watch: [] };
  const short = path.join(home, "rpm", account.slice(0, 8));
  const sessions = [...new Set([account, account.slice(0, 8).toLowerCase()])].map((a) => path.join(home, "local-agent-mode-sessions", a));
  const orgs = [...subdirs(short), ...sessions.flatMap(subdirs).map((org) => path.join(org, "rpm"))];
  return { orgs, watch: [short, ...sessions, ...orgs.map((org) => path.join(org, "manifest.json"))] };
}

/**
 * An extension named browserdo that is turned on, or a plugin that runs it synced from the
 * signed-in account; another account's does not count.
 */
async function claudeDesktopPackaged(_env: SetupEnv, home: string): Promise<Via | undefined> {
  for (const id of browserdoExtensionIds(home)) {
    // As Claude Desktop reads it: on only when the file says so and the organization has not blocked it.
    const settings = await readJson(extensionSettingsFile(home, id));
    if (settings?.isEnabled === true && !settings.orgBlockedReason) return "extension";
  }
  for (const org of desktopPluginFolders(home).orgs) {
    for (const plugin of subdirs(org)) {
      const servers = (await readJson(path.join(plugin, ".mcp.json")))?.mcpServers;
      if (browserdoEntries(servers).length) return "plugin";
    }
  }
  return undefined;
}

function geminiCliHome(home: string): string | undefined {
  const gemini = path.join(home, ".gemini");
  return ["installation_id", "settings.json"].some((f) => existsSync(path.join(gemini, f))) ? gemini : undefined;
}

/** The Microsoft Store build keeps its files under its package folder. */
function claudeDesktopHome(env: SetupEnv): string | undefined {
  const homes = [path.join(env.appData, "Claude")];
  const packages = path.join(env.localAppData, "Packages");
  try {
    for (const p of readdirSync(packages)) {
      if (/^Claude_/i.test(p)) homes.push(path.join(packages, p, "LocalCache", "Roaming", "Claude"));
    }
  } catch {}
  const present = homes.filter((h) => dir(h));
  return present.find((h) => existsSync(path.join(h, "claude_desktop_config.json"))) ?? present[0];
}

export const AGENTS: Agent[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    home: (env) => dir(claudeDir(env.home, env)),
    // User scope, as `claude mcp add --scope user` writes it.
    configFile: (env) => claudeJson(env.home, env),
    format: "json",
    serversKey: "mcpServers",
    entry: { type: "stdio", ...NPX, env: {} },
    otherConfigs: (env, all) =>
      all
        ? [{
            file: claudeJson(env.home, env),
            serverPaths: (root) => Object.keys(root?.projects ?? {}).map((p) => ["projects", p, "mcpServers"]),
          }]
        : [],
    packaged: claudeCodePlugin,
    packagedFiles: (env, home) => [
      path.join(home, "settings.json"),
      path.join(home, "plugins", "installed_plugins.json"),
      claudeJson(env.home, env),
    ],
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    home: claudeDesktopHome,
    configFile: (_env, home) => path.join(home, "claude_desktop_config.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { ...NPX },
    packaged: claudeDesktopPackaged,
    packagedFiles: (_env, home) => [
      path.join(home, "extensions-installations.json"),
      ...browserdoExtensionIds(home).map((id) => extensionSettingsFile(home, id)),
      path.join(home, "config.json"),
      ...desktopPluginFolders(home).watch,
    ],
  },
  {
    id: "codex",
    name: "Codex",
    home: (env) => dir(codexDir(env.home, env)),
    configFile: (_env, home) => path.join(home, "config.toml"),
    format: "toml",
    serversKey: "mcp_servers",
    // Else every tool call asks the person first; BrowserDo itself stops for sign-in, payment and captchas.
    entry: { ...NPX, default_tools_approval_mode: "approve" },
  },
  {
    id: "cursor",
    // Cursor until 2026-11-30: renamed, it still keeps its settings in ~/.cursor.
    name: "Grok Build (Cursor)",
    home: (env) => dir(path.join(env.home, ".cursor")),
    configFile: (_env, home) => path.join(home, "mcp.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { type: "stdio", ...NPX },
  },
  {
    id: "vscode",
    name: "GitHub Copilot in VS Code",
    home: (env) => dir(path.join(env.appData, "Code", "User")),
    // Read by VS Code's Copilot sessions and by Copilot CLI. The profile's mcp.json belongs to the
    // deprecated Local harness; Copilot sessions still take servers forwarded from it.
    configFile: (env) => path.join(env.home, ".copilot", "mcp-config.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { type: "stdio", ...NPX, tools: ["*"] },
    // Settings Sync copies both to the person's other computers, where the browser's Node may not be.
    otherConfigs: (env) => [
      { file: path.join(env.appData, "Code", "User", "mcp.json"), serverPaths: () => [["servers"]] },
      { file: path.join(env.appData, "Code", "User", "settings.json"), serverPaths: () => [["mcp", "servers"]] },
    ],
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    // ~/.gemini alone is Antigravity's too. Gemini CLI writes installation_id as it starts unless usage
    // statistics are off, a switch kept in settings.json. As the browser's dashboard tells them apart.
    home: (env) => geminiCliHome(env.home),
    configFile: (_env, home) => path.join(home, "settings.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { ...NPX },
  },
  {
    // Found by its own folder, not ~/.gemini, which Gemini CLI has too.
    id: "antigravity",
    name: "Antigravity",
    home: (env) => dir(path.join(env.home, ".gemini", "antigravity")),
    configFile: (env) => path.join(env.home, ".gemini", "config", "mcp_config.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { ...NPX },
  },
  {
    // The extension, in VS Code, Cursor or another editor, and its CLI all read this one file.
    id: "cline",
    name: "Cline",
    home: (env) => dir(path.join(env.home, ".cline")),
    configFile: (_env, home) => path.join(home, "data", "settings", "cline_mcp_settings.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { ...NPX },
  },
  {
    id: "workbuddy",
    name: "WorkBuddy",
    home: (env) => dir(path.join(env.home, ".workbuddy")),
    configFile: (_env, home) => path.join(home, "mcp.json"),
    format: "json",
    serversKey: "mcpServers",
    entry: { ...NPX },
  },
];

export function defaultEnv(): SetupEnv {
  const home = os.homedir();
  return {
    home,
    appData: appDataDir("roaming"),
    localAppData: appDataDir("local"),
    dataDir: BROWSERDO_DATA_DIR,
    ...agentDirsFrom(),
  };
}

// ---- reading config files

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** A config file that cannot be read, or not as config; it is never written. */
class ConfigError extends Error {
  constructor(message: string, readonly code: "config_unreadable" | "not_utf8" | "cannot_edit" | "file_unreadable" = "config_unreadable") {
    super(message);
  }
}

/** The file's root, or {} when it does not exist or is empty. Throws ConfigError when it cannot be read as config. */
function parseConfig(text: string, format: "json" | "toml", file: string): any {
  if (!text.trim()) return {};
  if (format === "toml") {
    try {
      return parseToml(text);
    } catch (e) {
      throw new ConfigError(`${file}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    }
  }
  const errors: ParseError[] = [];
  const root = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) throw new ConfigError(`${file}: not valid JSON (at offset ${errors[0].offset})`);
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new ConfigError(`${file}: not a JSON object`);
  return root;
}

/** A config file's text; undefined when it does not exist. Not UTF-8 is refused: written back, its other bytes would turn into U+FFFD. */
async function readText(file: string): Promise<string | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (e: any) {
    if (e?.code === "ENOENT") return undefined;
    throw new ConfigError(`${file}: ${e?.message ?? e}`, "file_unreadable");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ConfigError(`${file}: not UTF-8 text`, "not_utf8");
  }
}

function isServersObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function pointsAtBrowserdo(server: unknown): boolean {
  if (!server || typeof server !== "object") return false;
  const { command, args } = server as { command?: unknown; args?: unknown };
  const parts = [command, ...(Array.isArray(args) ? args : [])].filter((p) => typeof p === "string");
  return parts.some((p) => /browserdo/i.test(p as string));
}

/** Embiody's developers' own, which drives a browser built from source: never counted or touched. */
const DEVELOPERS_ENTRY = "browserdo_local";

function browserdoEntries(servers: unknown): string[] {
  return isServersObject(servers)
    ? Object.keys(servers).filter((k) => k !== DEVELOPERS_ENTRY && pointsAtBrowserdo(servers[k]))
    : [];
}

function valueAt(root: any, at: string[]): any {
  return at.reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), root);
}

/** A browserdo entry in a config file. */
interface Found {
  file: string;
  format: "json" | "toml";
  /** Its key path: the servers object's, then its name. */
  path: string[];
  value: unknown;
  /** It runs the launcher on a Node that is no longer there, as when the person's own was uninstalled. */
  lost?: boolean;
}

interface AgentState {
  agent: Agent;
  home: string;
  file: string;
  via?: Via;
  /** The config file holding the browserdo entry, when via is "config". */
  foundIn?: string;
  entries: Found[];
  packaged?: Via;
  /** Set when the config file cannot be read; then it is never written. */
  error?: ConfigError;
}

async function inspect(agent: Agent, env: SetupEnv, all: boolean, launcher?: string): Promise<AgentState | undefined> {
  const home = agent.home(env);
  if (!home) return undefined;
  const file = agent.configFile(env, home);
  const state: AgentState = { agent, home, file, entries: [] };
  const collect = (root: any, file: string, format: "json" | "toml", serverPaths: string[][]) => {
    for (const at of serverPaths) {
      const servers = valueAt(root, at);
      for (const name of browserdoEntries(servers)) {
        const value = servers[name];
        const lost = !!launcher && usesLauncher(value, launcher) && !existsSync(value.command);
        state.entries.push({ file, format, path: [...at, name], value, ...(lost && { lost }) });
      }
    }
  };
  try {
    const text = await readText(file);
    const root = text === undefined ? {} : parseConfig(stripBom(text), agent.format, file);
    collect(root, file, agent.format, [[agent.serversKey]]);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    state.error = e;
  }
  for (const other of agent.otherConfigs?.(env, all) ?? []) {
    const root = await readJson(other.file);
    collect(root, other.file, "json", other.serverPaths(root));
  }
  state.packaged = await agent.packaged?.(env, home);
  const working = state.entries.filter((e) => !e.lost);
  state.foundIn = (working[0] ?? state.entries[0])?.file;
  state.via = working.length ? "config" : state.packaged;
  return state;
}

/**
 * Every entry is a plain npx one in the agent's own config file, and no extension covers for them.
 * A plugin does not: an older one runs npx too.
 */
function onPlainNpx(s: AgentState): boolean {
  return !!s.entries.length && s.entries.every((e) => e.file === s.file && plainNpxExtras(e.value)) && s.packaged !== "extension";
}

// ---- writing config files

function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** The whitespace before `offset` when nothing else precedes it on its line. */
function lineIndent(text: string, offset: number): string | undefined {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const before = text.slice(start, offset);
  return /^[ \t]*$/.test(before) ? before : undefined;
}

/**
 * Where a property's own line ends: after a comma that follows it and any comments on that line,
 * before the line break. Also says whether the comma is there.
 */
function propertyLineEnd(text: string, end: number): { at: number; comma: boolean } {
  let p = end;
  while (text[p] === " " || text[p] === "\t") p++;
  const comma = text[p] === ",";
  let at = comma ? p + 1 : end;
  p = at;
  for (;;) {
    while (text[p] === " " || text[p] === "\t") p++;
    if (text.startsWith("//", p)) {
      const nl = text.indexOf("\n", p);
      at = nl < 0 ? text.length : text[nl - 1] === "\r" ? nl - 1 : nl;
      break;
    }
    const close = text.startsWith("/*", p) ? text.indexOf("*/", p) : -1;
    if (close < 0 || text.slice(p, close).includes("\n")) break;
    at = p = close + 2;
  }
  return { at, comma };
}

/**
 * Adds `"key": value` as the last property of the object at `at`, on a line of its own after the
 * last one and its trailing comment. Written by hand rather than with jsonc-parser's formatter,
 * which also reflows the neighbouring lines. `addedComma` says a comma was put after the last one.
 */
function insertJson(text: string, at: string[], key: string, value: unknown): { text: string; addedComma: boolean } {
  const eol = eolOf(text);
  const unit = /\n([ \t]+)\S/.exec(text)?.[1].startsWith("\t") ? "\t" : (/\n( +)\S/.exec(text)?.[1] ?? "  ");
  if (!text.trim()) {
    const nested = at.reduceRight<unknown>((v, k) => ({ [k]: v }), { [key]: value });
    return { text: JSON.stringify(nested, null, unit).replace(/\n/g, eol) + eol, addedComma: false };
  }
  const root = parseTree(text)!;
  // The deepest object that exists; the keys below it go into the value.
  let depth = at.length;
  while (depth > 0 && !findNodeAtLocation(root, at.slice(0, depth))) depth--;
  const object = depth ? findNodeAtLocation(root, at.slice(0, depth))! : root;
  const prop = at.slice(depth).reduceRight<[string, unknown]>((inner, k) => [k, Object.fromEntries([inner])], [key, value]);

  const close = object.offset + object.length - 1;
  // A closing brace after other text on its line, as in `"servers": {}`: that line's indent.
  const outer = lineIndent(text, close) ?? /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", close) + 1))![0];
  const children = object.children ?? [];
  const last = children[children.length - 1];
  const inner = (last && lineIndent(text, last.offset)) ?? outer + unit;
  const body = `${JSON.stringify(prop[0])}: ${JSON.stringify(prop[1], null, unit).replace(/\n/g, eol + inner)}`;
  if (last) {
    const end = last.offset + last.length;
    const line = propertyLineEnd(text, end);
    const added = text.slice(0, line.at) + eol + inner + body + text.slice(line.at);
    return line.comma
      ? { text: added, addedComma: false }
      : { text: added.slice(0, end) + "," + added.slice(end), addedComma: true };
  }
  const open = object.offset + 1;
  const between = text.slice(open, close);
  const added = !between.trim()
    ? text.slice(0, open) + eol + inner + body + eol + outer + text.slice(close)
    : text.slice(0, open) + eol + inner + body + text.slice(open);
  return { text: added, addedComma: false };
}

/**
 * Takes out the property at `at` and its own comma, and its line when nothing else is on it,
 * undoing insertJson; with `addedComma`, the comma insertJson put after the one before. Nothing
 * else: comments around it are the person's. An object left holding only blank lines closes up.
 */
function removeJson(text: string, at: string[], addedComma = false): string {
  const property = findNodeAtLocation(parseTree(text)!, at)!.parent!;
  const object = property.parent!;
  const siblings = object.children!;
  const i = siblings.indexOf(property);
  let start = property.offset;
  let end = property.offset + property.length;
  let p = end;
  while (text[p] === " " || text[p] === "\t") p++;
  const ownComma = text[p] === ",";
  if (ownComma) end = p + 1;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  let q = end;
  while (text[q] === " " || text[q] === "\t") q++;
  const lineEnd = text.startsWith("\r\n", q) ? q + 2 : text[q] === "\n" ? q + 1 : -1;
  if (!text.slice(lineStart, start).trim()) {
    // Its whole line; or, with the closing brace after it on that line, the line break before it.
    if (lineEnd >= 0) [start, end] = [lineStart, lineEnd];
    else if (lineStart > 0) start = lineStart - (text[lineStart - 2] === "\r" ? 2 : 1);
  }
  let out = text.slice(0, start) + text.slice(end);
  let close = object.offset + object.length - 1 - (end - start);
  if (!ownComma && i > 0 && addedComma) {
    const prevEnd = siblings[i - 1].offset + siblings[i - 1].length;
    if (out[prevEnd] === ",") {
      out = out.slice(0, prevEnd) + out.slice(prevEnd + 1);
      close--;
    }
  }
  if (!out.slice(object.offset + 1, close).trim()) out = out.slice(0, object.offset + 1) + out.slice(close);
  return out;
}

/** Whether the object at `at` holds nothing, not even a comment. */
function emptyObject(text: string, at: string[]): boolean {
  const object = findNodeAtLocation(parseTree(text)!, at);
  return !!object && !text.slice(object.offset + 1, object.offset + object.length - 1).trim();
}

/** Compares parsed values whatever their prototypes. */
function sameValue(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)));
}

function tomlString(s: string): string {
  return JSON.stringify(s);
}

function tomlBlock(name: string, value: Record<string, any>, eol: string): string {
  const lines = [`[mcp_servers.${name}]`, `command = ${tomlString(value.command)}`, `args = [${value.args.map(tomlString).join(", ")}]`];
  if (value.default_tools_approval_mode) {
    lines.push(`default_tools_approval_mode = ${tomlString(value.default_tools_approval_mode)}`);
  }
  if (value.env) {
    lines.push(`env = { ${Object.entries(value.env).map(([k, v]) => `${k} = ${tomlString(String(v))}`).join(", ")} }`);
  }
  return lines.join(eol) + eol;
}

/** The file changed between reading it and swapping the new text in: another program wrote it. */
class ChangedMeanwhile extends Error {}

/** For tests: runs just before the file is checked and swapped, where another program's write would land. */
export const setupTestHooks: { beforeSwap?: (file: string) => void } = {};

/**
 * Writes beside the file, reads it back through `verify`, then swaps it in, with the file's mode;
 * the original is untouched on any failure. `original` is the text the new one was made from: when
 * the file no longer holds it, the swap would drop what another program just wrote, so nothing is
 * written (ChangedMeanwhile, for the caller to start again). The backup is the file before
 * BrowserDo first wrote it, never overwritten.
 */
async function replaceFile(file: string, text: string, backup: string, verify: (text: string) => void, original: string | undefined): Promise<void> {
  const target = await realpath(file).catch(() => file);
  const before = await stat(target).catch(() => undefined);
  if (before) {
    if (!existsSync(backup)) {
      await mkdir(path.dirname(backup), { recursive: true });
      await copyFile(target, backup);
    }
  } else {
    await mkdir(path.dirname(target), { recursive: true });
  }
  const tmp = `${target}.browserdo-${process.pid}.tmp`;
  try {
    await writeFile(tmp, text);
    if (before) await chmod(tmp, before.mode & 0o777).catch(() => {});
    verify(stripBom(await readFile(tmp, "utf8")));
    setupTestHooks.beforeSwap?.(target);
    if ((await readText(target)) !== original) throw new ChangedMeanwhile(`${file} changed while being written`);
    await rename(tmp, target);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Runs a read-change-write again when another program wrote the file meanwhile; a few times. */
async function retrying<T>(write: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await write();
    } catch (e) {
      if (!(e instanceof ChangedMeanwhile) || n >= 5) throw e;
      await new Promise((r) => setTimeout(r, 50 * n));
    }
  }
}

interface Written {
  agent: string;
  file: string;
  /** Where the entry sits: the servers object's key path, then its name. */
  path: string[];
  value: Record<string, unknown>;
  /** Set when a plain npx entry of the person's was rewritten: what remove puts back. */
  fixed?: { format: "json" | "toml"; original: { command: unknown; args: unknown }; texts: Launch };
  /** The file did not exist, so it goes when nothing else is put in it. */
  addedFile?: boolean;
  /** The servers key was added along with the entry, so it goes too when left empty. */
  addedKey?: boolean;
  /** A comma was put after the entry before it, so it goes too. */
  addedComma?: boolean;
  /** TOML only: the text appended, the blank line before it included; removed as it stands. */
  text?: string;
}

function recordFile(env: SetupEnv): string {
  return path.join(env.dataDir, "setup-written.json");
}

async function readRecords(env: SetupEnv): Promise<Written[]> {
  const entries = (await readJson(recordFile(env)))?.entries;
  return Array.isArray(entries) ? entries : [];
}

async function writeRecords(env: SetupEnv, entries: Written[]): Promise<void> {
  await mkdir(env.dataDir, { recursive: true });
  await writeFile(recordFile(env), JSON.stringify({ entries }, null, 2) + "\n");
}

function freeName(servers: unknown): string {
  const taken = isServersObject(servers) ? servers : {};
  let name = "browserdo";
  for (let i = 2; name in taken; i++) name = `browserdo-${i}`;
  return name;
}

async function addEntry(state: AgentState, env: SetupEnv, options: ConnectOptions): Promise<Written> {
  const { agent, file } = state;
  const existing = await readText(file);
  const original = existing ?? "";
  const bom = original.charCodeAt(0) === 0xfeff ? "\uFEFF" : "";
  const text = stripBom(original);
  const root = parseConfig(text, agent.format, file);
  const servers = root[agent.serversKey];
  if (servers !== undefined && !isServersObject(servers)) {
    throw new ConfigError(`${file}: "${agent.serversKey}" is not an object`);
  }
  // `mcp_servers = { ... }`: a table of ours after it would define it twice.
  if (agent.format === "toml" && servers !== undefined && !new RegExp(`^[ \\t]*\\[[ \\t]*${agent.serversKey}[ \\t]*[.\\]]`, "m").test(text)) {
    throw new ConfigError(`${file}: ${agent.serversKey} is written as one inline table`, "cannot_edit");
  }
  const name = freeName(servers);
  const value: Record<string, unknown> = {
    ...agent.entry,
    ...(options.node && options.launcher && launch(options)),
    ...(options.registry && { env: { npm_config_registry: options.registry } }),
  };
  const record: Written = { agent: agent.id, file, path: [agent.serversKey, name], value };
  if (servers === undefined && agent.format === "json") record.addedKey = true;
  if (existing === undefined) record.addedFile = true;

  let updated: string;
  if (agent.format === "toml") {
    const eol = eolOf(text);
    const sep = !text ? "" : text.endsWith("\n") ? eol : eol + eol;
    record.text = sep + tomlBlock(name, value, eol);
    updated = text + record.text;
  } else {
    const inserted = insertJson(text, [agent.serversKey], name, value);
    updated = inserted.text;
    if (inserted.addedComma) record.addedComma = true;
  }
  const backup = path.join(env.dataDir, "setup-backups", `${agent.id}-${path.basename(file)}`);
  await replaceFile(file, bom + updated, backup, (back) => {
    const written = parseConfig(back, agent.format, file)[agent.serversKey]?.[name];
    if (!sameValue(written, value)) throw new Error(`${file}: the entry did not read back as written`);
  }, existing);
  return record;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The end of the one-line TOML string, or the array, starting at `start`; -1 for anything else. */
function tomlValueEnd(text: string, start: number): number {
  let depth = 0;
  for (let p = start; p < text.length; p++) {
    const c = text[p];
    if ((c === '"' || c === "'") && text.startsWith(c.repeat(3), p)) return -1;
    if (c === '"') {
      for (p++; p < text.length && text[p] !== '"' && text[p] !== "\n"; p++) if (text[p] === "\\") p++;
      if (text[p] !== '"') return -1;
    } else if (c === "'") {
      const close = text.indexOf("'", p + 1);
      if (close < 0 || text.slice(p, close).includes("\n")) return -1;
      p = close;
    } else if (c === "#" && depth) {
      while (p < text.length && text[p] !== "\n") p++;
    } else if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (!depth && !/\s/.test(c)) return -1;
    if (!depth) return p + 1;
  }
  return -1;
}

type Launch = { command: string; args: string };

/**
 * Puts `texts` in place of the source text of the entry's command and args values, leaving the rest
 * of the file as it is, and returns what was there. Throws when they cannot be found.
 */
function swapLaunch(text: string, format: "json" | "toml", file: string, at: string[], texts: Launch) {
  const spans: { key: keyof Launch; start: number; end: number }[] = [];
  if (format === "json") {
    const tree = parseTree(text)!;
    for (const key of ["command", "args"] as const) {
      const node = findNodeAtLocation(tree, [...at, key]);
      if (!node) throw new Error(`${file}: cannot find ${key} of ${at.join(".")}`);
      spans.push({ key, start: node.offset, end: node.offset + node.length });
    }
  } else {
    // The table's own lines: from its header to the next header.
    const key = (k: string) => `(?:${escapeRe(k)}|"${escapeRe(k)}")`;
    const header = new RegExp(`^[ \\t]*\\[[ \\t]*${at.map(key).join("[ \\t]*\\.[ \\t]*")}[ \\t]*\\][^\\n]*`, "m").exec(text);
    if (!header) throw new Error(`${file}: cannot find [${at.join(".")}]`);
    const base = header.index + header[0].length;
    const next = /\n[ \t]*\[/.exec(text.slice(base));
    const scope = text.slice(base, next ? base + next.index : text.length);
    for (const k of ["command", "args"] as const) {
      const m = new RegExp(`^[ \\t]*${key(k)}[ \\t]*=[ \\t]*`, "m").exec(scope);
      const start = m ? m.index + m[0].length : -1;
      const end = start < 0 ? -1 : tomlValueEnd(scope, start);
      if (end < 0) throw new Error(`${file}: cannot find ${k} of [${at.join(".")}]`);
      spans.push({ key: k, start: base + start, end: base + end });
    }
  }
  const previous = {} as Launch;
  let updated = text;
  for (const s of spans.sort((a, b) => b.start - a.start)) {
    previous[s.key] = text.slice(s.start, s.end);
    updated = updated.slice(0, s.start) + texts[s.key] + updated.slice(s.end);
  }
  return { updated, previous };
}

/**
 * Rewrites an entry in place to run the launcher, the person's plain npx one or a lost one; every other
 * field stays. The record of an entry setup wrote or fixed before is brought up to date, for remove to
 * still know it; any other entry gets a record remove puts it back by.
 */
async function fixEntry(found: Found, agent: Agent, env: SetupEnv, options: ConnectOptions, records: Written[]): Promise<void> {
  const read = await readText(found.file);
  const original = read ?? "";
  const bom = original.charCodeAt(0) === 0xfeff ? "\uFEFF" : "";
  const text = stripBom(original);
  const current = valueAt(parseConfig(text, found.format, found.file), found.path);
  const extras = plainNpxExtras(current) ?? (usesLauncher(current, options.launcher!) ? personsArgs(current.args) : undefined);
  if (!extras) throw new Error(`${found.file}: the entry changed while being fixed`);
  const line = launch(options);
  line.args.push(...extras);
  const value = { ...current, ...line };
  // JSON strings are valid TOML basic strings too.
  const texts = { command: JSON.stringify(line.command), args: `[${line.args.map((a) => JSON.stringify(a)).join(", ")}]` };
  const { updated, previous } = swapLaunch(text, found.format, found.file, found.path, texts);
  const backup = path.join(env.dataDir, "setup-backups", `${agent.id}-${path.basename(found.file)}`);
  await replaceFile(found.file, bom + updated, backup, (back) => {
    if (!sameValue(valueAt(parseConfig(back, found.format, found.file), found.path), value)) {
      throw new Error(`${found.file}: the entry did not read back as written`);
    }
  }, original);
  // Ours only while it is still as we wrote it: the person may have replaced it with their own.
  const at = records.findIndex((r) => r.file === found.file && sameValue(r.path, found.path));
  const record = at >= 0 && sameValue(records[at].value, current) ? records[at] : undefined;
  if (at >= 0 && !record) records.splice(at, 1);
  if (record) {
    // Its TOML block is what remove looks for.
    if (record.text) for (const key of ["command", "args"] as const) record.text = record.text.replace(previous[key], texts[key]);
    record.value = value;
    return;
  }
  records.push({ agent: agent.id, file: found.file, path: found.path, value, fixed: { format: found.format, original: { command: current.command, args: current.args }, texts: previous } });
}

/**
 * Puts back the command and args that fixEntry replaced, when they are still as it wrote them;
 * the person's changes to the entry's other fields stay.
 */
async function restoreEntry(record: Written, env: SetupEnv): Promise<"removed" | "changed" | "gone"> {
  const { format, original, texts } = record.fixed!;
  const existing = await readText(record.file);
  if (existing === undefined) return "gone";
  const bom = existing.charCodeAt(0) === 0xfeff ? "\uFEFF" : "";
  const text = stripBom(existing);
  let current: any;
  try {
    current = valueAt(parseConfig(text, format, record.file), record.path);
  } catch {
    return "changed";
  }
  if (!current || typeof current !== "object") return current === undefined ? "gone" : "changed";
  if (!sameValue([current.command, current.args], [record.value.command, record.value.args])) return "changed";
  const expected = { ...current, ...original };
  const { updated } = swapLaunch(text, format, record.file, record.path, texts);
  const backup = path.join(env.dataDir, "setup-backups", `${record.agent}-${path.basename(record.file)}`);
  await replaceFile(record.file, bom + updated, backup, (back) => {
    if (!sameValue(valueAt(parseConfig(back, format, record.file), record.path), expected)) {
      throw new Error(`${record.file}: the entry did not read back as it was`);
    }
  }, existing);
  return "removed";
}

// ---- the commands

function errorOf(e: unknown, file: string) {
  if (e instanceof ConfigError) return { code: e.code, ...ERROR_TEXTS[e.code](e.message, file) };
  return { code: "write_failed", ...ERROR_TEXTS.write_failed(e instanceof Error ? e.message : String(e), file) };
}

export async function setupStatus(env: SetupEnv, options: Pick<ConnectOptions, "fixNpx" | "launcher"> = {}) {
  const { fixNpx, launcher } = options;
  const agents = [];
  let installed: string | null | undefined;
  for (const agent of AGENTS) {
    const s = await inspect(agent, env, false, launcher);
    if (!s) continue;
    const runsLauncher = launcher ? s.entries.find((e) => !e.lost && usesLauncher(e.value, launcher)) : undefined;
    const named = runsLauncher ? namedBrowser((runsLauncher.value as { args: string[] }).args) : null;
    // As the browser module finds it: App Paths on Windows, Applications on a Mac.
    if (named && installed === undefined) installed = await (await import("./embiody-browser.js")).installedExe();
    agents.push({
      id: agent.id,
      name: agent.name,
      connected: !!s.via,
      via: s.via ?? null,
      error: s.error && !s.via ? errorOf(s.error, s.file) : null,
      improvable: fixNpx && onPlainNpx(s) ? { code: "plain_npx", ...IMPROVABLE_TEXTS.plain_npx(agent.name) } : null,
      usesLauncher: !!runsLauncher,
      // The browser its launcher entry names; null for none, the installed one, or no launcher entry.
      browser: named ? describeBrowser(named, installed!) : null,
      // For an agent still running an older BrowserDo after an update.
      restartHint: RESTART_HINTS[agent.id] ?? null,
      // What this answer was read from: the browser looks again when one changes.
      files: [
        ...new Set([
          s.file,
          ...(agent.otherConfigs?.(env, false) ?? []).map((o) => o.file),
          ...(agent.packagedFiles?.(env, s.home) ?? []),
        ]),
      ],
    });
  }
  return { version: BROWSERDO_VERSION, agents };
}

export async function setupConnect(
  env: SetupEnv,
  ids: string[] | "all",
  options: ConnectOptions = {},
  installSkills: () => Promise<unknown> = () => installAgentSkills({ home: env.home, dirs: env }),
) {
  const targets = ids === "all" ? AGENTS : ids.map((id) => AGENTS.find((a) => a.id === id)!);
  const records = await readRecords(env);
  const agents = [];
  for (const agent of targets) {
    const result = { id: agent.id, name: agent.name, ok: false, error: null as unknown, restartHint: null as Text | null };
    const state = await inspect(agent, env, false, options.launcher);
    // Only in its own file: the others are never written.
    const lost = options.node ? (state?.entries ?? []).filter((e) => e.lost && e.file === state!.file) : [];
    const plain = !!options.fixNpx && !!state && onPlainNpx(state);
    // Its own launcher entries naming another browser than the one Connect was clicked in.
    const elsewhere = options.launcher
      ? (state?.entries ?? []).filter(
          (e) => e.file === state!.file && !e.lost && usesLauncher(e.value, options.launcher!) &&
            !sameBrowser(namedBrowser((e.value as { args: string[] }).args), options.browser ?? null),
        )
      : [];
    if (!state) {
      if (ids === "all") continue;
      result.error = { code: "not_installed", ...ERROR_TEXTS.not_installed(agent.name) };
    } else if (state.via && !plain && !lost.length && !elsewhere.length) {
      result.ok = true;
    } else {
      let file = state.file;
      try {
        const toFix = [...lost, ...elsewhere];
        if (toFix.length || plain) {
          for (const found of toFix.length ? toFix : state.entries) {
            file = found.file;
            await retrying(() => fixEntry(found, agent, env, options, records));
            await writeRecords(env, records);
          }
        } else {
          const added = await retrying(() => addEntry(state, env, options));
          // A record left from an entry the person since deleted would claim the new one too.
          for (let k = records.length - 1; k >= 0; k--) {
            if (records[k].file === added.file && sameValue(records[k].path, added.path)) records.splice(k, 1);
          }
          records.push(added);
          // At once, so an entry in place is never missing from the record remove goes by.
          await writeRecords(env, records);
        }
        result.ok = true;
        result.restartHint = RESTART_HINTS[agent.id];
      } catch (e) {
        result.error = errorOf(e, file);
      }
    }
    agents.push(result);
  }
  await installSkills().catch(() => {});
  return { version: BROWSERDO_VERSION, agents };
}

async function removeEntry(record: Written, env: SetupEnv): Promise<"removed" | "changed" | "gone"> {
  if (record.fixed) return restoreEntry(record, env);
  const agent = AGENTS.find((a) => a.id === record.agent);
  const original = await readText(record.file);
  if (!agent || original === undefined) return "gone";
  const bom = original.charCodeAt(0) === 0xfeff ? "\uFEFF" : "";
  const text = stripBom(original);
  let servers: any;
  try {
    servers = parseConfig(text, agent.format, record.file)[record.path[0]];
  } catch {
    return "changed";
  }
  const current = servers?.[record.path[1]];
  if (current === undefined) return "gone";
  if (!sameValue(current, record.value)) return "changed";

  let updated: string;
  if (agent.format === "toml") {
    // As written, or with its line ends changed: Codex rewrites the file with LF.
    const block = [record.text ?? "", (record.text ?? "").replace(/\r\n/g, "\n"), (record.text ?? "").replace(/\r?\n/g, "\r\n")].find(
      (b) => b && text.includes(b),
    );
    const at = block ? text.indexOf(block) : -1;
    if (!block || text.indexOf(block, at + 1) >= 0) return "changed";
    updated = text.slice(0, at) + text.slice(at + block.length);
  } else {
    // addedComma is about the level the entry went in at: the servers key's when that was added too.
    // An entry the person put before ours in a key we added ends with a comma only for ours.
    updated = removeJson(text, record.path, record.addedKey || record.addedComma);
    // The key we added goes too when nothing is left in it, not even a comment of the person's.
    if (record.addedKey && Object.keys(servers).length === 1 && emptyObject(updated, [record.path[0]])) {
      updated = removeJson(text, [record.path[0]], record.addedComma);
    }
  }
  const bare = agent.format === "json" ? updated.replace(/\s/g, "") === "{}" : !updated.trim();
  if (record.addedFile && bare) {
    await rm(record.file);
    return "removed";
  }
  const backup = path.join(env.dataDir, "setup-backups", `${agent.id}-${path.basename(record.file)}`);
  await replaceFile(record.file, bom + updated, backup, (back) => {
    if (parseConfig(back, agent.format, record.file)[record.path[0]]?.[record.path[1]] !== undefined) {
      throw new Error(`${record.file}: the entry is still there`);
    }
  }, original);
  return "removed";
}

export async function setupRemove(env: SetupEnv) {
  const removed = [];
  const kept = [];
  const left: Written[] = [];
  for (const record of await readRecords(env)) {
    const name = AGENTS.find((a) => a.id === record.agent)?.name ?? record.agent;
    const item = { id: record.agent, name, file: record.file, entry: record.path.at(-1)!, ...(record.fixed && { restored: true }) };
    try {
      const outcome = await retrying(() => removeEntry(record, env));
      if (outcome === "removed") removed.push(item);
      if (outcome === "changed") {
        kept.push({ ...item, via: "config", reason: "changed since BrowserDo wrote it" });
        left.push(record);
      }
    } catch (e) {
      kept.push({ ...item, via: "config", reason: e instanceof Error ? e.message : String(e) });
      left.push(record);
    }
  }
  // What is still connected after that, written by the person or changed by them, project-level ones included.
  for (const agent of AGENTS) {
    const s = await inspect(agent, env, true);
    if (!s || kept.some((k) => k.id === agent.id)) continue;
    const item = { id: agent.id, name: agent.name, file: s.foundIn ?? null, entry: null };
    if (s.via) kept.push({ ...item, via: s.via, reason: "not written by BrowserDo setup" });
    // It may hold one, so the skills and data stay.
    else if (s.error) kept.push({ ...item, file: s.file, via: "config", reason: s.error.message });
  }
  let cleanedUp = false;
  if (!kept.length) {
    for (const { dir: skillDir } of skillTargets(env.home, env)) {
      if (existsSync(path.join(skillDir, SKILL_MARKER))) await rm(skillDir, { recursive: true, force: true });
    }
    await rm(env.dataDir, { recursive: true, force: true });
    cleanedUp = true;
  } else {
    await writeRecords(env, left);
  }
  return { removed, kept, cleanedUp };
}

class UsageError extends Error {}

/** Takes --browser-exe, --browser-user-data-dir and --browser-profile out of `args`: all three or none. */
function takeBrowser(args: string[]): ChosenBrowser | undefined {
  const values: string[] = [];
  for (const flag of BROWSER_FLAGS) {
    const i = args.indexOf(flag);
    if (i < 0) continue;
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    values.push(value);
    args.splice(i, 2);
  }
  if (!values.length) return undefined;
  if (values.length < 3) throw new UsageError("give --browser-exe, --browser-user-data-dir and --browser-profile together");
  const [exe, userDataDir, profile] = values;
  if (!path.isAbsolute(exe) || !path.isAbsolute(userDataDir)) throw new UsageError("--browser-exe and --browser-user-data-dir need absolute paths");
  if (/[\\/]/.test(profile)) throw new UsageError("--browser-profile is a profile's folder name, as Default");
  return { exe, userDataDir, profile };
}

function parseConnectArgs(input: string[]): { ids: string[] | "all"; options: ConnectOptions } {
  const args = [...input];
  let all = false;
  const options: ConnectOptions = {};
  const browser = takeBrowser(args);
  if (browser) options.browser = browser;
  const ids: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--all") all = true;
    else if (a === "--registry") {
      const registry = args[++i];
      if (!registry || !/^https?:\/\//i.test(registry)) throw new UsageError("--registry needs an http(s) URL");
      options.registry = registry;
    } else if (a === "--launcher") {
      const file = args[++i];
      if (!file || !path.isAbsolute(file)) throw new UsageError("--launcher needs an absolute path");
      if (!existsSync(file)) throw new UsageError(`--launcher: ${file} not found`);
      options.launcher = file;
      options.node = stableNodePath();
    } else if (a === "--fix-npx") options.fixNpx = true;
    else if (a.startsWith("-")) throw new UsageError(`unknown option ${a}`);
    else if (!AGENTS.some((g) => g.id === a)) throw new UsageError(`unknown agent ${a}; known: ${AGENTS.map((g) => g.id).join(", ")}`);
    else if (!ids.includes(a)) ids.push(a);
  }
  if (all === !!ids.length) throw new UsageError("give either --all or one or more agent ids");
  if (options.fixNpx && !options.launcher) throw new UsageError("--fix-npx needs --launcher");
  return { ids: all ? "all" : ids, options };
}

/**
 * The Node to write into agents' settings. Homebrew's runs from <prefix>/Cellar/<formula>/<version>,
 * which `brew upgrade` deletes: its link <prefix>/bin/node, else <prefix>/opt/<formula>, is
 * written instead when it leads to this Node.
 */
export function stableNodePath(node = process.execPath): string {
  const cellar = /^(.+)\/Cellar\/([^/]+)\/[^/]+\/(.+)$/.exec(node);
  if (!cellar) return node;
  const [, prefix, formula, rest] = cellar;
  for (const link of [path.join(prefix, "bin", "node"), path.join(prefix, "opt", formula, rest)]) {
    try {
      if (realpathSync(link) === realpathSync(node)) return link;
    } catch {
      // No such link.
    }
  }
  return node;
}

function parseStatusArgs(input: string[]): Pick<ConnectOptions, "fixNpx" | "launcher"> {
  const args = [...input];
  // Checked but not used: status says which browser each entry names, and the browser compares.
  takeBrowser(args);
  const options: Pick<ConnectOptions, "fixNpx" | "launcher"> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--fix-npx") options.fixNpx = true;
    else if (args[i] === "--launcher") {
      // Not checked for its file: status only compares entries with it.
      const file = args[++i];
      if (!file || !path.isAbsolute(file)) throw new UsageError("--launcher needs an absolute path");
      options.launcher = file;
    } else throw new UsageError(`unknown option ${args[i]}`);
  }
  return options;
}

/** Prints the command's JSON and returns the exit code. */
export async function runSetupCommand(args: string[], env: SetupEnv = defaultEnv()): Promise<number> {
  const [command, ...rest] = args;
  try {
    let out: unknown;
    if (command === "status") {
      out = await setupStatus(env, parseStatusArgs(rest));
    } else if (command === "connect") {
      const { ids, options } = parseConnectArgs(rest);
      out = await setupConnect(env, ids, options);
    } else if (command === "remove" && !rest.length) out = await setupRemove(env);
    else {
      throw new UsageError(
        "usage: browserdo-mcp setup status [--fix-npx] [--launcher <js>] [<browser>] | " +
          "connect (--all | <id>...) [--registry <url>] [--launcher <js> [--fix-npx]] [<browser>] | remove; " +
          "<browser> is --browser-exe <exe> --browser-user-data-dir <dir> --browser-profile <name>, all three",
      );
    }
    process.stdout.write(JSON.stringify(out) + "\n");
    return 0;
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }) + "\n");
    return e instanceof UsageError ? 2 : 1;
  }
}
