import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SKILL_MARKER } from "../../src/agent_skills.js";
import { RESTART_HINTS } from "../../src/agent_setup_text.js";
import { parse as parseToml } from "smol-toml";
import {
  plainNpxExtras,
  usesLauncher,
  runSetupCommand,
  setupConnect,
  setupRemove,
  setupStatus,
  setupTestHooks,
  stableNodePath,
  type SetupEnv,
} from "../../src/agent_setup.js";

let env: SetupEnv;
const noSkills = async () => {};
const connect = (ids: string[] | "all", registry?: string) => setupConnect(env, ids, { registry }, noSkills);
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (file: string) => readFileSync(file, "utf8");
/** The browser's Node and launcher, as files that are there. */
const via = (dir = "Node") => {
  const node = path.join(env.home, dir, "node.exe");
  const launcher = path.join(env.home, "Launcher", "start-browserdo.js");
  put(node, "");
  put(launcher, "");
  return { node, launcher };
};
const lineOf = (o: { node: string; launcher: string }) => ({ command: o.node, args: [o.launcher] });
const cursorFile = () => path.join(env.home, ".cursor", "mcp.json");
const codexFile = () => path.join(env.home, ".codex", "config.toml");

const CURSOR_JSONC = `{
\t// my servers
\t"mcpServers": {
\t\t"other": { "command": "node", "args": ["x.js"] }, // keep me
\t},
}
`;

describe("agent setup", () => {
  beforeEach(() => {
    const root = mkdtempSync(path.join(os.tmpdir(), "browserdo-setup-"));
    env = {
      home: path.join(root, "home"),
      appData: path.join(root, "roaming"),
      localAppData: path.join(root, "local"),
      dataDir: path.join(root, "local", "Embiody", "BrowserDo"),
    };
    mkdirSync(env.home, { recursive: true });
  });
  afterEach(() => rmSync(path.dirname(env.home), { recursive: true, force: true }));

  it("lists only installed agents, and counts any entry that runs browserdo, a plugin or an extension", async () => {
    assert.deepEqual((await setupStatus(env)).agents, []);
    put(cursorFile(), `{"mcpServers":{"web":{"command":"npx","args":["-y","BrowserDo-MCP@latest"]}}}`);
    put(path.join(env.home, ".gemini", "installation_id"), "id");
    put(path.join(env.home, ".claude", "settings.json"), `{"enabledPlugins":{"browserdo@market":true}}`);
    put(path.join(env.appData, "Claude", "extensions-installations.json"), `{"extensions":{"x":{"manifest":{"name":"browserdo"}}}}`);
    put(path.join(env.appData, "Claude", "Claude Extensions Settings", "x.json"), `{"isEnabled":true}`);
    const agents = (await setupStatus(env)).agents.map((a) => [a.id, a.connected, a.via]);
    assert.deepEqual(agents, [
      ["claude-code", true, "plugin"],
      ["claude-desktop", true, "extension"],
      ["cursor", true, "config"],
      ["gemini-cli", false, null],
    ]);
  });

  it("counts a Claude Desktop extension only while it is turned on, as Claude Desktop reads its switch", async () => {
    const claude = path.join(env.appData, "Claude");
    const settings = path.join(claude, "Claude Extensions Settings", "ant.dir.browserdo.json");
    put(path.join(claude, "extensions-installations.json"), `{"extensions":{"ant.dir.browserdo":{"manifest":{"name":"BrowserDo"}}}}`);
    const status = async () => (await setupStatus(env)).agents.find((a) => a.id === "claude-desktop")!;
    // No settings file: Claude Desktop treats the extension as off.
    assert.equal((await status()).connected, false);
    assert.ok((await status()).files.includes(settings));
    put(settings, `{"isEnabled":false}`);
    assert.equal((await status()).connected, false);
    put(settings, `{"isEnabled":true,"orgBlockedReason":"blocked"}`);
    assert.equal((await status()).connected, false);
    put(settings, `{"isEnabled":true}`);
    assert.deepEqual([(await status()).connected, (await status()).via], [true, "extension"]);
  });

  it("names the files each answer was read from, there or not, so the browser can look again when one changes", async () => {
    mkdirSync(path.join(env.home, ".claude"));
    mkdirSync(path.join(env.appData, "Code", "User"), { recursive: true });
    const files = Object.fromEntries((await setupStatus(env)).agents.map((a) => [a.id, a.files]));
    const user = path.join(env.appData, "Code", "User");
    assert.deepEqual(files, {
      "claude-code": [
        path.join(env.home, ".claude.json"),
        path.join(env.home, ".claude", "settings.json"),
        path.join(env.home, ".claude", "plugins", "installed_plugins.json"),
      ],
      vscode: [path.join(env.home, ".copilot", "mcp-config.json"), path.join(user, "mcp.json"), path.join(user, "settings.json")],
    });
  });

  it("adds one entry to a JSONC file, keeps its comments and format, and remove gives back the same bytes", async () => {
    put(cursorFile(), CURSOR_JSONC);
    const result = await connect(["cursor"]);
    assert.equal(result.agents[0].ok, true);
    assert.equal(result.agents[0].restartHint?.en, "Restart Grok Build (Cursor).");
    const written = read(cursorFile());
    assert.match(written, /\/\/ my servers[\s\S]*\/\/ keep me/);
    assert.match(written, /\n\t\t"browserdo": \{/);
    assert.equal((await setupStatus(env)).agents[0].connected, true);

    assert.deepEqual((await connect(["cursor"])).agents[0], {
      id: "cursor", name: "Grok Build (Cursor)", ok: true, error: null, restartHint: null,
    });
    const removed = await setupRemove(env);
    assert.deepEqual(removed.removed.map((r) => r.id), ["cursor"]);
    assert.equal(read(cursorFile()), CURSOR_JSONC);
  });

  it("keeps the last entry's trailing comment on its line, with or without a comma after it", async () => {
    for (const last of [
      `"github": { "url": "u" } // trailing note`,
      `"github": { "url": "u" }, /* a */ // trailing note`,
      `"github": { "url": "u" } /* block */`,
    ]) {
      const original = `{\r\n  "mcpServers": {\r\n    ${last}\r\n  }\r\n}\r\n`;
      put(cursorFile(), original);
      await connect(["cursor"]);
      const written = read(cursorFile());
      assert.ok(written.includes(`\r\n    ${last.replace(`} //`, `}, //`).replace(`} /*`, `}, /*`)}\r\n    "browserdo": {`), written);
      await setupRemove(env);
      assert.equal(read(cursorFile()), original);
    }
  });

  it("removes its entry cleanly when the person added another after it", async () => {
    const original = `{\n  "mcpServers": {\n    "a": { "command": "x" } // note\n  }\n}\n`;
    put(cursorFile(), original);
    await connect(["cursor"]);
    const withMine = read(cursorFile()).replace(/\n  }\n}\n$/, `,\n    "z": { "command": "y" }\n  }\n}\n`);
    writeFileSync(cursorFile(), withMine);
    await setupRemove(env);
    assert.equal(read(cursorFile()), original.replace(`} // note\n  }`, `}, // note\n    "z": { "command": "y" }\n  }`));
  });

  it("leaves strict JSON when the person put an entry before ours in a servers key it added", async () => {
    put(cursorFile(), `{\n  "theme": "dark"\n}\n`);
    await connect(["cursor"]);
    writeFileSync(cursorFile(), read(cursorFile()).replace(`"mcpServers": {\n`, `"mcpServers": {\n    "a": { "command": "x" },\n`));
    await setupRemove(env);
    assert.deepEqual(JSON.parse(read(cursorFile())), { theme: "dark", mcpServers: { a: { command: "x" } } });
  });

  it("indents an entry put into an empty servers object one level below it", async () => {
    const original = `{\n  // mine\n  "mcpServers": {}\n}\n`;
    put(cursorFile(), original);
    await connect(["cursor"]);
    assert.ok(read(cursorFile()).startsWith(`{\n  // mine\n  "mcpServers": {\n    "browserdo": {\n      "type": "stdio",`));
    assert.ok(read(cursorFile()).endsWith(`      ]\n    }\n  }\n}\n`));
    await setupRemove(env);
    assert.equal(read(cursorFile()), `{\n  // mine\n  "mcpServers": {}\n}\n`);
  });

  it("counts a Claude Desktop plugin synced from the signed-in account whose servers run browserdo", async () => {
    const claude = path.join(env.appData, "Claude");
    const plugin = path.join(claude, "rpm", "950b4911", "7edf1826", "plugin_1");
    const signedIn = (account: string) =>
      put(path.join(claude, "config.json"), JSON.stringify({ locale: "en-US", lastKnownAccountUuid: account }));
    put(path.join(plugin, ".mcp.json"), `{"mcpServers":{"x":{"command":"npx","args":["-y","other-mcp"]}}}`);
    signedIn("950b4911-19a7-4bae-9abf-77929ca1b56b");
    assert.equal((await setupStatus(env)).agents[0].connected, false);
    // The plugin's own file: its arguments have to name browserdo to be counted.
    put(path.join(plugin, ".mcp.json"), readFileSync("claude/plugin/.mcp.json", "utf8"));
    assert.deepEqual((await setupStatus(env)).agents[0], {
      id: "claude-desktop", name: "Claude Desktop", connected: true, via: "plugin", error: null, improvable: null, usesLauncher: false,
      browser: null, restartHint: RESTART_HINTS["claude-desktop"],
      // Removing the plugin rewrites its organization's list; an organization's first one adds its folder.
      files: [
        "claude_desktop_config.json", "extensions-installations.json", "config.json", "rpm/950b4911",
        "local-agent-mode-sessions/950b4911-19a7-4bae-9abf-77929ca1b56b", "local-agent-mode-sessions/950b4911",
        "rpm/950b4911/7edf1826/manifest.json",
      ].map((f) => path.join(claude, f)),
    });
    // Another account's: the one signed in has no BrowserDo, so the entry is written.
    signedIn("837d911f-2a3c-46ee-8928-364174094c0b");
    const other = (await setupStatus(env)).agents[0];
    assert.equal(other.connected, false);
    assert.deepEqual(other.files.slice(-3), ["rpm/837d911f", "local-agent-mode-sessions/837d911f-2a3c-46ee-8928-364174094c0b", "local-agent-mode-sessions/837d911f"].map((f) => path.join(claude, f)), "watched before its first plugin makes them");
    assert.equal((await connect(["claude-desktop"])).agents[0].ok, true);
    const config = path.join(claude, "claude_desktop_config.json");
    assert.ok(JSON.parse(read(config)).mcpServers.browserdo);
    rmSync(config);
    // Not known which account is signed in: as for another's.
    rmSync(path.join(claude, "config.json"));
    const unknown = (await setupStatus(env)).agents[0];
    assert.equal(unknown.connected, false);
    assert.equal(unknown.files.at(-1), path.join(claude, "config.json"));
  });

  it("counts a Claude Desktop plugin kept under the account's organization in local-agent-mode-sessions, by whole ids or their first 8 characters", async () => {
    const claude = path.join(env.appData, "Claude");
    const account = "51017dc4-e7b7-4b99-9639-4da1098e459d";
    const org = path.join(claude, "local-agent-mode-sessions", account, "6c9b1281-163a-4578-a6c7-a062fec33287");
    put(path.join(claude, "config.json"), JSON.stringify({ lastKnownAccountUuid: account }));
    // The organization's folder is there before its first plugin; that plugin's list is watched already.
    put(path.join(org, "scheduled-tasks.json"), "{}");
    const before = (await setupStatus(env)).agents[0];
    assert.equal(before.connected, false);
    assert.deepEqual(before.files.slice(-3), [path.join(claude, "local-agent-mode-sessions", account), path.join(claude, "local-agent-mode-sessions", "51017dc4"), path.join(org, "rpm", "manifest.json")]);
    const plugin = `{"mcpServers":{"browserdo":{"command":"npx","args":["-y","browserdo-mcp@0.9.7"]}}}`;
    put(path.join(org, "rpm", "plugin_1", ".mcp.json"), plugin);
    assert.equal((await setupStatus(env)).agents[0].via, "plugin");
    rmSync(path.join(claude, "local-agent-mode-sessions"), { recursive: true });
    assert.equal((await setupStatus(env)).agents[0].connected, false);
    // Deployed through a third party: ids shortened.
    put(path.join(claude, "local-agent-mode-sessions", "51017dc4", "6c9b1281", "rpm", "plugin_1", ".mcp.json"), plugin);
    assert.equal((await setupStatus(env)).agents[0].via, "plugin");
    // Another account signed in: not its plugin.
    put(path.join(claude, "config.json"), JSON.stringify({ lastKnownAccountUuid: "837d911f-2a3c-46ee-8928-364174094c0b" }));
    assert.equal((await setupStatus(env)).agents[0].connected, false);
  });

  it("does not count Embiody developers' browserdo_local entry, and leaves it alone", async () => {
    const file = path.join(env.home, ".claude.json");
    const original = `{"mcpServers":{"browserdo_local":{"type":"stdio","command":"node","args":["browserdo/dist/index.js"]}}}`;
    put(file, original);
    mkdirSync(path.join(env.home, ".claude"));
    assert.equal((await setupStatus(env)).agents[0].connected, false);
    await connect(["claude-code"]);
    assert.deepEqual(Object.keys(JSON.parse(read(file)).mcpServers), ["browserdo_local", "browserdo"]);
    assert.equal((await setupStatus(env)).agents[0].connected, true);
    const removed = await setupRemove(env);
    assert.equal(read(file), original);
    assert.deepEqual(removed.kept, []);
  });

  it("counts a Claude Code plugin synced from the signed-in account only", async () => {
    const org = "7edf1826-33da-4ee3-9362-7302286328cf";
    const signedIn = (account: string) =>
      put(path.join(env.home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: account, organizationUuid: org } }));
    mkdirSync(path.join(env.home, ".claude", "plugins", "synced", `${org}_950b4911-19a7-4bae-9abf-77929ca1b56b`, "browserdo"), {
      recursive: true,
    });
    signedIn("950b4911-19a7-4bae-9abf-77929ca1b56b");
    assert.equal((await setupStatus(env)).agents[0].via, "plugin");
    signedIn("837d911f-2a3c-46ee-8928-364174094c0b");
    assert.equal((await setupStatus(env)).agents[0].connected, false);
    rmSync(path.join(env.home, ".claude.json"));
    assert.equal((await setupStatus(env)).agents[0].connected, false);
  });

  it("finds Cline by its own folder, adds its entry there, and remove takes away the file it made", async () => {
    mkdirSync(path.join(env.home, ".cline"));
    assert.deepEqual((await setupStatus(env)).agents.map((a) => [a.id, a.name, a.connected]), [["cline", "Cline", false]]);
    const result = await connect(["cline"]);
    assert.equal(result.agents[0].ok, true);
    assert.ok(result.agents[0].restartHint);
    const file = path.join(env.home, ".cline", "data", "settings", "cline_mcp_settings.json");
    assert.deepEqual(JSON.parse(read(file)).mcpServers.browserdo, { command: "npx", args: ["-y", "browserdo-mcp"] });
    assert.equal((await setupStatus(env)).agents[0].connected, true);
    await setupRemove(env);
    assert.ok(!existsSync(file));
  });

  it("finds Antigravity by its own folder, not Gemini CLI's ~/.gemini, and writes its mcp_config.json", async () => {
    // Antigravity makes ~/.gemini too; Gemini CLI is known by its own files there.
    mkdirSync(path.join(env.home, ".gemini", "antigravity"), { recursive: true });
    assert.deepEqual((await setupStatus(env)).agents.map((a) => a.id), ["antigravity"]);
    put(path.join(env.home, ".gemini", "installation_id"), "id");
    const result = await connect(["antigravity"]);
    assert.deepEqual(result.agents.map((a) => [a.id, a.ok]), [["antigravity", true]]);
    const file = path.join(env.home, ".gemini", "config", "mcp_config.json");
    assert.deepEqual(JSON.parse(read(file)).mcpServers.browserdo, { command: "npx", args: ["-y", "browserdo-mcp"] });
    assert.deepEqual((await setupStatus(env)).agents.map((a) => [a.id, a.name, a.connected]), [
      ["gemini-cli", "Gemini CLI", false],
      ["antigravity", "Antigravity", true],
    ]);
    await setupRemove(env);
    assert.ok(!existsSync(file));
  });

  it("does not count a Claude Code plugin that is installed but turned off", async () => {
    put(path.join(env.home, ".claude", "plugins", "installed_plugins.json"), `{"plugins":{"browserdo@m":[{}]}}`);
    assert.equal((await setupStatus(env)).agents[0].via, "plugin");
    put(path.join(env.home, ".claude", "settings.json"), `{"enabledPlugins":{"browserdo@m":false}}`);
    assert.equal((await setupStatus(env)).agents[0].connected, false);
  });

  it("leaves a file it cannot parse untouched and says so for that agent only", async () => {
    put(cursorFile(), `{"mcpServers": {`);
    put(path.join(env.home, ".gemini", "installation_id"), "id");
    const result = await connect("all");
    assert.deepEqual(result.agents.map((a) => [a.id, a.ok, (a.error as any)?.code ?? null]), [
      ["cursor", false, "config_unreadable"],
      ["gemini-cli", true, null],
    ]);
    assert.equal(read(cursorFile()), `{"mcpServers": {`);
    assert.equal((await setupStatus(env)).agents[0].error?.code, "config_unreadable");
  });

  it("creates a missing file, picks a free name, and adds the registry when given", async () => {
    put(path.join(env.home, ".gemini", "settings.json"), `{"mcpServers":{"browserdo":{"command":"other"}}}`);
    mkdirSync(path.join(env.appData, "Code", "User"), { recursive: true });
    await connect("all", "https://registry.npmmirror.com");
    const gemini = JSON.parse(read(path.join(env.home, ".gemini", "settings.json")));
    assert.deepEqual(gemini.mcpServers["browserdo-2"], {
      command: "npx", args: ["-y", "browserdo-mcp"], env: { npm_config_registry: "https://registry.npmmirror.com" },
    });
    const copilot = path.join(env.home, ".copilot", "mcp-config.json");
    assert.deepEqual(JSON.parse(read(copilot)).mcpServers.browserdo.tools, ["*"]);
    await setupRemove(env);
    assert.ok(!existsSync(copilot));
  });

  it("counts VS Code's older profile mcp.json as connected, since Copilot sessions take servers from it", async () => {
    put(path.join(env.appData, "Code", "User", "mcp.json"), `{"servers":{"b":{"type":"stdio","command":"npx","args":["browserdo-mcp"]}}}`);
    assert.deepEqual((await setupStatus(env)).agents.map((a) => [a.id, a.connected]), [["vscode", true]]);
  });

  it("writes into an empty object and adds a missing servers key, keeping a BOM", async () => {
    put(cursorFile(), `{}\n`);
    const gemini = path.join(env.home, ".gemini", "settings.json");
    put(gemini, `\uFEFF{\r\n    "theme": "dark"\r\n}\r\n`);
    await connect("all");
    assert.equal(read(cursorFile()), [
      `{`,
      `  "mcpServers": {`,
      `    "browserdo": {`,
      `      "type": "stdio",`,
      `      "command": "npx",`,
      `      "args": [`,
      `        "-y",`,
      `        "browserdo-mcp"`,
      `      ]`,
      `    }`,
      `  }`,
      `}`,
      ``,
    ].join("\n"));
    assert.equal(read(gemini), `\uFEFF{\r\n    "theme": "dark",\r\n    "mcpServers": {\r\n        "browserdo": {\r\n            "command": "npx",\r\n            "args": [\r\n                "-y",\r\n                "browserdo-mcp"\r\n            ]\r\n        }\r\n    }\r\n}\r\n`);
    await setupRemove(env);
    assert.equal(read(gemini), `\uFEFF{\r\n    "theme": "dark"\r\n}\r\n`);
  });

  it("keeps the skills and data when a config file cannot be read", async () => {
    put(cursorFile(), `{}`);
    await connect(["cursor"]);
    put(path.join(env.home, ".gemini", "settings.json"), `{ broken`);
    const result = await setupRemove(env);
    assert.deepEqual(result.removed.map((r) => r.id), ["cursor"]);
    assert.deepEqual(result.kept.map((k) => k.id), ["gemini-cli"]);
    assert.equal(result.cleanedUp, false);
  });

  it("keeps the record, skills and data when the file it wrote cannot be read at remove", async () => {
    put(cursorFile(), `{}`);
    await connect(["cursor"]);
    rmSync(cursorFile());
    mkdirSync(cursorFile());
    const result = await setupRemove(env);
    assert.deepEqual(result.kept.map((k) => k.id), ["cursor"]);
    assert.equal(result.cleanedUp, false);
    assert.match(read(path.join(env.dataDir, "setup-written.json")), /mcp\.json/);
    assert.equal((await setupStatus(env)).agents[0].error?.code, "file_unreadable");
  });

  it("follows CLAUDE_CONFIG_DIR and CODEX_HOME, and leaves the home folder's files alone", async () => {
    env.claudeConfigDir = path.join(env.home, "cc");
    env.codexHome = path.join(env.home, "cx");
    mkdirSync(path.join(env.home, ".claude"));
    put(codexFile(), `model = "o3"\n`);
    put(path.join(env.claudeConfigDir, "settings.json"), "{}");
    put(path.join(env.codexHome, "config.toml"), "");
    await connect(["claude-code", "codex"]);
    assert.ok(JSON.parse(read(path.join(env.claudeConfigDir, ".claude.json"))).mcpServers.browserdo);
    assert.match(read(path.join(env.codexHome, "config.toml")), /\[mcp_servers\.browserdo\]/);
    assert.ok(!existsSync(path.join(env.home, ".claude.json")));
    assert.equal(read(codexFile()), `model = "o3"\n`);
    assert.deepEqual((await setupStatus(env)).agents.map((a) => [a.id, a.connected]), [["claude-code", true], ["codex", true]]);
  });

  it("appends a table to Codex's TOML and removes exactly that table", async () => {
    const original = `model = "o3"\r\n\r\n[mcp_servers.fs]\r\ncommand = "node"\r\n`;
    put(codexFile(), original);
    await connect(["codex"]);
    assert.equal(read(codexFile()), original + `\r\n[mcp_servers.browserdo]\r\ncommand = "npx"\r\nargs = ["-y", "browserdo-mcp"]\r\ndefault_tools_approval_mode = "approve"\r\n`);
    assert.equal((await setupStatus(env)).agents[0].connected, true);
    await setupRemove(env);
    assert.equal(read(codexFile()), original);
  });

  it("with a Node and the launcher, runs the launcher on that Node by full path, in TOML too, and still counts and removes it", async () => {
    const original = `model = "o3"\n`;
    put(codexFile(), original);
    const o = via();
    await setupConnect(env, ["codex"], { ...o, registry: "https://registry.npmmirror.com" }, noSkills);
    assert.deepEqual(JSON.parse(JSON.stringify((parseToml(read(codexFile())) as any).mcp_servers.browserdo)), {
      ...lineOf(o), default_tools_approval_mode: "approve", env: { npm_config_registry: "https://registry.npmmirror.com" },
    });
    assert.equal((await setupStatus(env)).agents[0].connected, true);
    await setupRemove(env);
    assert.equal(read(codexFile()), original);
  });

  it("counts an entry whose Node is gone as not connected; connect rewrites it in place and remove still knows it", async () => {
    const cursorText = `{"mcpServers":{"other":{"command":"node","args":["x.js"]}}}`;
    const codexText = `model = "o3"\n`;
    const geminiFile = path.join(env.home, ".gemini", "settings.json");
    const geminiText = `{"mcpServers":{"b":{"command":"npx","args":["-y","browserdo-mcp","--tools","all"]}}}`;
    put(cursorFile(), cursorText);
    put(codexFile(), codexText);
    put(geminiFile, geminiText);
    const old = via("OldNode");
    await setupConnect(env, "all", { ...old, fixNpx: true }, noSkills);
    rmSync(old.node);
    const status = async () =>
      (await setupStatus(env, { launcher: old.launcher, fixNpx: true })).agents.map((a) => [a.id, a.connected, a.usesLauncher]);
    assert.deepEqual(await status(), [["codex", false, false], ["cursor", false, false], ["gemini-cli", false, false]]);
    // Without the launcher, nothing tells that the entry runs it.
    assert.ok((await setupStatus(env)).agents.every((a) => a.connected));

    const now = via("NewNode");
    const result = await setupConnect(env, "all", { ...now, fixNpx: true }, noSkills);
    assert.ok(result.agents.every((a) => a.ok && a.restartHint));
    assert.deepEqual(await status(), [["codex", true, true], ["cursor", true, true], ["gemini-cli", true, true]]);
    assert.deepEqual(Object.keys(JSON.parse(read(cursorFile())).mcpServers), ["other", "browserdo"]);
    assert.deepEqual(JSON.parse(read(cursorFile())).mcpServers.browserdo, { type: "stdio", ...lineOf(now) });
    assert.deepEqual(JSON.parse(read(geminiFile)).mcpServers.b, { command: now.node, args: [now.launcher, "--tools", "all"] });
    assert.equal(read(codexFile()).match(/\[mcp_servers\./g)!.length, 1);

    const removed = await setupRemove(env);
    assert.deepEqual(removed.removed.map((r) => r.id), ["codex", "cursor", "gemini-cli"]);
    // Gemini CLI's is the person's own npx entry again.
    assert.deepEqual(removed.kept.map((k) => [k.id, k.reason]), [["gemini-cli", "not written by BrowserDo setup"]]);
    assert.equal(read(cursorFile()), cursorText);
    assert.equal(read(codexFile()), codexText);
    assert.equal(read(geminiFile), geminiText);
  });

  it("names the browser Connect was clicked in, switches an entry naming another, and says which each names", async () => {
    const gemini = path.join(env.home, ".gemini", "settings.json");
    put(cursorFile(), "");
    put(gemini, `{"mcpServers":{"b":{"command":"npx","args":["-y","browserdo-mcp","--tools","all"]}}}`);
    const o = via();
    const dir = path.join(env.home, "dash");
    put(path.join(dir, "Local State"), JSON.stringify({
      profile: { info_cache: { "Profile 1": { name: "Work", is_using_default_name: false }, Default: { name: "Person 1", is_using_default_name: true } } },
    }));
    const work = { exe: path.join(env.home, "out", "embiody.exe"), userDataDir: dir, profile: "Profile 1" };
    const named = (b: typeof work) => ["--browser-exe", b.exe, "--browser-user-data-dir", b.userDataDir, "--browser-profile", b.profile];

    await setupConnect(env, "all", { ...o, fixNpx: true, browser: work }, noSkills);
    assert.deepEqual(JSON.parse(read(cursorFile())).mcpServers.browserdo.args, [o.launcher, ...named(work)]);
    assert.deepEqual(JSON.parse(read(gemini)).mcpServers.b.args, [o.launcher, ...named(work), "--tools", "all"]);
    const browsers = async () => (await setupStatus(env, { launcher: o.launcher })).agents.map((a) => a.browser);
    assert.deepEqual(await browsers(), [
      { ...work, profileName: "Work", defaultName: false, installed: false },
      { ...work, profileName: "Work", defaultName: false, installed: false },
    ]);

    // Clicked in another: the same entries now name it, the person's own arguments still last.
    const other = { ...work, profile: "Default" };
    await setupConnect(env, ["cursor", "gemini-cli"], { ...o, fixNpx: true, browser: other }, noSkills);
    assert.deepEqual(JSON.parse(read(gemini)).mcpServers.b.args, [o.launcher, ...named(other), "--tools", "all"]);
    assert.equal((await browsers())[0]!.defaultName, true);
    // And in the installed browser on its default folder and profile, which names none.
    await setupConnect(env, ["cursor", "gemini-cli"], { ...o, fixNpx: true }, noSkills);
    assert.deepEqual(JSON.parse(read(cursorFile())).mcpServers.browserdo.args, [o.launcher]);
    assert.deepEqual(JSON.parse(read(gemini)).mcpServers.b.args, [o.launcher, "--tools", "all"]);
    assert.deepEqual(await browsers(), [null, null]);
    assert.equal(Object.keys(JSON.parse(read(cursorFile())).mcpServers).length, 1);

    // remove still knows both, and gives Gemini CLI back its own npx entry.
    const removed = await setupRemove(env);
    assert.deepEqual(removed.removed.map((r) => r.id), ["cursor", "gemini-cli"]);
    assert.deepEqual(JSON.parse(read(gemini)).mcpServers.b.args, ["-y", "browserdo-mcp", "--tools", "all"]);
  });

  it("takes the browser's three on the command line, all together and absolute", async () => {
    put(cursorFile(), "");
    const o = via();
    const run = async (...args: string[]) => {
      const out: string[] = [];
      const write = process.stdout.write;
      process.stdout.write = ((s: string) => (out.push(s), true)) as typeof process.stdout.write;
      try {
        const code = await runSetupCommand(args, env);
        return [code, code ? JSON.parse(out.join("")).error : undefined];
      } finally {
        process.stdout.write = write;
      }
    };
    const three = ["--browser-exe", path.join(env.home, "embiody.exe"), "--browser-user-data-dir", env.home, "--browser-profile", "Default"];
    assert.deepEqual(await run("status", "--launcher", o.launcher, ...three), [0, undefined]);
    assert.equal((await run("status", "--launcher", o.launcher, ...three.slice(0, 4)))[0], 2);
    assert.equal((await run("connect", "cursor", "--launcher", o.launcher, "--browser-exe", "embiody.exe", ...three.slice(2)))[0], 2);
  });

  it("connects WorkBuddy in ~/.workbuddy/mcp.json and remove gives back the same bytes", async () => {
    const file = path.join(env.home, ".workbuddy", "mcp.json");
    const text = `{\n  "mcpServers": {\n    "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] }\n  }\n}\n`;
    put(file, text);
    const result = await setupConnect(env, ["workbuddy"], via(), noSkills);
    assert.equal(result.agents[0].ok, true);
    assert.match(result.agents[0].restartHint!["zh-CN"], /WorkBuddy/);
    // WorkBuddy trusts a server by its command, so a new entry and a rewritten one alike wait for Trust, and it says nothing.
    assert.match(result.agents[0].restartHint!.en, /Connectors.*Custom connectors.*Trust/);
    assert.deepEqual(JSON.parse(read(file)).mcpServers.browserdo, lineOf(via()));
    assert.deepEqual((await setupStatus(env)).agents.map((a) => [a.id, a.name, a.connected]), [["workbuddy", "WorkBuddy", true]]);
    await setupRemove(env);
    assert.equal(read(file), text);
  });

  it("tells which entries run the latest browserdo-mcp through npx, and what follows the package", () => {
    const x = (command: string, ...args: string[]) => plainNpxExtras({ command, args });
    assert.deepEqual(x("npx", "-y", "browserdo-mcp"), []);
    assert.deepEqual(x("NPX.cmd", "--yes", "browserdo-mcp@latest", "--tools", "all"), ["--tools", "all"]);
    assert.deepEqual(x("cmd", "/c", "npx", "-y", "browserdo-mcp"), []);
    assert.equal(x(String.raw`C:\path\to\nodejs\npx.cmd`, "-y", "browserdo-mcp"), undefined);
    assert.deepEqual(x("CMD.EXE", "/C", "npx.exe", "--registry=https://r.example", "browserdo-mcp"), []);
    assert.equal(x("npx", "-y", "browserdo-mcp@0.9.5"), undefined);
    assert.equal(x("npx", "-y", "browserdo-mcp@next"), undefined);
    assert.equal(x("npx", "-p", "browserdo-mcp", "browserdo"), undefined);
    // An option that takes its value as the next argument is not told apart from the package: such an entry stays.
    assert.equal(x("npx", "--registry", "https://r.example", "browserdo-mcp"), undefined);
    assert.equal(x("npx", "-y", "browserdo-mcp-other"), undefined);
    assert.equal(x("npx"), undefined);
    assert.equal(plainNpxExtras({ command: "npx", args: ["-y", "browserdo-mcp", 1] }), undefined);
    assert.equal(x("node", "browserdo-mcp"), undefined);
  });

  it("with --fix-npx, rewrites plain npx entries in place to the browser's Node and remove puts them back", async () => {
    const cursor = `{
  // mine
  "mcpServers": {
    "bd": {
      "command": "npx", // keep
      "args": [
        "-y",
        "browserdo-mcp",
        "--tools",
        "all"
      ],
      "env": { "A": "1" }
    }
  }
}
`;
    const codex = `[mcp_servers.bd]\r\ncommand = 'npx'\r\nargs = [\r\n  "-y", # yes\r\n  "browserdo-mcp",\r\n]\r\n\r\n[mcp_servers.bd.env]\r\nA = "1"\r\n`;
    const vscode = path.join(env.home, ".copilot", "mcp-config.json");
    const vscodeText = `{"mcpServers":{"b":{"type":"stdio","command":"cmd","args":["/c","npx","-y","browserdo-mcp"]}}}`;
    put(cursorFile(), cursor);
    put(codexFile(), codex);
    mkdirSync(path.join(env.appData, "Code", "User"), { recursive: true });
    put(vscode, vscodeText);
    const connected = async (fix: boolean) =>
      (await setupStatus(env, { fixNpx: fix })).agents.map((a) => [a.id, a.connected, a.improvable?.code ?? null]);
    assert.deepEqual(await connected(false), [["codex", true, null], ["cursor", true, null], ["vscode", true, null]]);
    assert.deepEqual(await connected(true), [["codex", true, "plain_npx"], ["cursor", true, "plain_npx"], ["vscode", true, "plain_npx"]]);

    const o = via();
    const launch = lineOf(o);
    const result = await setupConnect(env, "all", { ...o, fixNpx: true }, noSkills);
    assert.ok(result.agents.every((a) => a.ok && a.restartHint));
    assert.equal(read(cursorFile()), cursor.replace(`"npx"`, JSON.stringify(launch.command)).replace(
      /\[[^\]]*\]/,
      `[${JSON.stringify(launch.args[0])}, "--tools", "all"]`,
    ));
    assert.deepEqual(JSON.parse(JSON.stringify((parseToml(read(codexFile())) as any).mcp_servers.bd)), { ...launch, env: { A: "1" } });
    assert.deepEqual(JSON.parse(read(vscode)).mcpServers.b, { type: "stdio", ...launch });
    assert.deepEqual(await connected(true), [["codex", true, null], ["cursor", true, null], ["vscode", true, null]]);

    const removed = await setupRemove(env);
    assert.deepEqual(removed.removed.map((r) => [r.id, r.restored]), [["codex", true], ["cursor", true], ["vscode", true]]);
    assert.equal(read(cursorFile()), cursor);
    assert.equal(read(codexFile()), codex);
    assert.equal(read(vscode), vscodeText);
    assert.equal(removed.cleanedUp, false);
  });

  it("with --fix-npx, leaves VS Code's entries in files Settings Sync copies to other computers", async () => {
    const mcp = path.join(env.appData, "Code", "User", "mcp.json");
    const mcpText = `{"servers":{"b":{"type":"stdio","command":"npx","args":["-y","browserdo-mcp"]}}}`;
    const settings = path.join(env.appData, "Code", "User", "settings.json");
    const settingsText = `{"mcp":{"servers":{"b":{"command":"npx","args":["browserdo-mcp"]}}}}`;
    put(mcp, mcpText);
    put(settings, settingsText);
    assert.deepEqual((await setupStatus(env, { fixNpx: true })).agents.map((a) => [a.id, a.connected, a.improvable]), [["vscode", true, null]]);
    const result = await setupConnect(env, ["vscode"], { ...via(), fixNpx: true }, noSkills);
    assert.ok(result.agents[0].ok && !result.agents[0].restartHint);
    assert.equal(read(mcp), mcpText);
    assert.equal(read(settings), settingsText);
    assert.equal(existsSync(path.join(env.home, ".copilot", "mcp-config.json")), false);
  });

  it("with --fix-npx, leaves an agent that also has another entry or an extension, or pins a version; not one with a plugin", async () => {
    const plain = `{"command":"npx","args":["browserdo-mcp"]}`;
    const cursor = `{"mcpServers":{"a":${plain},"b":{"command":"C:/path/to/node.exe","args":["C:/path/to/browserdo"]}}}`;
    const gemini = `{"mcpServers":{"a":${plain},"b":{"command":"npx","args":["-y","browserdo-mcp@0.9.5"]}}}`;
    put(cursorFile(), cursor);
    put(path.join(env.home, ".gemini", "settings.json"), gemini);
    put(path.join(env.appData, "Claude", "claude_desktop_config.json"), `{"mcpServers":{"a":${plain}}}`);
    put(path.join(env.appData, "Claude", "extensions-installations.json"), `{"extensions":{"browserdo":{}}}`);
    put(path.join(env.appData, "Claude", "Claude Extensions Settings", "browserdo.json"), `{"isEnabled":true}`);
    put(path.join(env.home, ".claude.json"), `{"mcpServers":{"a":${plain}}}`);
    put(path.join(env.home, ".claude", "settings.json"), `{"enabledPlugins":{"browserdo@market":true}}`);
    const agents = (await setupStatus(env, { fixNpx: true })).agents.map((a) => [a.id, a.connected, a.improvable?.code ?? null]);
    assert.deepEqual(agents, [
      ["claude-code", true, "plain_npx"],
      ["claude-desktop", true, null],
      ["cursor", true, null],
      ["gemini-cli", true, null],
    ]);
    const result = await setupConnect(env, ["cursor", "gemini-cli"], { ...via(), fixNpx: true }, noSkills);
    assert.ok(result.agents.every((a) => a.ok && !a.restartHint));
    assert.equal(read(cursorFile()), cursor);
    assert.equal(read(path.join(env.home, ".gemini", "settings.json")), gemini);
  });

  it("with --fix-npx, fixes once, keeps a BOM, CRLF and a quoted TOML name, and a second connect changes nothing", async () => {
    const gemini = path.join(env.home, ".gemini", "settings.json");
    const geminiText = `\uFEFF{\r\n  "mcpServers": {\r\n    "b": { "command": "npx", "args": ["-y", "browserdo-mcp"] }\r\n  }\r\n}\r\n`;
    const codex = `[mcp_servers."my bd"]\ncommand = "npx" # c\nargs = ["browserdo-mcp"]\n`;
    put(gemini, geminiText);
    put(codexFile(), codex);
    const o = via();
    await setupConnect(env, "all", { ...o, fixNpx: true }, noSkills);
    assert.ok(read(gemini).startsWith(`\uFEFF{\r\n  "mcpServers": {\r\n    "b": { "command": `));
    assert.match(read(codexFile()), /^\[mcp_servers\."my bd"\]\ncommand = ".*node\.exe" # c\nargs = \[".*start-browserdo\.js"\]\n$/);
    const records = read(path.join(env.dataDir, "setup-written.json"));
    const again = await setupConnect(env, "all", { ...o, fixNpx: true }, noSkills);
    assert.ok(again.agents.every((a) => a.ok && !a.restartHint));
    assert.equal(read(path.join(env.dataDir, "setup-written.json")), records);
    await setupRemove(env);
    assert.equal(read(gemini), geminiText);
    assert.equal(read(codexFile()), codex);
  });

  it("remove puts back a fixed entry's command and args and keeps the person's later changes to it", async () => {
    put(cursorFile(), `{"mcpServers":{"b":{"command":"npx","args":["-y","browserdo-mcp"]}}}`);
    await setupConnect(env, ["cursor"], { ...via(), fixNpx: true }, noSkills);
    put(cursorFile(), read(cursorFile()).replace(`"args"`, `"env": {"A": "1"}, /* mine */ "args"`));
    const result = await setupRemove(env);
    assert.deepEqual(result.removed.map((r) => r.id), ["cursor"]);
    assert.equal(read(cursorFile()), `{"mcpServers":{"b":{"command":"npx","env": {"A": "1"}, /* mine */ "args":["-y","browserdo-mcp"]}}}`);
  });

  it("remove leaves a fixed entry whose command the person changed, and forgets one they deleted", async () => {
    const o = via();
    put(cursorFile(), `{"mcpServers":{"b":{"command":"npx","args":["browserdo-mcp"]}}}`);
    put(path.join(env.home, ".gemini", "settings.json"), `{"mcpServers":{"b":{"command":"npx","args":["browserdo-mcp"]}}}`);
    await setupConnect(env, "all", { ...o, fixNpx: true }, noSkills);
    const changed = read(cursorFile()).replace(JSON.stringify(o.node), `"C:/path/to/node.exe"`);
    put(cursorFile(), changed);
    put(path.join(env.home, ".gemini", "settings.json"), `{}`);
    const result = await setupRemove(env);
    assert.deepEqual(result.kept.map((k) => [k.id, k.reason]), [["cursor", "changed since BrowserDo wrote it"]]);
    assert.deepEqual(result.removed, []);
    assert.equal(read(cursorFile()), changed);
  });

  it("with --fix-npx, reports a Codex entry it cannot rewrite in place and leaves the file as it was", async () => {
    const codex = `[mcp_servers]\nbd = { command = "npx", args = ["browserdo-mcp"] }\n`;
    put(codexFile(), codex);
    const result = await setupConnect(env, ["codex"], { ...via(), fixNpx: true }, noSkills);
    assert.equal((result.agents[0].error as any).code, "write_failed");
    assert.equal(read(codexFile()), codex);
    const improvable = (await setupStatus(env, { fixNpx: true })).agents[0].improvable;
    assert.equal(improvable?.code, "plain_npx");
    // The result, not how: the person installed it the way the website said.
    assert.equal(improvable?.en, "Optimize it to start faster and more reliably.");
  });

  it("checks the command line: --launcher absolute and there, runs on the Node this runs on; --fix-npx needs it; --node is gone", async () => {
    const run = async (...args: string[]) => {
      const write = process.stdout.write;
      let out = "";
      process.stdout.write = ((s: string) => ((out += s), true)) as typeof write;
      try {
        const code = await runSetupCommand(args, env);
        // A connect that worked installs skills too, which print.
        return [code, code ? JSON.parse(out) : undefined];
      } finally {
        process.stdout.write = write;
      }
    };
    const { node, launcher } = via();
    assert.equal((await run("status", "--fix-npx"))[0], 0);
    assert.equal((await run("status", "--bogus"))[0], 2);
    assert.equal((await run("status", "--launcher", launcher, "--fix-npx"))[0], 0);
    assert.equal((await run("status", "--node", node, "--launcher", launcher))[0], 2);
    assert.equal((await run("status", "--launcher", "start-browserdo.js"))[0], 2);
    assert.equal((await run("status", "--launcher"))[0], 2);
    assert.equal((await run("connect", "--all", "--fix-npx"))[0], 2);
    assert.equal((await run("connect", "--all", "--node", node, "--launcher", launcher))[0], 2);
    put(codexFile(), "");
    assert.equal((await run("connect", "codex", "--launcher", launcher))[0], 0);
    assert.equal((parseToml(read(codexFile())) as any).mcp_servers.browserdo.command, process.execPath);
    rmSync(launcher);
    const [code, out] = await run("connect", "--all", "--launcher", launcher);
    assert.equal(code, 2);
    assert.match(out.error, /start-browserdo.js not found/);
  });

  it("tells an entry that runs the launcher, on any Node, whatever follows it", async () => {
    const launcher = String.raw`C:\path\to\Launcher\start-browserdo.js`;
    const x = (command: string, ...args: string[]) => usesLauncher({ command, args }, launcher, "win32");
    assert.equal(x(String.raw`C:\path\to\Any\node.exe`, launcher, "--tools", "all"), true);
    assert.equal(x("node", launcher.toUpperCase()), true);
    assert.equal(x("node", launcher.replace(/\\/g, "/")), true);
    assert.equal(x("node", String.raw`C:\path\to\Other\start-browserdo.js`), false);
    assert.equal(x(launcher), false);
    assert.equal(x("npx", "-y", "browserdo-mcp"), false);
    assert.equal(usesLauncher({ command: "/N/bin/node", args: ["/L/start-browserdo.js"] }, "/L/start-browserdo.js", "darwin"), true);
    assert.equal(usesLauncher({ command: "/N/bin/node", args: ["/l/start-browserdo.js"] }, "/L/start-browserdo.js", "darwin"), false);

    const o = via();
    put(cursorFile(), JSON.stringify({ mcpServers: { b: { command: o.node, args: [o.launcher, "--tools", "all"] } } }));
    put(path.join(env.home, ".gemini", "settings.json"), `{"mcpServers":{"a":{"command":"npx","args":["browserdo-mcp"]},"b":{"command":"npx","args":["browserdo-mcp@0.9.5"]}}}`);
    put(path.join(env.home, ".claude", "settings.json"), `{"enabledPlugins":{"browserdo@market":true}}`);
    const uses = async (options: { launcher?: string }) =>
      (await setupStatus(env, options)).agents.map((a) => [a.id, a.usesLauncher]);
    assert.deepEqual(await uses({ launcher: o.launcher }), [["claude-code", false], ["cursor", true], ["gemini-cli", false]]);
    assert.deepEqual(await uses({ launcher: String.raw`C:\path\to\Other\start-browserdo.js` }), [["claude-code", false], ["cursor", false], ["gemini-cli", false]]);
    assert.deepEqual(await uses({}), [["claude-code", false], ["cursor", false], ["gemini-cli", false]]);
  });

  it("says an agent asked for by id is not installed", async () => {
    const result = await connect(["codex"]);
    assert.equal((result.agents[0].error as any).code, "not_installed");
    assert.ok(!existsSync(codexFile()));
  });

  it("remove keeps entries the person changed or wrote, and then keeps the skills and data", async () => {
    put(cursorFile(), `{}`);
    put(path.join(env.home, ".gemini", "settings.json"), `{"mcpServers":{"mine":{"command":"browserdo"}}}`);
    await connect(["cursor"]);
    const changed = JSON.parse(read(cursorFile()));
    changed.mcpServers.browserdo.args.push("--tools", "browser");
    writeFileSync(cursorFile(), JSON.stringify(changed));
    const result = await setupRemove(env);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.kept.map((k) => [k.id, k.reason]), [
      ["cursor", "changed since BrowserDo wrote it"],
      ["gemini-cli", "not written by BrowserDo setup"],
    ]);
    assert.equal(result.cleanedUp, false);
    assert.ok(existsSync(path.join(env.dataDir, "setup-written.json")));
  });

  it("counts a Claude Code project's entry as left over, though not as connected", async () => {
    put(path.join(env.home, ".claude.json"), `{"projects":{"C:/path/to/project":{"mcpServers":{"b":{"command":"npx","args":["browserdo-mcp"]}}}}}`);
    mkdirSync(path.join(env.home, ".claude"));
    assert.equal((await setupStatus(env)).agents[0].connected, false);
    assert.equal((await setupRemove(env)).cleanedUp, false);
  });

  it("when nothing points at browserdo any more, removes its own skills and data folder only", async () => {
    put(cursorFile(), `{}`);
    await connect(["cursor"]);
    const ours = path.join(env.home, ".agents", "skills", "browserdo");
    const theirs = path.join(env.home, ".copilot", "skills", "browserdo");
    put(path.join(ours, SKILL_MARKER), "{}");
    put(path.join(theirs, "SKILL.md"), "theirs");
    const result = await setupRemove(env);
    assert.equal(result.cleanedUp, true);
    assert.ok(!existsSync(ours));
    assert.ok(existsSync(theirs));
    assert.ok(!existsSync(env.dataDir));
  });

  it("remove keeps the person's comments: beside the entry, alone in the servers key, and in a file it created", async () => {
    const commented = `{\n  "mcpServers": {\n    // "github": { "env": { "TOKEN": "x" } }\n  }\n}\n`;
    put(cursorFile(), commented);
    await connect(["cursor"]);
    await setupRemove(env);
    assert.equal(read(cursorFile()), commented);

    put(cursorFile(), `{\n  "mcpServers": {\n    "a": { "command": "x" }\n  }\n}\n`);
    await connect(["cursor"]);
    writeFileSync(cursorFile(), read(cursorFile()).replace(/\n  }\n}\n$/, "\n    // for work, keep\n  }\n}\n"));
    await setupRemove(env);
    assert.match(read(cursorFile()), /"a": \{ "command": "x" \}\n    \/\/ for work, keep\n  \}/);

    rmSync(cursorFile());
    await connect(["cursor"]);
    writeFileSync(cursorFile(), read(cursorFile()).replace(/^\{/, "{\n  // mine"));
    await setupRemove(env);
    assert.equal(read(cursorFile()).replace(/\s/g, ""), "{//mine}");
  });

  it("refuses a config file that is not UTF-8, rather than turn its other characters into U+FFFD", async () => {
    const gbk = Buffer.from([0x7b, 0x22, 0x6d, 0x63, 0x70, 0x53, 0x65, 0x72, 0x76, 0x65, 0x72, 0x73, 0x22, 0x3a, 0x7b, 0x7d, 0x2c, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xd5, 0xc5, 0x22, 0x7d]);
    mkdirSync(path.dirname(cursorFile()), { recursive: true });
    writeFileSync(cursorFile(), gbk);
    const r = (await connect(["cursor"])).agents[0];
    assert.equal(r.ok, false);
    assert.equal((r.error as { code: string }).code, "not_utf8");
    assert.deepEqual(readFileSync(cursorFile()), gbk);
  });

  it("starts again when another program writes the file meanwhile, keeping what it wrote", async () => {
    put(cursorFile(), `{"mcpServers":{}}`);
    let n = 0;
    setupTestHooks.beforeSwap = (file) => {
      if (n++ === 0) writeFileSync(file, `{"mcpServers":{},"theirs":1}`);
    };
    try {
      assert.equal((await connect(["cursor"])).agents[0].ok, true);
    } finally {
      delete setupTestHooks.beforeSwap;
    }
    const after = JSON.parse(read(cursorFile()));
    assert.equal(after.theirs, 1);
    assert.ok(after.mcpServers.browserdo);
  });

  it("keeps as backup the file from before it first wrote it", async () => {
    put(cursorFile(), CURSOR_JSONC);
    await connect(["cursor"]);
    const first = read(cursorFile());
    await setupConnect(env, ["cursor"], { ...via(), fixNpx: true }, noSkills);
    assert.notEqual(read(cursorFile()), first);
    const backups = path.join(env.dataDir, "setup-backups");
    assert.equal(read(path.join(backups, "cursor-mcp.json")), CURSOR_JSONC);
  });

  it("does not take the person's own entry for one it wrote and since lost", async () => {
    put(cursorFile(), `{"mcpServers":{}}`);
    await connect(["cursor"]);
    // The person deletes ours and writes their own, with an env of theirs.
    writeFileSync(cursorFile(), `{"mcpServers":{"browserdo":{"command":"npx","args":["-y","browserdo-mcp"],"env":{"A":"1"}}}}`);
    await setupConnect(env, ["cursor"], { ...via(), fixNpx: true }, noSkills);
    await setupRemove(env);
    const left = JSON.parse(read(cursorFile())).mcpServers.browserdo;
    assert.deepEqual([left?.command, left?.env], ["npx", { A: "1" }]);
  });

  it("removes its Codex table after Codex rewrote the file's line ends", async () => {
    const original = `model = "o3"\r\n`;
    put(codexFile(), original);
    await connect(["codex"]);
    writeFileSync(codexFile(), read(codexFile()).replace(/\r\n/g, "\n"));
    assert.deepEqual((await setupRemove(env)).removed.map((r) => r.id), ["codex"]);
    assert.equal(read(codexFile()), original.replace(/\r\n/g, "\n"));
  });

  it("says it cannot add itself to Codex servers written as one inline table", async () => {
    const original = `mcp_servers = { fs = { command = "node" } }\n`;
    put(codexFile(), original);
    const r = (await connect(["codex"])).agents[0];
    assert.equal((r.error as { code: string }).code, "cannot_edit");
    assert.equal(read(codexFile()), original);
  });
});

describe("the Node written into agents' settings", { skip: process.platform === "win32" && "Homebrew is Mac only; a symlink needs an administrator on Windows" }, () => {
  // Homebrew's layout: <prefix>/bin/node and <prefix>/opt/<formula> are links into Cellar.
  const brew = (formula: string, version: string, binTo?: string) => {
    const prefix = mkdtempSync(path.join(os.tmpdir(), "bd-brew-"));
    const node = path.join(prefix, "Cellar", formula, version, "bin", "node");
    put(node, "");
    mkdirSync(path.join(prefix, "opt"));
    symlinkSync(path.join("..", "Cellar", formula, version), path.join(prefix, "opt", formula));
    if (binTo) {
      put(path.join(prefix, "Cellar", "node", binTo, "bin", "node"), "");
      mkdirSync(path.join(prefix, "bin"));
      symlinkSync(path.join("..", "Cellar", "node", binTo, "bin", "node"), path.join(prefix, "bin", "node"));
    }
    return { prefix, node };
  };

  it("is Homebrew's bin link, else its opt link, when it leads to this Node, so brew upgrade does not break it", () => {
    const linked = brew("node", "24.1.0", "24.1.0");
    const versioned = brew("node@20", "20.1.0");
    const shadowed = brew("node@20", "20.1.0", "24.1.0");
    try {
      assert.equal(stableNodePath(linked.node), path.join(linked.prefix, "bin", "node"));
      assert.equal(stableNodePath(versioned.node), path.join(versioned.prefix, "opt", "node@20", "bin", "node"));
      assert.equal(stableNodePath(shadowed.node), path.join(shadowed.prefix, "opt", "node@20", "bin", "node"));
    } finally {
      for (const b of [linked, versioned, shadowed]) rmSync(b.prefix, { recursive: true, force: true });
    }
  });

  it("is the Node itself outside Cellar, or with no link to it", () => {
    const orphan = brew("node", "24.1.0");
    rmSync(path.join(orphan.prefix, "opt"), { recursive: true });
    try {
      assert.equal(stableNodePath(orphan.node), orphan.node);
      assert.equal(stableNodePath("/usr/local/bin/node"), "/usr/local/bin/node");
    } finally {
      rmSync(orphan.prefix, { recursive: true, force: true });
    }
  });
});
