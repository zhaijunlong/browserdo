import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePdl } from "../helpers/pdl.js";

// The upstream markers put in front of a command, type or field must not hide it from the contract tests.
it("the pdl parser reads deprecated and experimental commands, types and fields", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pdl-"));
  try {
    const file = path.join(dir, "p.pdl");
    writeFileSync(file, [
      "experimental domain Embiody",
      "  deprecated type Old extends object",
      "    properties",
      "      deprecated optional string gone",
      "      string kept",
      "  experimental deprecated command browserOld",
      "    parameters",
      "      deprecated optional boolean showHead",
      "      string windowId",
      "    returns",
      "      deprecated string reason",
      "      optional array of Old olds",
      "  command browserNew",
      "    returns",
      "      boolean success",
      "",
    ].join("\n"));
    const pdl = parsePdl(file);
    const old = pdl.commands.get("browserOld");
    assert.equal(old?.deprecated, true);
    assert.deepEqual(old?.parameters, [
      { name: "showHead", optional: true, deprecated: true, type: "" },
      { name: "windowId", optional: false, deprecated: false, type: "" },
    ]);
    assert.deepEqual(old?.returns, [
      { name: "reason", optional: false, deprecated: true, type: "" },
      { name: "olds", optional: true, deprecated: false, type: "Old[]" },
    ]);
    assert.equal(pdl.commands.get("browserNew")?.deprecated, false);
    assert.deepEqual([...pdl.deprecatedTypes], ["Old"]);
    assert.deepEqual(pdl.types.get("Old")?.map((f) => [f.name, f.deprecated]), [["gone", true], ["kept", false]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
