import assert from "node:assert/strict";
import { describe, it, afterEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfigFile } from "../../src/config_file.js";

/**
 * Environment variables beat the config file.
 *
 * This one fails silently, which is why it gets a test of its own. When an MCP client
 * (Claude Code, Codex, ...) starts us, the only things it can reliably control are the env
 * and args of the process it spawns — it cannot touch our config file. If a file could
 * override the env, the shared browserdo.config.yaml would replace what the client supplied, and nothing on the client side would look wrong.
 *
 * The other direction matters too: a setting the env does not supply must still come from
 * the file, or the config file stops working altogether.
 */

const VARS = [
  "EMBIODY_EXE_PATH",
  "EMBIODY_USER_DATA_DIR",
  "EMBIODY_CONFIG",
  "BROWSERDO_TEST_SET",
] as const;

const tempDirs: string[] = [];

function writeConfig(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "browserdo-cfg-"));
  tempDirs.push(dir);
  const file = path.join(dir, "browserdo.config.yaml");
  fs.writeFileSync(file, body, "utf8");
  return file;
}

describe("config file vs environment variables", () => {
  const saved = new Map<string, string | undefined>();
  for (const v of VARS) saved.set(v, process.env[v]);

  afterEach(() => {
    for (const v of VARS) {
      const original = saved.get(v);
      if (original === undefined) delete process.env[v];
      else process.env[v] = original;
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("keeps a value the env set, and fills in one it did not", () => {
    const file = writeConfig(
      ["browser:", "  exePath: exe-from-file", "  userDataDir: dir-from-file", ""].join(
        "\n",
      ),
    );

    process.env.EMBIODY_EXE_PATH = "exe-from-mcp-client";
    delete process.env.EMBIODY_USER_DATA_DIR;

    loadConfigFile(file);

    assert.equal(
      process.env.EMBIODY_EXE_PATH,
      "exe-from-mcp-client",
      "what the client passed through env was overridden by the config file",
    );
    assert.equal(
      process.env.EMBIODY_USER_DATA_DIR,
      "dir-from-file",
      "a setting the env did not supply should come from the config file",
    );
  });

  it("treats an empty string as set, so the file cannot revive a value", () => {
    // Deliberately clearing something is a real intent, and
    // must not be undone by a default sitting in the config file.
    const file = writeConfig(["browser:", "  exePath: exe-from-file", ""].join("\n"));

    process.env.EMBIODY_EXE_PATH = "";
    loadConfigFile(file);

    assert.equal(process.env.EMBIODY_EXE_PATH, "");
  });

  it("the --config path beats EMBIODY_CONFIG", () => {
    process.env.EMBIODY_CONFIG = writeConfig(["browser:", "  userDataDir: dir-from-env-path", ""].join("\n"));
    const named = writeConfig(["browser:", "  userDataDir: dir-from-flag", ""].join("\n"));
    delete process.env.EMBIODY_USER_DATA_DIR;

    loadConfigFile(named);

    assert.equal(process.env.EMBIODY_USER_DATA_DIR, "dir-from-flag");
  });

  it("a named config file missing or unreadable is an error, not the person's own browser", () => {
    delete process.env.EMBIODY_CONFIG;
    const missing = path.join(os.tmpdir(), "browserdo-no-such-config.yaml");
    assert.match(loadConfigFile(missing) ?? "", /config file .*browserdo-no-such-config\.yaml does not exist/);
    const bad = writeConfig("browser: [unclosed\n");
    assert.match(loadConfigFile(bad) ?? "", /could not be read/);
    assert.equal(loadConfigFile(writeConfig("browser:\n  userDataDir: x\n")), undefined);
  });

  it("reads the shared file in BrowserDo's own folder, not one in the working directory", () => {
    delete process.env.EMBIODY_CONFIG;
    delete process.env.EMBIODY_USER_DATA_DIR;
    const shared = path.dirname(writeConfig("browser:\n  userDataDir: dir-from-shared\n"));
    const cwd = path.dirname(writeConfig("browser:\n  userDataDir: dir-from-cwd\n"));
    const before = process.cwd();
    process.chdir(cwd);
    try {
      assert.equal(loadConfigFile(undefined, shared), undefined);
      assert.equal(process.env.EMBIODY_USER_DATA_DIR, "dir-from-shared");
      delete process.env.EMBIODY_USER_DATA_DIR;
      // With no shared file, the one in the working directory is still not read.
      assert.equal(loadConfigFile(undefined, path.join(shared, "none")), undefined);
      assert.equal(process.env.EMBIODY_USER_DATA_DIR, undefined);
    } finally {
      process.chdir(before);
    }
  });

  it("a broken shared file stops BrowserDo rather than being passed over", () => {
    delete process.env.EMBIODY_CONFIG;
    const dir = path.dirname(writeConfig("browser: [unclosed\n"));
    assert.match(loadConfigFile(undefined, dir) ?? "", /could not be read/);
  });

  it("a key left empty in the file sets nothing, rather than the text \"null\"", () => {
    const file = writeConfig(["browser:", "  userDataDir:", ""].join("\n"));
    delete process.env.EMBIODY_USER_DATA_DIR;

    loadConfigFile(file);

    assert.equal(process.env.EMBIODY_USER_DATA_DIR, undefined);
  });

  it("expands %VAR% from the environment, an unset one to nothing", () => {
    process.env.BROWSERDO_TEST_SET = "abc";
    delete process.env.BROWSERDO_TEST_UNSET;
    const file = writeConfig(["browser:", "  userDataDir: '%BROWSERDO_TEST_SET%-d-%BROWSERDO_TEST_UNSET%'", ""].join("\n"));
    delete process.env.EMBIODY_USER_DATA_DIR;

    loadConfigFile(file);

    assert.equal(process.env.EMBIODY_USER_DATA_DIR, "abc-d-");
  });
});

describe("index.ts, before it loads the config file", () => {
  it("imports nothing that reads config.ts, which takes the environment as it is when imported", () => {
    // A static import of such a module (once update_check.ts, through logger.ts) has config.ts read
    // the environment before the file fills it in, and every setting in the file is ignored.
    // Run from .test-out/test/unit.
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src");
    const loaded = new Set<string>();
    const load = (file: string) => {
      if (loaded.has(file)) return;
      loaded.add(file);
      const text = fs.readFileSync(path.join(src, file), "utf8");
      for (const m of text.matchAll(/^import\s[^;]*?from\s+"\.\/([\w./-]+)\.js"/gm)) load(`${m[1]}.ts`);
    };
    load("index.ts");
    assert.ok(loaded.has("config_file.ts"), "the walk should see index.ts's own imports");
    assert.ok(!loaded.has("config.ts"), `statically imported: ${[...loaded].join(", ")}`);
  });
});
