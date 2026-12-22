import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The rest of the plugin is checked when it is built, by scripts/build-plugin.mjs.
test("the Claude plugin runs its own copy of the server, on its own statistics channel", () => {
  const { browserdo } = JSON.parse(readFileSync("claude/plugin/.mcp.json", "utf8")).mcpServers;
  assert.deepEqual(browserdo, {
    command: "node",
    args: ["${CLAUDE_PLUGIN_ROOT}/server/bin/browserdo.cjs"],
    env: { BROWSERDO_CHANNEL: "CLDD", BROWSERDO_SKILL_IN_PLUGIN: "1" },
  });
});
