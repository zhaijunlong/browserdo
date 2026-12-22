// Every knob written in the example config must actually be read by the code: one documented but
// missing from CONFIG_ENV_MAP does nothing, while the person who set it believes it took effect.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";

const YAML = fs.readFileSync("browserdo.config.example.yaml", "utf8");
const SRC = fs.readFileSync("src/config_file.ts", "utf8");

/**
 * Pull every `parent.child` knob out of the example YAML.
 *
 * A hand-written minimal parser: it recognises only a top-level `key:` and a two-space-indented
 * `key:`, skipping comments and array items. A YAML library is not worth it — the shape of this
 * file is ours to define, and one more dependency is one more thing to maintain.
 */
function knobs(text: string): string[] {
  const out: string[] = [];
  let top: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    let m = line.match(/^([a-zA-Z][\w]*):/);
    if (m) {
      top = m[1];
      continue;
    }
    m = line.match(/^ {2}([a-zA-Z][\w]*):/);
    if (m && top) out.push(`${top}.${m[1]}`);
  }
  return [...new Set(out)];
}

describe("how the config file and the code line up", () => {
  it("every knob in the example is registered in CONFIG_ENV_MAP", () => {
    const missing = knobs(YAML).filter((k) => !SRC.includes(`"${k}"`));
    assert.deepEqual(
      missing,
      [],
      `these knobs are in the example but the code never reads them, so configuring them does nothing:\n  ${missing.join("\n  ")}`,
    );
  });

  it("no duplicate keys in CONFIG_ENV_MAP (a duplicate silently overrides the earlier one)", () => {
    const keys = [...SRC.matchAll(/\["([\w.]+)", "EMBIODY_[\w]+"\]/g)].map(
      (m) => m[1],
    );
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    assert.deepEqual([...new Set(dup)], [], `registered twice: ${dup.join(", ")}`);
  });
});
