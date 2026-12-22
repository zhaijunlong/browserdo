import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { renderWithLinks, type LineInfo } from "../../src/annotated_content.js";
import { findElement } from "../../src/batch_conditions.js";

/**
 * find against snapshots of real pages: every name a snapshot shows on a numbered element must
 * lead find to that element, by itself or with nth. The snapshots are of sites signed in to and
 * stay out of the repository: EMBIODY_SNAPSHOT_CORPUS names the folders holding them (separated
 * as PATH is), searched for .json files with an annotatedContent anywhere in them.
 */

const dirs = (process.env.EMBIODY_SNAPSHOT_CORPUS ?? "").split(path.delimiter).filter(Boolean);

function* jsonFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) yield* jsonFiles(p);
    else if (name.endsWith(".json")) yield p;
  }
}

/** Every annotatedContent in a saved file: a JSON string of a tree, or the tree itself. */
function* contents(v: unknown): Generator<string> {
  if (typeof v === "string") {
    if (v.startsWith("{") && v.includes('"children"')) yield v;
  } else if (Array.isArray(v)) {
    for (const x of v) yield* contents(x);
  } else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.viewport && o.children) yield JSON.stringify(o);
    else for (const x of Object.values(o)) yield* contents(x);
  }
}

/** A LABEL's field, or an element inside the one wanted: clicking it clicks the same place. */
function samePlace(lines: LineInfo[], want: number, got: number): boolean {
  const w = lines.findIndex((l) => l.emsn === want);
  if (w < 0) return false;
  if (lines[w].clickTarget === got) return true;
  const g = lines.findIndex((l) => l.emsn === got);
  let end = w + 1;
  while (end < lines.length && lines[end].depth > lines[w].depth) end++;
  return g > w && g < end;
}

describe("find on snapshots of real pages", { skip: dirs.length ? false : "EMBIODY_SNAPSHOT_CORPUS not set" }, () => {
  it("every name shown on a numbered element leads find to it", () => {
    const seen = new Set<string>();
    const missed: string[] = [];
    let names = 0;
    for (const dir of dirs) {
      for (const file of jsonFiles(dir)) {
        let saved: unknown;
        try {
          saved = JSON.parse(readFileSync(file, "utf8"));
        } catch {
          continue;
        }
        for (const ac of contents(saved)) {
          if (seen.has(ac)) continue;
          seen.add(ac);
          const { lines } = renderWithLinks(ac);
          const asks = lines.flatMap((l) => [
            ...(l.kind === "element" ? l.words.map((text) => ({ emsn: l.emsn!, text })) : []),
            ...l.links.map((k) => ({ emsn: k.emsn, text: k.words })),
          ]);
          for (const { emsn, text: raw } of asks) {
            const text = raw.replace(/\s+/g, " ").trim();
            if (!text || text.length > 80) continue;
            names++;
            const reaches = (r: ReturnType<typeof findElement>) => "emsn" in r && (r.emsn === emsn || samePlace(lines, emsn, r.emsn));
            const got = findElement(lines, { text });
            const many = "error" in got ? /^(\d+) elements show/.exec(got.error) : null;
            const ok = reaches(got) || (many && Array.from({ length: Number(many[1]) }, (_, k) => k + 1).some((nth) => reaches(findElement(lines, { text, nth }))));
            if (!ok) missed.push(`${path.basename(file)}: ${emsn} by "${text}": ${"emsn" in got ? `got ${got.shown}` : got.error.split("\n")[0]}`);
          }
        }
      }
    }
    assert.ok(names > 0, `no snapshots found in ${dirs.join(", ")}`);
    assert.deepEqual(missed.slice(0, 20), [], `${missed.length} of ${names} names do not lead find to their element`);
  });
});
