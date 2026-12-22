import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserDoDataDir } from "./app_data_dir.js";
import { compareVersions } from "./browser_version.js";
import { appendDebugLog } from "./logger.js";
import { UPDATE_BY_RESTART, UPDATE_BY_SWITCHING, type UpdateHow } from "./update_how_text.js";
import { BROWSERDO_VERSION } from "./version.js";

/**
 * Whether a newer BrowserDo is out. Every way of installing looks on npm, where BrowserDo is
 * released first; the way only decides how the person gets it (updateHow): npx and the browser's
 * launcher take the latest at every start, a plugin or extension is swapped for the launcher.
 */
export type Packaging = "npm" | "plugin" | "mcpb";

export function packaging(env: NodeJS.ProcessEnv = process.env): Packaging {
  if (env.BROWSERDO_SKILL_IN_PLUGIN === "1") return "plugin";
  // Fixed in the bundle by scripts/build-mcpb.mjs.
  if (env.BROWSERDO_PACKAGING === "mcpb") return "mcpb";
  return "npm";
}

/**
 * Where to look, in tiers: the registry BrowserDo is released to, then mirrors that copy it, for
 * where it is slow or blocked (China). A tier answers with the highest version any of its sources
 * gave, once all have answered or failed; the first tier that answers decides. A mirror is never
 * ahead of the registry, only behind, so the highest of them is the freshest.
 */
export const NPM_SOURCES: readonly (readonly string[])[] = [
  ["https://registry.npmjs.org"],
  ["https://registry.npmmirror.com", "https://mirrors.cloud.tencent.com/npm", "https://repo.huaweicloud.com/repository/npm"],
];

/**
 * The registry the person set: npx passes it on, the browser's launcher (which runs BrowserDo
 * itself) does not, so the .npmrc is read too, as the launcher reads it.
 */
function ownRegistry(env: NodeJS.ProcessEnv): string | undefined {
  if (env.npm_config_registry) return env.npm_config_registry;
  let npmrc: string;
  try {
    npmrc = readFileSync(env.npm_config_userconfig || path.join(os.homedir(), ".npmrc"), "utf8");
  } catch {
    return undefined;
  }
  for (const line of npmrc.split(/\r?\n/)) {
    const m = /^\s*([^=#;\s]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1].toLowerCase() === "registry") return m[2].replace(/\$\{([^}]+)\}/g, (_, v: string) => env[v] || "") || undefined;
  }
  return undefined;
}

/**
 * That registry alone, when set: npx and the launcher install from it, so a newer version
 * elsewhere would ask for a restart that changes nothing.
 */
function sourcesFor(env: NodeJS.ProcessEnv): readonly (readonly string[])[] {
  const own = ownRegistry(env);
  return own ? [[own]] : NPM_SOURCES;
}

const FETCH_MS = 10_000;
/** How long an answer is trusted, so several sessions do not each ask; and how often a running one asks. */
const FRESH_MS = 12 * 3600_000;

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_MS), headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

function versionOf(raw: unknown): string {
  if (typeof raw !== "string" || !/^\d+(\.\d+)*$/.test(raw)) throw new Error(`no version: ${JSON.stringify(raw)}`);
  return raw;
}

/** The answer of the first tier in which any source answers: the highest version it gave. All are asked at once. */
export async function latestOf(tiers: readonly (readonly string[])[], ask: (source: string) => Promise<string>): Promise<string> {
  // Settled from the start: a mirror that fails before its tier is looked at would otherwise end the process.
  const asked = tiers.map((tier) => Promise.allSettled(tier.map(ask)));
  const errors: unknown[] = [];
  for (const tier of asked) {
    const answers = await tier;
    const versions = answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : (errors.push(a.reason), [])));
    if (versions.length) return versions.reduce((best, v) => (compareVersions(v, best) > 0 ? v : best));
  }
  throw new Error(`no source answered: ${errors.join("; ")}`);
}

/** The latest BrowserDo on npm. */
export function fetchLatest(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return latestOf(sourcesFor(env), async (r) => versionOf((await getJson(`${r.replace(/\/+$/, "")}/browserdo-mcp/latest`)).version));
}

interface Found {
  latest: string;
  checkedAt: number;
}

/** Kept per registry: one the person sets later is not answered for by another. */
function cacheKey(env: NodeJS.ProcessEnv): string {
  const own = ownRegistry(env);
  return own ? `npm ${own}` : "npm";
}

function cacheFile(): string {
  return path.join(browserDoDataDir(), "latest-browserdo.json");
}

function readCache(key: string): Found | undefined {
  try {
    const found = JSON.parse(readFileSync(cacheFile(), "utf8"))?.[key];
    return typeof found?.latest === "string" && typeof found?.checkedAt === "number" ? found : undefined;
  } catch {
    return undefined;
  }
}

function writeCache(key: string, found: Found): void {
  try {
    let all: Record<string, unknown> = {};
    try {
      all = JSON.parse(readFileSync(cacheFile(), "utf8")) ?? {};
    } catch {}
    mkdirSync(path.dirname(cacheFile()), { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify({ ...all, [key]: found }));
  } catch {}
}

let known: Found | undefined;
/** Set by startUpdateCheck: without it (in tests, say) nothing is asked. */
let asking: { env: NodeJS.ProcessEnv; fetchIt: (env: NodeJS.ProcessEnv) => Promise<string> } | undefined;
let askedAt = 0;
let recheck: ReturnType<typeof setInterval> | undefined;
const onLatest: Array<() => void> = [];
/** Least time between a check and one an unknown field starts. */
const RECHECK_MS = 10 * 60_000;

/** Called whenever a check finds a latest version other than the one known. */
export function whenLatestFound(tell: () => void): void {
  onLatest.push(tell);
}

function ask(): Promise<void> {
  const { env, fetchIt } = asking!;
  // Read at each check: the person may have set another registry since.
  const key = cacheKey(env);
  askedAt = Date.now();
  return fetchIt(env)
    .then((latest) => {
      const before = known?.latest;
      known = { latest, checkedAt: Date.now() };
      writeCache(key, known);
      if (latest !== before) for (const tell of onLatest) tell();
    })
    .catch((error) => void appendDebugLog("update_check", "no answer", { key, error: String(error) }));
}

/**
 * Read what was found last time; ask again in the background when that is old, and every 12 hours
 * while running, as an AI app may stay open for days. Nothing waits for the answer, and no answer
 * (offline, blocked) leaves the last one standing.
 */
export function startUpdateCheck(fetchIt = fetchLatest, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<void> {
  asking = { env, fetchIt };
  askedAt = 0;
  known = readCache(cacheKey(env));
  clearInterval(recheck);
  recheck = setInterval(() => void ask(), FRESH_MS);
  recheck.unref();
  return known && now - known.checkedAt < FRESH_MS ? Promise.resolve() : ask();
}

/** Ask now, however fresh the last answer: the browser sent what a matched BrowserDo would know. */
export function checkForUpdateNow(): Promise<void> {
  if (!asking || newerBrowserDo() || Date.now() - askedAt < RECHECK_MS) return Promise.resolve();
  return ask();
}

/** The latest BrowserDo, once a check has answered; may be this one. */
export function latestBrowserDo(): string | undefined {
  return known?.latest;
}

/** The newer version that is out, or undefined while none is (or it is not known). */
export function newerBrowserDo(own = BROWSERDO_VERSION): string | undefined {
  return known && compareVersions(known.latest, own) > 0 ? known.latest : undefined;
}

/** How the person gets the newer BrowserDo, for this way of installing and this AI app. */
export function updateHow(how: Packaging = packaging(), agent?: string): UpdateHow {
  return how === "npm" ? UPDATE_BY_RESTART(agent) : UPDATE_BY_SWITCHING(how, agent);
}

export function howToUpdate(how: Packaging = packaging(), agent?: string): string {
  return updateHow(how, agent).en;
}

/** The full note: in the first reply of a session, in browser_status and in the instructions. */
export function updateNote(latest: string, agent?: string): string {
  return (
    `BrowserDo ${BROWSERDO_VERSION} is out of date: ${latest} is out. A browser newer than BrowserDo can answer in ways ` +
    `it misreads. Tell the person, with how to update: ${howToUpdate(packaging(), agent)}.`
  );
}

/** The line every other reply ends with while BrowserDo is out of date. */
export function updateReminder(latest: string): string {
  return `BrowserDo ${BROWSERDO_VERSION} is out of date (${latest} is out): remind the person to update it; browser_status says how.`;
}
