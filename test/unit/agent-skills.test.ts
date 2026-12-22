import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import * as yaml from "js-yaml";
import { SKILL_MARKER, installAgentSkills } from "../../src/agent_skills.js";

let home: string;
let statePath: string;
const skillDir = (agent: string) => path.join(home, agent, "skills", "browserdo");
const run = (skill = "v1", inPlugin = false) => installAgentSkills({ home, statePath, skill, inPlugin });
const read = (dir: string) => readFileSync(path.join(dir, "SKILL.md"), "utf8");

describe("agent skills", () => {
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "browserdo-skills-"));
    statePath = path.join(home, "state", "installed-skills.json");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("installs only for agents present on the computer", async () => {
    assert.deepEqual((await run()).installed, []);
    mkdirSync(path.join(home, ".cursor"));
    mkdirSync(path.join(home, ".vscode"));
    const result = await run();
    assert.deepEqual(result.installed, [skillDir(".agents"), skillDir(".copilot")]);
    assert.equal(read(skillDir(".agents")), "v1");
    assert.ok(existsSync(path.join(skillDir(".agents"), SKILL_MARKER)));
    assert.ok(!existsSync(skillDir(".claude")));
  });


  it("puts Antigravity's skill in its own skills folder", async () => {
    mkdirSync(path.join(home, ".gemini", "antigravity"), { recursive: true });
    // ~/.gemini alone is not Gemini CLI, which reads ~/.agents/skills.
    assert.deepEqual((await run()).installed, [path.join(home, ".gemini", "config", "skills", "browserdo")]);
    writeFileSync(path.join(home, ".gemini", "settings.json"), "{}");
    assert.deepEqual((await run()).installed, [skillDir(".agents")]);
  });

  it("puts Claude Code's skill in CLAUDE_CONFIG_DIR, and counts a Codex in CODEX_HOME", async () => {
    const claude = path.join(home, "cc");
    const codex = path.join(home, "cx");
    mkdirSync(claude);
    mkdirSync(codex);
    const result = await installAgentSkills({ home, statePath, skill: "v1", dirs: { claudeConfigDir: claude, codexHome: codex } });
    assert.deepEqual(result.installed, [path.join(claude, "skills", "browserdo"), skillDir(".agents")]);
  });
  it("updates its own copy when the skill changes, and leaves it alone when not", async () => {
    mkdirSync(path.join(home, ".claude"));
    await run("v1");
    assert.deepEqual((await run("v1")).updated, []);
    assert.deepEqual((await run("v2")).updated, [skillDir(".claude")]);
    assert.equal(read(skillDir(".claude")), "v2");
  });

  it("never touches a same-named skill it did not write, a broken link included", async () => {
    mkdirSync(skillDir(".claude"), { recursive: true });
    writeFileSync(path.join(skillDir(".claude"), "SKILL.md"), "theirs");
    mkdirSync(path.join(home, ".agents", "skills"), { recursive: true });
    symlinkSync(path.join(home, "gone"), skillDir(".agents"), "junction");
    const result = await run();
    assert.deepEqual(result.installed, []);
    assert.deepEqual(result.skipped.slice(0, 2).map((s) => s.dir), [skillDir(".claude"), skillDir(".agents")]);
    assert.equal(read(skillDir(".claude")), "theirs");
  });

  it("does not put back a copy the person deleted, inside the plugin or out", async () => {
    mkdirSync(path.join(home, ".claude"));
    await run();
    rmSync(skillDir(".claude"), { recursive: true });
    await run("v1", true);
    assert.deepEqual((await run("v2")).installed, []);
    assert.ok(!existsSync(skillDir(".claude")));
  });

  it("from the Claude plugin, removes only its Claude Code copy, which a run outside the plugin puts back", async () => {
    mkdirSync(path.join(home, ".claude"));
    mkdirSync(path.join(home, ".codex"));
    await run();
    const inPlugin = await run("v1", true);
    assert.deepEqual(inPlugin.removed, [skillDir(".claude")]);
    assert.ok(existsSync(skillDir(".agents")));
    assert.deepEqual((await run()).installed, [skillDir(".claude")]);
  });

  it("leaves a copy a newer BrowserDo wrote, inside the plugin or out, and takes over an older or unmarked one", async () => {
    mkdirSync(path.join(home, ".claude"));
    const marker = () => JSON.parse(readFileSync(path.join(skillDir(".claude"), SKILL_MARKER), "utf8"));
    await installAgentSkills({ home, statePath, skill: "v2", version: "0.10.0" });
    assert.equal(marker().version, "0.10.0");
    for (const inPlugin of [false, true]) {
      const result = await installAgentSkills({ home, statePath, skill: "v1", version: "0.9.8", inPlugin });
      assert.deepEqual(result.skipped[0], { dir: skillDir(".claude"), reason: "written by a newer BrowserDo" });
      assert.equal(read(skillDir(".claude")), "v2");
    }
    // No version, unreadable, older, or another writer's whatever its version.
    for (const old of ['{"installedBy":"browserdo-mcp"}', "not json", '{"installedBy":"browserdo-mcp","version":"0.9.7"}', '{"installedBy":"embiody","version":"9.9.9"}']) {
      writeFileSync(path.join(skillDir(".claude"), SKILL_MARKER), old);
      const result = await installAgentSkills({ home, statePath, skill: "v3", version: "0.9.8" });
      assert.deepEqual(result.updated, [skillDir(".claude")], old);
      assert.equal(marker().version, "0.9.8");
      writeFileSync(path.join(skillDir(".claude"), "SKILL.md"), "v2");
    }
  });

  it("takes over a copy a test build of the same version wrote, 1.0.0-e2e.2 not being newer than 1.0.0", async () => {
    mkdirSync(path.join(home, ".claude"));
    await installAgentSkills({ home, statePath, skill: "v1", version: "1.0.0-e2e.2" });
    const result = await installAgentSkills({ home, statePath, skill: "v2", version: "1.0.0" });
    assert.deepEqual(result.updated, [skillDir(".claude")]);
    assert.equal(JSON.parse(readFileSync(path.join(skillDir(".claude"), SKILL_MARKER), "utf8")).version, "1.0.0");
  });

  it("writes its version into an older marker even when the skill itself is unchanged, without counting an update", async () => {
    mkdirSync(path.join(home, ".claude"));
    await installAgentSkills({ home, statePath, skill: "v1", version: "0.9.7" });
    const result = await installAgentSkills({ home, statePath, skill: "v1", version: "0.9.8" });
    assert.deepEqual(result.updated, []);
    assert.equal(JSON.parse(readFileSync(path.join(skillDir(".claude"), SKILL_MARKER), "utf8")).version, "0.9.8");
    assert.deepEqual((await installAgentSkills({ home, statePath, skill: "v2", version: "0.9.8" })).updated, [skillDir(".claude")]);
  });

  it("goes on to the other folders when one cannot be written", async () => {
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(path.join(home, ".claude", "skills"), "a file where the folder should be");
    mkdirSync(path.join(home, ".codex"));
    const result = await run();
    assert.equal(result.skipped[0].dir, skillDir(".claude"));
    assert.deepEqual(result.installed, [skillDir(".agents")]);
  });
});

// Claude Code reads a frontmatter that strict YAML rejects; the `skills` command then skips the skill.
it("the skill's frontmatter is strict YAML with a name and a description", () => {
  const frontmatter = readFileSync("claude/plugin/skills/browserdo/SKILL.md", "utf8").split("---")[1];
  const meta = yaml.load(frontmatter) as { name: string; description: string };
  assert.equal(meta.name, "browserdo");
  assert.equal(typeof meta.description, "string");
});
