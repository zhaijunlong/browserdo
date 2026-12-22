import { renderWithLinks, type LineInfo } from "./annotated_content.js";

/**
 * What browser_wait and browser_batch decide by plain rules, on rendered snapshots: whether a
 * text is on the page, which element shows a text, and which lines changed between two shots.
 */

/** Lower case, white space squashed: how page text and a sought text are compared. */
function norm(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

// Scripts written without spaces between words: a word may start or end anywhere in them.
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORDISH = /[\p{L}\p{N}\p{M}_]/u;

/** Whether a word ends here: no letter or digit runs on across it, unless the script has no spaces. */
function edge(outside: string | undefined, inside: string): boolean {
  return outside === undefined || !WORDISH.test(outside) || !WORDISH.test(inside) || NO_SPACES.test(outside) || NO_SPACES.test(inside);
}

/** Whether hay shows want as whole words: "OK" is not in "Book now", nor "3 results" in "13 results". */
function shows(hay: string, want: string): boolean {
  const h = norm(hay);
  if (!want) return false;
  const first = String.fromCodePoint(want.codePointAt(0)!);
  const last = [...want].at(-1)!;
  for (let i = h.indexOf(want); i >= 0; i = h.indexOf(want, i + 1)) {
    const before = i > 0 ? [...h.slice(Math.max(0, i - 2), i)].at(-1) : undefined;
    const after = h.slice(i + want.length).codePointAt(0);
    if (edge(before, first) && edge(after === undefined ? undefined : String.fromCodePoint(after), last)) return true;
  }
  return false;
}

/** What each line of a snapshot shows; [] when it will not parse. */
export function shownLines(annotatedContent: unknown): LineInfo[] {
  return renderWithLinks(annotatedContent).lines;
}

/** Its words, name, hint and value; not the value of a field being typed in, which is only what was typed. */
function said(l: LineInfo): string[] {
  return l.value !== undefined && !l.typing ? [...l.words, l.value] : l.words;
}

/**
 * Whether the page shows text as whole words, in its words, names, hints and values. Not in our
 * tags and marks ("Button", "unchecked"), a SELECT's other options, or the field being typed in:
 * text typed while waiting for suggestions is not the suggestion.
 */
export function pageHasText(annotatedContent: unknown, text: string): boolean {
  return shows(shownLines(annotatedContent).flatMap(said).join("\n"), norm(text));
}

export interface Find {
  text: string;
  tag?: string;
  nth?: number;
}

type Candidate = { emsn: number; line: number; depth: number; inline: boolean; shown: string; exact: boolean; target?: number; tag: string };

/** The numbered element, or the disabled control, unnumbered line i is inside, past no pane or dialog; undefined when none. */
function ownerOf(lines: LineInfo[], i: number): number | undefined {
  let depth = lines[i].depth;
  for (let k = i - 1; depth > 0 && k >= 0; k--) {
    if (lines[k].depth >= depth) continue;
    depth = lines[k].depth;
    if (lines[k].pane) return undefined;
    if (lines[k].kind === "element" || lines[k].disabled) return k;
  }
  return undefined;
}

/** Where the lines inside line k end. */
function endOf(lines: LineInfo[], k: number): number {
  let e = k + 1;
  while (e < lines.length && lines[e].depth > lines[k].depth) e++;
  return e;
}

const SHOWN_MAX = 160;
const cut = (s: string): string => (s.length > SHOWN_MAX ? `${s.slice(0, SHOWN_MAX)}…` : s);

/**
 * The number of the element showing find.text as whole words (its words, name, hint or value) in
 * a snapshot, and its line. A name on an unnumbered line inside it (an icon button's) counts as
 * its own, unless it holds other numbered elements too or the line is a disabled control or in one: the
 * name is then of no element a click can reach. The innermost one wins: a list item's line also
 * carries its link's words. Where some show exactly the text and others more, the exact ones are
 * kept. Several left without nth is an error listing them, not a guess.
 */
export function findElement(lines: LineInfo[], find: Find): { emsn: number; shown: string } | { error: string } {
  const want = norm(find.text);
  const tag = find.tag?.toUpperCase();
  const tagOk = (t: string | undefined) => !tag || (t ?? "").split(":")[0] === tag;
  const all: Candidate[] = [];
  const unreachable: string[] = [];
  const greyed: string[] = [];
  lines.forEach((l, i) => {
    const words = said(l);
    if (words.some((w) => shows(w, want))) {
      const exact = words.some((w) => norm(w) === want);
      if (l.kind === "element") {
        if (tagOk(l.tag)) all.push({ emsn: l.emsn!, line: i, depth: l.depth, inline: false, shown: l.line, exact, target: l.clickTarget, tag: l.tag ?? "" });
      } else if (l.disabled) {
        greyed.push(cut(l.line));
      } else if (l.kind === "named") {
        const at = ownerOf(lines, i);
        if (at !== undefined) {
          const o = lines[at];
          if (o.kind !== "element") {
            greyed.push(cut(o.line));
            return;
          }
          const holds = lines.slice(at + 1, endOf(lines, at)).some((x) => x.kind === "element");
          if (holds) unreachable.push(`${cut(l.line)} (inside ${o.emsn} ${o.tag}, which holds other elements too)`);
          else if (tagOk(o.tag)) all.push({ emsn: o.emsn!, line: i, depth: l.depth, inline: false, shown: `${cut(o.line)} (in it: ${l.line})`, exact, tag: o.tag ?? "" });
        }
      }
    }
    for (const k of l.links) {
      if (tagOk("A") && shows(k.words, want)) {
        all.push({ emsn: k.emsn, line: i, depth: l.depth + 1, inline: true, shown: `${k.emsn} A "${k.words}" (in: ${cut(l.line)})`, exact: norm(k.words) === want, tag: "A" });
      }
    }
  });
  // An element containing another match is dropped for it, unless only it matches whole; its own name lines are not another match.
  const innermost = all.filter(
    (c) =>
      c.inline ||
      !all.some(
        (o) => o.emsn !== c.emsn && (o.exact || !c.exact) && (o.line === c.line ? o.inline : o.line > c.line && o.line < endOf(lines, c.line)),
      ),
  );
  // One element, however many of its lines show the text; a LABEL and the control it clicks are one.
  const emsns = new Set(innermost.map((c) => c.emsn));
  const inner = [...emsns]
    .map((emsn) => {
      const same = innermost.filter((c) => c.emsn === emsn);
      return same.find((c) => c.exact) ?? same[0];
    })
    .filter((c) => !(c.tag === "LABEL" && c.target !== undefined && emsns.has(c.target)));
  const exact = inner.filter((c) => c.exact);
  const found = exact.length ? exact : inner;
  const what = `"${find.text}"${tag ? ` with tag ${tag}` : ""}`;
  if (!found.length) {
    const select = lines.find((l) => l.options?.some((o) => norm(o) === want));
    if (select) {
      return { error: `${what} is an option of ${select.emsn} ${select.tag}, not an element: set it with browser_input_text (emsn ${select.emsn}, text "${find.text}")` };
    }
    if (greyed.length) {
      return { error: `${what} is greyed out, so it has no number and a click does nothing: ${greyed.slice(0, 3).join("; ")}. The page may need something else done first` };
    }
    if (unreachable.length) {
      return { error: `${what} has no number a click can reach: ${unreachable.slice(0, 3).join("; ")}. Look at the snapshot (includeImage) and click the element itself, or its position` };
    }
    return { error: `no numbered element shows ${what}` };
  }
  if (find.nth !== undefined) {
    if (find.nth > found.length) return { error: `nth ${find.nth}, but only ${found.length} element(s) show ${what}` };
    const c = found[find.nth - 1];
    return { emsn: c.emsn, shown: cut(c.shown) };
  }
  if (found.length === 1) return { emsn: found[0].emsn, shown: cut(found[0].shown) };
  const listed = found.slice(0, 8).map((c, i) => `${i + 1}) ${cut(c.shown)}`);
  if (found.length > 8) listed.push(`... ${found.length - 8} more`);
  return { error: `${found.length} elements show ${what}; give nth (1 to ${found.length}) or a tag:\n${listed.join("\n")}` };
}

const depthOf = (l: string): number => /^\t*/.exec(l)![0].length;

/**
 * The lines of after not in before ("+"), with the unchanged lines they sit inside (" ") so the
 * Tab indents still say where they are, then the lines of before gone from after ("-"). Lines
 * are compared whole but for the offscreen and covered marks, which a scroll alone changes: an element keeps
 * its number across the shots of a page, so a line is the same element saying the same thing.
 */
export function changedLines(before: string, after: string): { text: string; added: number; gone: number } {
  const left = new Map<string, number>();
  const take = (l: string) => {
    const n = left.get(unmarked(l)) ?? 0;
    if (n > 0) left.set(unmarked(l), n - 1);
    return n > 0;
  };
  for (const l of linesOf(before)) left.set(unmarked(l), (left.get(unmarked(l)) ?? 0) + 1);
  const lines = linesOf(after);
  const added = lines.map((l) => !take(l));
  const shown = new Set<number>();
  lines.forEach((l, i) => {
    if (!added[i]) return;
    shown.add(i);
    // The lines it sits inside: the nearest one less indented, and so on up.
    for (let d = depthOf(l), k = i - 1; d > 0 && k >= 0; k--) {
      if (depthOf(lines[k]) < d) {
        shown.add(k);
        d = depthOf(lines[k]);
      }
    }
  });
  const out = [...shown].sort((a, b) => a - b).map((i) => `${added[i] ? "+" : " "} ${lines[i]}`);
  const gone = linesOf(before).filter(take);
  out.push(...gone.map((l) => `- ${l}`));
  return { text: out.join("\n"), added: added.filter(Boolean).length, gone: gone.length };
}

/** An empty page renders as "", which has no lines. */
function linesOf(rendered: string): string[] {
  return rendered ? rendered.split("\n") : [];
}

function unmarked(line: string): string {
  return line.replace(/(?: (?:partly )?offscreen)?(?: (?:partly )?covered)?$/, "");
}

/** The lines of a snapshot that were on the screen: all but those marked offscreen, which only a snapshot reading around the screen has. */
export function onScreen(rendered: string): string {
  return rendered.split("\n").filter((l) => !/(?<!partly) offscreen$/.test(l)).join("\n");
}
