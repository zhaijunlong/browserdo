import fs from "node:fs";
import path from "node:path";

/**
 * Parse embiody_protocol.pdl — the protocol itself is the contract, so the tests read it
 * directly rather than copying it into the tests. A copy would keep the tests green after the
 * protocol changed, which tests nothing.
 */

export interface PdlField {
  name: string;
  optional: boolean;
  deprecated: boolean;
  /** A declared type's name, "[]" after it for an array of them; "" for string, number and the like. */
  type: string;
}

export interface PdlCommand {
  name: string;
  deprecated: boolean;
  parameters: PdlField[];
  returns: PdlField[];
}

export interface Pdl {
  commands: Map<string, PdlCommand>;
  /** The field table of each `type Foo extends object` (TabInfo, KeyPress, SnapshotTabTarget, ...). */
  types: Map<string, PdlField[]>;
  deprecatedTypes: Set<string>;
  path: string;
}

const DEFAULT_PDL_PATHS = [
  process.env.EMBIODY_PDL_PATH,
  // The browser checkout next to this repository, when the tests run from the package folder.
  path.resolve(
    process.cwd(),
    "../../../embiody/src/chrome/browser/devtools/embiody_protocol.pdl",
  ),
].filter((p): p is string => typeof p === "string" && p.length > 0);

/** The pdl path when found, null when not (the contract tests then skip the whole group rather than failing falsely). */
export function findPdl(): string | null {
  return DEFAULT_PDL_PATHS.find((p) => fs.existsSync(p)) ?? null;
}

// The upstream markers come first, in this order: `experimental deprecated optional`.
const FIELD_RE = /^(\s+)(?:experimental )?(deprecated )?(optional )?(array of )?(\w+) (\w+)\s*$/;

function field(m: RegExpMatchArray): PdlField {
  const named = /^[A-Z]/.test(m[5]) ? `${m[5]}${m[4] ? "[]" : ""}` : "";
  return { name: m[6], optional: !!m[3], deprecated: !!m[2], type: named };
}

export function parsePdl(pdlPath: string): Pdl {
  const text = fs.readFileSync(pdlPath, "utf8");
  const commands = new Map<string, PdlCommand>();
  const types = new Map<string, PdlField[]>();
  const deprecatedTypes = new Set<string>();

  let mode: "command" | "type" | null = null;
  let command: PdlCommand | null = null;
  let typeFields: PdlField[] | null = null;
  let section: "parameters" | "returns" | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    // `#` starts a comment in the pdl, and our own markers (//-x) live in comments too; strip
    // trailing comments as well, or a line like `string windowId    # ...` will not match.
    const line = rawLine.replace(/\s*#.*$/, "");
    if (!line.trim()) continue;

    let m = line.match(/^  (?:experimental )?(deprecated )?command (\w+)/);
    if (m) {
      command = { name: m[2], deprecated: !!m[1], parameters: [], returns: [] };
      commands.set(m[2], command);
      mode = "command";
      section = null;
      continue;
    }
    m = line.match(/^  (?:experimental )?(deprecated )?type (\w+) extends/);
    if (m) {
      typeFields = [];
      types.set(m[2], typeFields);
      if (m[1]) deprecatedTypes.add(m[2]);
      mode = "type";
      section = null;
      continue;
    }
    if (/^  (?:experimental )?(?:deprecated )?event \w+/.test(line)) {
      mode = null;
      continue;
    }

    if (mode === "command") {
      if (/^    parameters\s*$/.test(line)) { section = "parameters"; continue; }
      if (/^    returns\s*$/.test(line)) { section = "returns"; continue; }
      if (!section) continue;
      m = line.match(FIELD_RE);
      if (m && m[1].length === 6) {
        command![section].push(field(m));
      }
      continue;
    }

    if (mode === "type") {
      if (/^    properties\s*$/.test(line)) continue;
      m = line.match(FIELD_RE);
      if (m && m[1].length === 6) {
        typeFields!.push(field(m));
      }
    }
  }

  return { commands, types, deprecatedTypes, path: pdlPath };
}

export function names(fields: PdlField[]): string[] {
  return fields.map((f) => f.name);
}

export function requiredNames(fields: PdlField[]): string[] {
  return fields.filter((f) => !f.optional).map((f) => f.name);
}
