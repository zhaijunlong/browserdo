import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it, mock } from "node:test";

// The answer is kept in BrowserDo's data folder, and the debug log beside it: both in a temp folder.
const home = mkdtempSync(path.join(os.tmpdir(), "browserdo-update-"));
process.env.LOCALAPPDATA = home;
process.env.HOME = home;
process.env.EMBIODY_DEBUG_LOG = path.join(home, "debug.log");
// No registry of the person's (npm run passes theirs on).
delete process.env.npm_config_registry;
const npmrc = path.join(home, ".npmrc");
process.env.npm_config_userconfig = npmrc;
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createMcpServer } = await import("../../src/server.js");
const { fetchLatest, howToUpdate, latestOf, NPM_SOURCES, newerBrowserDo, packaging, startUpdateCheck, updateHow } = await import("../../src/update_check.js");
const { unknownFields, unknownValue } = await import("../../src/unknown_values.js");
const { unknownReplyFields } = await import("../../src/protocol_fields.js");
const { BROWSERDO_VERSION } = await import("../../src/version.js");
const { browserDoDataDir } = await import("../../src/app_data_dir.js");
const answerFile = () => path.join(browserDoDataDir(), "latest-browserdo.json");
import type { CdpClient } from "../../src/cdp-client.js";

after(() => rmSync(home, { recursive: true, force: true }));

const NEWER = "99.0.0";
/** Have the check find NEWER, asking afresh. */
const findNewer = () => startUpdateCheck(async () => NEWER, Date.now() + 24 * 3600_000);

describe("a newer BrowserDo", () => {
  it("is got by restarting, or for a plugin or extension by swapping it for the browser's launcher", () => {
    assert.equal(packaging({}), "npm");
    assert.equal(packaging({ BROWSERDO_SKILL_IN_PLUGIN: "1" }), "plugin");
    assert.equal(packaging({ BROWSERDO_PACKAGING: "mcpb" }), "mcpb");
    assert.match(howToUpdate("plugin", "Claude Code"), /marketplace updates; .*uninstall the BrowserDo plugin \(\/plugin.*Uninstall\), then open chrome:\/\/dashboard#connect in Embiody and click Connect beside Claude Code/);
    assert.match(howToUpdate("plugin"), /uninstall the BrowserDo plugin, then .*Connect beside the AI app/);
    assert.match(howToUpdate("mcpb"), /remove it in Claude Desktop's Settings, Extensions, then .*Connect beside Claude Desktop/);
    assert.match(howToUpdate("npm", "Claude Desktop"), /quit Claude Desktop .*not enough/);
    assert.match(howToUpdate("npm", "Claude Code"), /\/mcp/);
    assert.match(howToUpdate("npm"), /^restart the AI app/);
  });

  it("is shown on the browser's dashboard: the latest version on connecting, even this one, and again with how to get it in its languages when a newer one is found", async () => {
    await startUpdateCheck(async () => BROWSERDO_VERSION, Date.now() + 24 * 3600_000);
    const told: Record<string, unknown>[] = [];
    const server = createMcpServer({ setClientInfo: (info: Record<string, unknown>) => told.push(info) } as unknown as CdpClient);
    const client = new Client({ name: "claude-code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    await findNewer();
    await client.close();
    assert.deepEqual(told, [
      { name: "BrowserDo", version: BROWSERDO_VERSION, latestVersion: BROWSERDO_VERSION },
      { name: "BrowserDo", version: BROWSERDO_VERSION, agentName: "Claude Code", agentVersion: "0", latestVersion: BROWSERDO_VERSION },
      { name: "BrowserDo", version: BROWSERDO_VERSION, agentName: "Claude Code", agentVersion: "0", latestVersion: NEWER, updateHow: updateHow("npm", "Claude Code") },
    ]);
    // No answer yet (offline, blocked): no latestVersion, so the browser falls back on its own.
    await startUpdateCheck(async () => { throw new Error("offline"); }, Date.now(), { npm_config_registry: "https://offline.example" });
    const offline: Record<string, unknown>[] = [];
    createMcpServer({ setClientInfo: (info: Record<string, unknown>) => offline.push(info) } as unknown as CdpClient);
    assert.deepEqual(offline, [{ name: "BrowserDo", version: BROWSERDO_VERSION }]);
    for (const how of ["npm", "plugin", "mcpb"] as const) {
      assert.deepEqual(Object.keys(updateHow(how)), ["en", "zh-CN", "zh-TW"]);
    }
  });

  it("names the business the agent runs for when its env says, and leaves out an empty one", () => {
    const told: Record<string, unknown>[] = [];
    const tell = { setClientInfo: (info: Record<string, unknown>) => told.push(info) } as unknown as CdpClient;
    try {
      process.env.BROWSERDO_BUSINESS_NAME = "Hiring";
      process.env.BROWSERDO_BUSINESS_VERSION = "1.2";
      createMcpServer(tell);
      process.env.BROWSERDO_BUSINESS_VERSION = "";
      createMcpServer(tell);
    } finally {
      delete process.env.BROWSERDO_BUSINESS_NAME;
      delete process.env.BROWSERDO_BUSINESS_VERSION;
    }
    assert.deepEqual(told.map(({ businessName, businessVersion }) => ({ businessName, businessVersion })), [
      { businessName: "Hiring", businessVersion: "1.2" },
      { businessName: "Hiring", businessVersion: undefined },
    ]);
  });

  it("is taken from the registry when it answers, without waiting for the mirrors", async () => {
    const never = new Promise<string>(() => {});
    const answer = (s: string) => (s === NPM_SOURCES[0][0] ? Promise.resolve("2.0.0") : never);
    assert.equal(await latestOf(NPM_SOURCES, answer), "2.0.0");
  });

  it("is taken from the registry though the mirrors fail before it answers, which must not end BrowserDo", async () => {
    const answer = async (s: string) => {
      if (s !== NPM_SOURCES[0][0]) throw new Error("refused");
      await new Promise((r) => setTimeout(r, 20));
      return "2.0.0";
    };
    // Left unhandled, a mirror's failure fails this test.
    assert.equal(await latestOf(NPM_SOURCES, answer), "2.0.0");
  });

  it("is taken from the mirrors when the registry gives an error or no version", async () => {
    const real = globalThis.fetch;
    let registry = () => new Response("", { status: 503 });
    globalThis.fetch = (async (url: string) =>
      url.startsWith(NPM_SOURCES[0][0]) ? registry() : new Response(JSON.stringify({ version: "2.0.0" }))) as typeof fetch;
    try {
      assert.equal(await fetchLatest({ npm_config_userconfig: path.join(home, "none") }), "2.0.0");
      registry = () => new Response(JSON.stringify({ error: "not found" }));
      assert.equal(await fetchLatest({ npm_config_userconfig: path.join(home, "none") }), "2.0.0");
    } finally {
      globalThis.fetch = real;
    }
  });

  it("with the registry blocked, as in China, is the highest a mirror has once all have answered; with none, not found", async () => {
    const real = globalThis.fetch;
    // Mirrors copy the registry at their own pace: one is behind, one blocked too.
    const answers: Record<string, string> = { "registry.npmmirror.com": "2.0.0", "mirrors.cloud.tencent.com": "2.0.1" };
    let blocked = ["npmjs.org", "huaweicloud"];
    const timeout = AbortSignal.timeout;
    // A site hangs 20 ms here, not 10 s.
    AbortSignal.timeout = () => timeout.call(AbortSignal, 20);
    const asked: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const host = new URL(url).host;
      asked.push(url);
      if (blocked.some((b) => host.includes(b)) || !(host in answers)) {
        // A blocked site hangs until the timeout rather than refusing.
        await new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("timed out"))));
      }
      return new Response(JSON.stringify({ version: answers[host] }));
    }) as typeof fetch;
    try {
      const none = { npm_config_userconfig: path.join(home, "none") };
      assert.equal(await fetchLatest(none), "2.0.1");
      blocked = ["npmjs.org", "huaweicloud", "npmmirror", "tencent"];
      await assert.rejects(fetchLatest(none));
      // A registry the person set is asked alone: npx and the launcher install from it. npx passes
      // it on; under the launcher only the .npmrc says it.
      answers["own.example"] = "1.5.0";
      answers["rc.example"] = "1.6.0";
      writeFileSync(npmrc, "; mine\nfund=false\n  Registry = https://${HOST}/npm/\n");
      asked.length = 0;
      assert.equal(await fetchLatest({ npm_config_registry: "https://own.example/", npm_config_userconfig: npmrc }), "1.5.0");
      assert.equal(await fetchLatest({ npm_config_userconfig: npmrc, HOST: "rc.example" }), "1.6.0");
      assert.deepEqual(asked, ["https://own.example/browserdo-mcp/latest", "https://rc.example/npm/browserdo-mcp/latest"]);
      // Set to nothing: as if not set.
      writeFileSync(npmrc, "registry=\n");
      blocked = [];
      answers["registry.npmjs.org"] = "2.0.2";
      assert.equal(await fetchLatest({ npm_config_userconfig: npmrc }), "2.0.2");
    } finally {
      rmSync(npmrc, { force: true });
      AbortSignal.timeout = timeout;
      globalThis.fetch = real;
    }
  });

  it("is asked for again every 12 hours while BrowserDo runs, of the registry set by then, an AI app being left open for days", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const asked: string[] = [];
      await startUpdateCheck(async () => (asked.push("npm"), BROWSERDO_VERSION), Date.now() + 24 * 3600_000);
      mock.timers.tick(12 * 3600_000);
      writeFileSync(npmrc, "registry=https://later.example\n");
      mock.timers.tick(12 * 3600_000);
      assert.equal(asked.length, 3);
      await new Promise((r) => setImmediate(r));
      const kept = JSON.parse(readFileSync(answerFile(), "utf8"));
      assert.equal(kept["npm https://later.example"]?.latest, BROWSERDO_VERSION);
    } finally {
      mock.timers.reset();
      rmSync(npmrc, { force: true });
    }
  });

  it("takes a damaged answer file, as two BrowserDos writing at once could leave, for none", async () => {
    const file = answerFile();
    writeFileSync(file, '{"npm":{"latest":"9');
    const asked: string[] = [];
    await startUpdateCheck(async () => (asked.push("npm"), NEWER), Date.now());
    assert.deepEqual(asked, ["npm"]);
    assert.equal(newerBrowserDo(), NEWER);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).npm.latest, NEWER);
  });

  it("is asked for once in 12 hours; no answer leaves the last one standing", async () => {
    const asked: string[] = [];
    const answer = (v: string) => async () => (asked.push("npm"), v);
    await startUpdateCheck(answer(NEWER), Date.now() + 24 * 3600_000);
    assert.equal(newerBrowserDo(), NEWER);
    assert.equal(JSON.parse(readFileSync(answerFile(), "utf8")).npm.latest, NEWER);

    await startUpdateCheck(answer("1.0.0"), Date.now() + 3600_000);
    assert.deepEqual(asked, ["npm"], "a fresh answer is not asked again");
    await startUpdateCheck(async () => { throw new Error("offline"); }, Date.now() + 13 * 3600_000);
    assert.equal(newerBrowserDo(), NEWER);

    await startUpdateCheck(answer(BROWSERDO_VERSION), Date.now(), { npm_config_registry: "https://own.example" });
    assert.equal(newerBrowserDo(), undefined, "the person's registry is answered for apart: it has none newer");
  });

  it("is told in full once and in browser_status, in a line in every other reply", async () => {
    await findNewer();
    const server = createMcpServer({ setClientInfo() {}, versionProblem: null, isConnected: true } as unknown as CdpClient);
    const client = new Client({ name: "claude-code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      ((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>).at(-1)!.text;
    const wait = () => call("browser_wait", { durationMs: 1 });

    assert.match(client.getInstructions() ?? "", new RegExp(`^BrowserDo ${BROWSERDO_VERSION} is out of date \\(${NEWER} is out\\)`));
    assert.match(await wait(), /is out of date: 99\.0\.0 is out\. .*Tell the person.*run \/mcp in Claude Code/);
    assert.match(await wait(), /^BrowserDo .* is out of date \(99\.0\.0 is out\): remind the person.*browser_status says how\.$/);
    assert.match(await call("browser_status"), /Tell the person, with how to update/);
    assert.match(await wait(), /remind the person/);
    await client.close();
  });

  it("is named with what the browser sent that this BrowserDo does not know", async () => {
    await findNewer();
    const server = createMcpServer({ setClientInfo() {}, browserVersion: "0.9.9.0" } as unknown as CdpClient);
    const register = server.tool.bind(server) as (...a: unknown[]) => unknown;
    register("probe", "", {}, async () => (unknownValue("loadStatus", "prerendered"), { content: [{ type: "text", text: "done" }] }));
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const text = ((await client.callTool({ name: "probe", arguments: {} })).content as Array<{ text: string }>).at(-1)!.text;
    assert.match(text, /^Embiody 0\.9\.9\.0 sent what BrowserDo .* does not know: loadStatus "prerendered"\. BrowserDo is out of date \(99\.0\.0 is out\).*check it with a snapshot.*restart t: it fetches the latest/);
    // That said how to update: the next reply only reminds.
    register("plain", "", {}, async () => ({ content: [{ type: "text", text: "done" }] }));
    const next = ((await client.callTool({ name: "plain", arguments: {} })).content as Array<{ text: string }>).at(-1)!.text;
    assert.match(next, /remind the person/);
    await client.close();
  });
});

describe("a reply field outside the pdl", () => {
  it("is found at any depth, by its path", () => {
    assert.deepEqual(unknownReplyFields("browserNavigate", { url: "u", loadTimeMs: 5, extraInfo: { humanPrompt: { outcome: "answered", why: "x" } } }), [
      "browserNavigate.loadTimeMs",
      "browserNavigate.extraInfo.humanPrompt.why",
    ]);
    assert.deepEqual(unknownReplyFields("browserGetWindowInfo", { windows: [{ windowId: "1", tabs: [{ tabId: "2", pinned: true }] }] }), [
      "browserGetWindowInfo.windows.tabs.pinned",
    ]);
    assert.deepEqual(unknownReplyFields("browserTakeSnapshot", { windows: [{ tabs: [{ tabId: "2", popups: [{ type: "bubble" }] }] }] }), []);
  });

  it("with no newer BrowserDo out, says nothing and asks at most once in 10 minutes", async () => {
    await startUpdateCheck(async () => BROWSERDO_VERSION, Date.now() + 24 * 3600_000);
    let asked = 0;
    await startUpdateCheck(async () => (asked++, BROWSERDO_VERSION));
    const server = createMcpServer({ setClientInfo() {} } as unknown as CdpClient);
    const register = server.tool.bind(server) as (...a: unknown[]) => unknown;
    register("probe", "", {}, async () => (unknownFields(["browserNavigate.loadTimeMs"]), { content: [{ type: "text", text: "done" }] }));
    const client = new Client({ name: "claude-code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    for (let i = 0; i < 2; i++) {
      const content = (await client.callTool({ name: "probe", arguments: {} })).content as Array<{ text: string }>;
      assert.deepEqual(content.map((c) => c.text), ["done"]);
    }
    assert.equal(asked, 1);
    await client.close();
  });

  it("has BrowserDo look for a newer self at once, and say so when there is one", async () => {
    // Last answered: none newer, and fresh, so only the field makes it ask.
    await startUpdateCheck(async () => BROWSERDO_VERSION, Date.now() + 24 * 3600_000);
    let asked = 0;
    await startUpdateCheck(async () => (asked++, NEWER));
    assert.equal(newerBrowserDo(), undefined);

    const server = createMcpServer({ setClientInfo() {} } as unknown as CdpClient);
    const register = server.tool.bind(server) as (...a: unknown[]) => unknown;
    register("probe", "", {}, async () => (unknownFields(["browserNavigate.loadTimeMs"]), { content: [{ type: "text", text: "done" }] }));
    const client = new Client({ name: "claude-code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async () => ((await client.callTool({ name: "probe", arguments: {} })).content as Array<{ text: string }>).at(-1)!.text;

    await call();
    assert.equal(asked, 1);
    assert.equal(newerBrowserDo(), NEWER);
    assert.match(await call(), /does not know: the fields browserNavigate\.loadTimeMs\. BrowserDo is out of date \(99\.0\.0 is out\), tell the person to update BrowserDo: run \/mcp/);
    assert.equal(asked, 1, "asked once in 10 minutes, and not again once a newer one is known");
    await client.close();
  });
});
