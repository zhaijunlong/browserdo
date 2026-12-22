import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

// Read once when config.ts loads: keep the debug log and the browser's record out of the real ones.
const dir = path.join(os.tmpdir(), "browserdo-test", `record-${process.pid}`);
const file = path.join(dir, "installation.json");
process.env.EMBIODY_DEBUG_LOG = path.join(dir, "debug.log");
process.env.EMBIODY_INSTALLATION_FILE = file;
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createMcpServer } = await import("../../src/server.js");
const { DECLINED_FIELD, answerReinstall, onReinstall, readInstallation, reinstallApproved } = await import(
  "../../src/install_record.js"
);
const { getInstallStatus, installProgress, onInstallRecheck, setInstallStatus } = await import("../../src/install_status.js");
import type { CdpClient } from "../../src/cdp-client.js";

const app = path.join(dir, "embiody.exe");
const put = (record: unknown, raw = JSON.stringify(record)) => writeFileSync(file, raw);
const record = () => JSON.parse(readFileSync(file, "utf8"));

/** After the person removes the browser, BrowserDo asks before installing it again. */
describe("the browser's installation record", () => {
  beforeEach(() => {
    mkdirSync(dir, { recursive: true });
    // Not this computer's registry: it may have the browser.
    onInstallRecheck(async () => {});
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    setInstallStatus({ phase: "idle" });
  });

  it("tells never installed, present and removed apart", async () => {
    assert.deepEqual(await readInstallation(), { state: "never" });
    put(null, "{not json");
    assert.deepEqual(await readInstallation(), { state: "never" });
    put({ version: "1" });
    assert.deepEqual(await readInstallation(), { state: "never" });
    put({ app, version: "1" });
    assert.deepEqual(await readInstallation(), { state: "removed", app, declined: false });
    put({ app, [DECLINED_FIELD]: "2026-12-03T00:00:00Z" });
    assert.deepEqual(await readInstallation(), { state: "removed", app, declined: true });
    writeFileSync(app, "");
    put(null, "\uFEFF" + JSON.stringify({ app, [DECLINED_FIELD]: "x" }));
    assert.deepEqual(await readInstallation(), { state: "present", app });
  });

  it("on a Mac takes an Embiody.app found elsewhere by its bundle id before calling it removed", async () => {
    const gone = path.join(dir, "Embiody.app");
    const moved = "/Applications/Embiody 2.app";
    put({ app: gone, version: "0.9.8.0" });
    let asked: unknown;
    const find = async (options: unknown) => ((asked = options), moved);
    assert.deepEqual(await readInstallation(file, find), { state: "present", app: moved });
    assert.deepEqual(asked, { minVersion: "0.9.8.0" });
    // Written by a browser from before the record had a version: any version will do.
    put({ app: gone });
    await readInstallation(file, find);
    assert.deepEqual(asked, { minVersion: undefined });
    assert.deepEqual(await readInstallation(file, async () => null), { state: "removed", app: gone, declined: false });
    // Windows' record names embiody.exe: nothing to look for.
    put({ app });
    assert.deepEqual(await readInstallation(file, async () => moved), { state: "removed", app, declined: false });
  });

  it("asks before installing again, and every tool says so", async () => {
    setInstallStatus({ phase: "removed", app });
    assert.match(installProgress()!, /uninstalled .*was at .*embiody\.exe.*Ask the person.*install: true.*install: false/);
    const server = createMcpServer({ setClientInfo() {} } as unknown as CdpClient);
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    const reply = await call("browser_get_window_info");
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, /Ask the person.*Nothing was done/);

    put({ app, other: 1, [DECLINED_FIELD]: "x" });
    let installs = 0;
    onReinstall(() => installs++);
    const yes = await call("browser_status", { install: true });
    assert.match(yes.content[0].text, /^Installing the Embiody browser again/);
    assert.equal(installs, 1);
    assert.equal(reinstallApproved(), true);
    assert.deepEqual(record(), { app, other: 1 });
    assert.equal(getInstallStatus().phase, "checking");
    // Asked nothing now: the answer changes nothing.
    setInstallStatus({ phase: "idle" });
    assert.equal(await answerReinstall(false), null);
    assert.equal(installs, 1);
    await client.close();
  });

  it("on no, records it, keeps the browser's fields, takes itself out of the agents and stops asking", async () => {
    put({ app, version: "1", lastStart: "t" });
    setInstallStatus({ phase: "removed", app });
    let removes = 0;
    const remove = async () => {
      removes++;
      return {
        removed: [{ name: "Cursor" }, { name: "Cursor" }, { name: "Codex" }],
        kept: [{ name: "Claude Code", file: null, via: "plugin" }, { name: "Gemini CLI", file: "settings.json", via: "config" }],
      };
    };
    const text = (await answerReinstall(false, { remove }))!;
    assert.match(text, /^Noted: BrowserDo will not install the Embiody browser again/);
    assert.match(text, /took itself out of Cursor, Codex\./);
    assert.match(text, /left for them to remove: Claude Code \(plugin\), Gemini CLI \(settings\.json\)\./);
    assert.deepEqual(Object.keys(record()), ["app", "version", "lastStart", DECLINED_FIELD]);
    assert.equal(getInstallStatus().phase, "declined");
    assert.match(installProgress()!, /chose not to install it again.*install: true/);
    // Asked again: the same answer, nothing removed twice.
    assert.equal(await answerReinstall(false, { remove }), installProgress());
    assert.equal(removes, 1);
    assert.deepEqual(await readInstallation(), { state: "removed", app, declined: true });
  });

  it("after a failed install, install: true tries again at once; false changes nothing", async () => {
    let installs = 0;
    setInstallStatus({ phase: "failed", error: "fetch failed: ECONNRESET" });
    assert.equal(await answerReinstall(false, { install: () => installs++ }), null);
    assert.match((await answerReinstall(true, { install: () => installs++ }))!, /^Trying to install the Embiody browser again/);
    assert.equal(installs, 1);
    assert.equal(getInstallStatus().phase, "checking");
    setInstallStatus({ phase: "idle" });
  });

  it("on no, still records it when taking itself out fails", async () => {
    put({ app });
    setInstallStatus({ phase: "removed", app });
    const text = (await answerReinstall(false, { remove: async () => { throw new Error("disk full"); } }))!;
    assert.match(text, /could not take itself out of the agents' settings: disk full/);
    assert.deepEqual(await readInstallation(), { state: "removed", app, declined: true });
  });
});
