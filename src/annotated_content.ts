// Render the kernel's annotatedContent (a JSON tree) into the flat text the model reads.
//
// Why here and not in the browser: the JSON is the contract, the flat text is a rendering for
// one consumer. Rendering belongs to the consumer, or our diagnostic tools lose the structured
// form and every format tweak waits on a browser release.
//
// Why at all: measured over 1711 snapshots it saves 88% (a flight list page goes from 10239 to
// 995 tokens), and reasoning grows superlinearly with the prompt, so the cut pays twice.
//
// Format (bracketed parts appear only when present):
//     <emsn> <TAG>[:type] [name] "text" ="value" formats ... hint "grey text" checked/unchecked disabled readonly/aria-readonly
//     \t<emsn> <TAG>...        one Tab = inside the element on the line above
//     · [name] "text"          no number: read-only
//     <emsn> DIV:switch [name] checked   a switch, checkbox or radio, or what has a checked state, with its role when the tag does not say what it is
//     · DIV:switch [name] checked disabled   a greyed-out control, its role likewise
//     · "read the [article](#12) here"   a link in a sentence keeps its place, numbered as Markdown writes a link
//     <emsn> DIV scrollable: 537px more below   a pane that scrolls on its own
//     ... offscreen / partly offscreen         long snapshot only: not (fully) in the image
//     ... covered / partly covered             (some of) the words lie under a bar, button or dialog that stays put as the page scrolls
//     · "text in a closed DETAILS" collapsed   not on screen until the DETAILS is opened
//     <emsn> SELECT ="now" options "a" "b"     a closed dropdown's choices, or a text field's suggestions, for browserInputText
//     ... modal / hover-only / also dblclick, drag / not loaded yet   marks from the kernel (F0)
//     ... selected / current date              the chosen option or day; aria-current (today in a calendar)
//     picker opened by 12:                     after the page: an open date, time, colour or list picker, its items a Tab in
//
// Page text is quoted and numbers are not. A calendar is the worst case — `112 SPAN "16"` is
// number 112 showing date 16 — and both are one- or two-digit integers, so without the quotes a
// model looking for "16" grabs the wrong line. The number stays a bare integer because it goes
// into params.emsn verbatim.
//
// Indentation is Tab, not spaces: a line already separates its fields with spaces, and one
// character must not do both jobs.

/** One text run of an entry (pdl: "A text run"). */
interface RawTextRun {
  text?: unknown;
  /** [x, y, width, height] in DIP, with the viewport's top-left as the origin. */
  bbox?: unknown;
  repeat_group?: unknown;
  /**
   * `"cut"` the page's style cut it short, `"off_window"` it runs past the window; both carry
   * full_text. `"unseen"`: what a closed DETAILS holds, no bbox. `"covered"`: under something
   * pinned to the viewport (a fixed bar, a stuck sticky, a dialog); its bbox is where a click hits the cover.
   */
  visibility?: unknown;
  /**
   * This run's words with the hidden ones beside it: the last run takes what is hidden after, the
   * first what is hidden before.
   */
  full_text?: unknown;
  /** Text the browser wrote itself: `css_content` (::before/::after). */
  generated?: unknown;
}

/**
 * One entry of annotatedContent (pdl: "An element"). Its fields sit beside `children`. The kinds
 * of entry are told apart in this order:
 *
 *   has `node_name`          -> a page element
 *   no, but has `bbox`       -> a region (a grouping saying "these belong together")
 *   neither                  -> plain wrapping
 *
 * WARNING **the test must read `node_name`, not "are there any fields"**: a region does have
 * fields (it carries `bbox`), so testing for field presence treats regions as elements and
 * emits a bare line for every region.
 *
 * WARNING **`emsn` only ever sits on an entry**, never on a text run (the pdl gives runs none), so
 * `text_runs[].emsn` is not read here. If the kernel ever numbered text runs, the symptom would
 * be those targets becoming unclickable inside text — a shape that once accounted for 39%.
 */
export interface RawNode {
  /** [x, y, width, height]. See readingOrder — arrival order is document order, so we must still sort ourselves. */
  bbox?: unknown;
  emsn?: unknown;
  /** The DOM nodeName: an upper-case tag name, or `#text`. Without this field it is not a page element. */
  node_name?: unknown;
  /** The ARIA role, as the kernel works it out ("link", "paragraph"). */
  role?: unknown;
  /** The accessible name. When present it says something the entry's own text does not. */
  label?: unknown;
  /** INPUT only: `text` / `password` / `radio` / `checkbox` and so on. */
  type?: unknown;
  /** Present on every element that has a checked state. **No key = this element has no checked state**, not "unchecked". */
  checked?: unknown;
  /** Only ever true. */
  disabled?: unknown;
  /** true: a read-only field, typing is refused and a click often opens the page's own picker. "declared": only aria-readonly says so, typing still goes in. */
  readonly?: unknown;
  /**
   * What the control is currently showing. Control entries have no text_runs; the text in the box
   * lives only here. In the focused one it carries the kernel's caret mark ‸ and selection marks
   * ⟦ ⟧, with ¤ before the page's own such characters; it is passed on as it is.
   */
  value?: unknown;
  /** The grey hint of an empty field: its value is "" or the caret mark alone. */
  placeholder?: unknown;
  /** On an editable area: its styled parts, `{text | from+to, style[], occurrence?, href?}`. */
  formats?: unknown;
  repeat_group?: unknown;
  /**
   * Present only on an entry that scrolls: content size and current offset, in the
   * same units as bbox. A scroller always carries an emsn, even when it is not clickable —
   * the kernel issues numbers to scrollers for exactly this.
   */
  scroll_width?: unknown;
  scroll_height?: unknown;
  scroll_x?: unknown;
  scroll_y?: unknown;
  /**
   * Long snapshot only: `"no"` = not visible, `"partial"` = partly visible. Absent =
   * fully visible. It also covers being clipped by a pane's window, which comparing the bbox
   * with the viewport cannot tell.
   */
  shown?: unknown;
  /**
   * With returnHref: the absolute address of the link this entry is in. Written once
   * per link: an entry without one inside a link inherits its nearest ancestor's.
   */
  href?: unknown;
  /**
   * F0: true on a modal dialog. Opened by showModal(), the page outside it has no emsn until it
   * closes; it is also set where the page only says so (aria-modal, an alertdialog).
   */
  modal?: unknown;
  /** F0, on a closed SELECT, or a text field's suggestions (datalist): every option's text, in order. */
  options?: unknown;
  /** F0: `"declared"`, `"listener"` or `"hover"` (maybe not clickable); absent = sure. */
  certainty?: unknown;
  /**
   * F0 (b492e02e66): what else it answers, each mapped to the emsn whose listener handles it (its
   * own, an enclosing one, or null when that one has no emsn). "click" appears only when an
   * enclosing element handles it.
   */
  actions?: unknown;
  /** On a slider or spinbutton, or a box standing for one: [min, max]. */
  range?: unknown;
  /** F0, on an IFRAME: its content did not come back. */
  unread?: unknown;
  /** On a LABEL: the emsn of the control it clicks. */
  click_target?: unknown;
  /** The chosen option or day, or what the page marks aria-selected: true. */
  selected?: unknown;
  /** The page's aria-current ("date" on today in a calendar, "page", true). */
  current?: unknown;
  text_runs?: RawTextRun[];
  children?: RawNode[];
}

function hrefOf(n: RawNode): string | undefined {
  return typeof n?.href === "string" && n.href ? n.href : undefined;
}

/** One link of `current_scroll_chain`: what a scroll from the pointer's spot moves, innermost first. */
interface RawChainLink {
  emsn?: unknown;
  /** `"page"` on the document itself — identify it by this, not by emsn. */
  node_name?: unknown;
  up?: unknown;
  down?: unknown;
  left?: unknown;
  right?: unknown;
}

/** The top level of annotatedContent: the tree root plus the page-wide fields. */
interface RawRoot extends RawNode {
  page?: { width?: unknown; height?: unknown };
  viewport?: { width?: unknown; height?: unknown; scroll_x?: unknown; scroll_y?: unknown };
  /** What was read, in viewport coordinates: the screen, or a long snapshot's region cut to what is there. */
  content_bbox?: unknown;
  current_scroll_chain?: RawChainLink[];
  /** Where the next key goes (pdl: focus). */
  focus?: unknown;
  /** An open picker (a date, time, colour or list control's small window): its items, as the page's. */
  picker?: RawNode & { opener_emsn?: unknown };
}

/**
 * What one rendered line shows, for finding by text (batch_conditions.ts): the page's own
 * words, never our tags and marks, so a page cannot pass for them nor they for page text.
 */
export interface LineInfo {
  /** Tab indent: how many numbered elements it sits in. Not capped: a cap puts what is inside beside it. */
  depth: number;
  /** element: a numbered line. named: no number, but a name, value, hint or state. text: words only. */
  kind: "element" | "named" | "text";
  /** The line as rendered, indent aside. */
  line: string;
  tag?: string;
  emsn?: number;
  /** Its words, name and hint. */
  words: string[];
  value?: string;
  /** The value carries the caret: the field being typed in. */
  typing?: boolean;
  /** Links in its sentence. */
  links: { emsn: number; words: string }[];
  options?: string[];
  /** On a LABEL: the control a click on it reaches. */
  clickTarget?: number;
  disabled?: boolean;
  /** A scroll pane or a dialog: what it holds is not part of it. */
  pane?: boolean;
}

/**
 * A node's children. **Arrays only, and objects only.**
 *
 * This tree comes out of JSON.parse and its shape is not ours to guarantee. If `children` is
 * some other type, or the array holds a null, iterating straight over it is a TypeError — and
 * this renderer's whole stance is that sending the model something verbose beats letting one
 * malformed spot blind the whole snapshot.
 */
function childrenOf(node: RawNode): RawNode[] {
  return Array.isArray(node?.children)
    ? node.children.filter((c): c is RawNode => !!c && typeof c === "object")
    : [];
}

/** One bbox: DIP, viewport origin, the same coordinate system as the annotated image. */
export type Box = { x: number; y: number; w: number; h: number };

/** Take [x, y, w, h] out of a bbox; undefined when the shape is wrong. */
function readBbox(v: unknown): Box | undefined {
  if (!Array.isArray(v) || v.length < 4) return undefined;
  const [x, y, w, h] = v.map(Number);
  if (![x, y, w, h].every(Number.isFinite)) return undefined;
  return { x, y, w, h };
}

/**
 * A node's **effective position**: its own bbox, or the union of its descendants' when it has
 * none.
 *
 * Pure container nodes carry no bbox — 431 of 2848 child nodes in one run — and readingOrder
 * abandons a whole batch the moment one position is missing, which left 147 of 413 sibling
 * sequences (36%) unsorted. Containers are the only nodes missing a bbox. With the union in
 * place that dropped to 0 of 146.
 *
 * **Do not trust a node's own box when it cannot hold its descendants.** Since September 2026 regions
 * (bbox, no node_name) also carry a bbox, but measurably on a DPR=2 screen regions use device
 * pixels while elements use CSS pixels — only 5-8% of 873 region boxes could contain their own
 * descendants, median width ratio 2.07. A quarter of sibling groups mix the two, so sorting each
 * by its own box puts those groups in the wrong order.
 *
 * The test is whether the descendant union's centre falls inside the node's own box. This is a
 * general self-consistency check, not a DPR patch: once the kernel fixes the units it starts
 * trusting the box again with no change here.
 */
function effectiveBox(node: RawNode, cache: Map<RawNode, unknown>): unknown {
  if (cache.has(node)) return cache.get(node);
  let union: Box | undefined;
  for (const child of childrenOf(node)) {
    const cb = readBbox(effectiveBox(child, cache));
    if (!cb) continue;
    union = union
      ? {
          x: Math.min(union.x, cb.x),
          y: Math.min(union.y, cb.y),
          w: Math.max(union.x + union.w, cb.x + cb.w) - Math.min(union.x, cb.x),
          h: Math.max(union.y + union.h, cb.y + cb.h) - Math.min(union.y, cb.y),
        }
      : cb;
  }
  const own = readBbox(node.bbox);
  const trustOwn =
    own &&
    (!union ||
      (union.x + union.w / 2 >= own.x &&
        union.x + union.w / 2 <= own.x + own.w &&
        union.y + union.h / 2 >= own.y &&
        union.y + union.h / 2 <= own.y + own.h));
  const box = trustOwn ? own : (union ?? own);
  const out = box ? [box.x, box.y, box.w, box.h] : undefined;
  cache.set(node, out);
  return out;
}

/**
 * A node's effective position, parsed into `{x,y,w,h}`.
 *
 * Exported for diagnostic code (the measurement scripts, the corpus regression): they measure "the
 * lines the model sees", so they must use the renderer's position rule. Four separate copies of
 * this once existed and three had dropped the self-consistency check above, which let the
 * measurements drift away from production.
 */
export function effectiveBoxOf(
  node: RawNode,
  cache: Map<RawNode, unknown>,
): Box | undefined {
  return readBbox(effectiveBox(node, cache));
}

/** A node's children in reading order. Shared by both traversals, so neither can miss one. */
function kids(node: RawNode, cache: Map<RawNode, unknown>): RawNode[] {
  // A PDF page's items come in the document's reading order, as its words do (see piecesOf).
  if (node.node_name === "PDF-PAGE") return [...childrenOf(node)];
  return readingOrder(childrenOf(node), (c) => effectiveBox(c, cache));
}

/**
 * Reorder siblings into the order a person reads them.
 *
 * **Why we sort at all** (rewritten 2026-09-10, when the kernel started issuing emsn in document order): arrival order is document
 * order, and document order is not reading order. In `reading_order_probe.html` four cells are
 * `A B C D` in the document and `C D A B` on screen; this function gives `C D A B`. On real
 * sites arrival order measures about 2% wrongly split and 6-16% wrongly merged; this function
 * measures 0/0 on the same yardstick.
 *
 * WARNING **superseded conclusion, kept so nobody raises it again**: before 2026-09-10 arrival
 * order was hash order, measured at 46.6% / 50.0% — a coin flip. That is fixed, but "we sort
 * ourselves" still holds; only the reason changed.
 *
 * **Known wrong**: RTL and vertical writing (`dom_order_probe.html` sections 1-2), where arrival
 * order is right and geometry is not. A bbox carries no writing direction, so fixing it needs a
 * kernel field. Near-zero rate on target sites, so noted rather than fixed.
 *
 * Rows are grouped by y first, then sorted by x within a row: same-row elements differ by a few
 * pixels in y, and sorting by (y, x) directly interleaves them.
 *
 * **Degrading**: any item without a bbox returns the input unchanged, which since 2026-09-10 means
 * document order — a meaningful fallback.
 */
function readingOrder<T>(items: readonly T[], boxOf: (t: T) => unknown): T[] {
  if (items.length < 2) return [...items];
  const withBox = items.map((it) => ({ it, box: readBbox(boxOf(it)) }));
  if (withBox.some((x) => !x.box)) return [...items];

  const byY = [...withBox].sort((a, b) => a.box!.y - b.box!.y);
  const rows: (typeof byY)[] = [];
  for (const cur of byY) {
    const row = rows.at(-1);
    if (row && row.some((r) => sameLine(cur.box!, r.box!))) row.push(cur);
    else rows.push([cur]);
  }
  return rows.flatMap((row) =>
    row.sort((a, b) => a.box!.x - b.box!.x).map((x) => x.it),
  );
}

/**
 * Whether two boxes are on the same visual row: **centre lines** within 60% of the shorter
 * one's height, and heights within a factor of 2 — or of 3 when the shorter lies within the
 * taller's height, as a superscript or a small currency sign does beside large digits (Lowe's
 * prices: "$" 18px, "107" 38px, ".24" 18px were read as "107" then "$ .24").
 *
 * Three rules measured on 15 corpus snapshots (split = same row ordered x-decreasing; merged =
 * different rows ordered y-decreasing):
 *
 *   top edge + median-height/2 tolerance   split 33/1435   merged  0/471
 *   vertical overlap with the row          split  0/1153   merged 68/613
 *   this rule                              split  4/1427   merged  1/449
 *
 * The 3x allowance measured the same as 2x on 1157 snapshots.
 *
 * Not the top edge, because membership would depend on which element starts the row: two
 * header elements both centred at 36 were split because the row happened to start at y=22.
 *
 * Not vertical overlap, because a 703px full-width container overlaps every 42px row item in
 * its column and swallows the whole column into one row — the 68 merges above.
 */
export function sameLine(a: Box, b: Box): boolean {
  const gap = Math.abs(a.y + a.h / 2 - (b.y + b.h / 2));
  const [s, t] = a.h <= b.h ? [a, b] : [b, a];
  if (gap > s.h * 0.6) return false;
  if (t.h <= s.h * 2) return true;
  // Beside it, not under it: a wrapped two-line run is as tall and spans both lines' pieces.
  const xGap = Math.max(s.x - (t.x + t.w), t.x - (s.x + s.w));
  return t.h <= s.h * 3 && s.y >= t.y && s.y + s.h <= t.y + t.h && xGap <= s.h && -xGap < s.w / 2;
}

/**
 * A piece of text, with whether white space trimmed off its ends was there. start and end: its
 * first and last line of text, when box is its element's (padding included). follows: the run
 * of the same text this one carries on from, on the next line.
 */
type Piece = { text: string; box?: Box; start?: Box; end?: Box; lead?: boolean; trail?: boolean; follows?: Piece; covered?: Covered };

/** How much of a piece lies under a pinned cover. */
type Covered = "all" | "some";

/** Of pieces with words: all covered, some, or none (undefined). */
function coveredOf(pieces: readonly Piece[]): Covered | undefined {
  const worded = pieces.filter((p) => p.text);
  if (!worded.some((p) => p.covered)) return undefined;
  return worded.every((p) => p.covered === "all") ? "all" : "some";
}

/** The line's mark; only when acting, as a reader needs the words, not whether they show. */
function coverMark(pieces: readonly Piece[]): string {
  const c = coveredOf(pieces);
  return c === "all" ? " covered" : c === "some" ? " partly covered" : "";
}

function pieceOf(t: RawTextRun): Piece {
  const raw = String(rawTextOf(t) ?? "");
  return {
    text: textOf(t), box: readBbox(t?.bbox), lead: /^\s/.test(raw), trail: /\s$/.test(raw),
    covered: t?.visibility === "covered" ? "all" : undefined,
  };
}

/** One node's runs as pieces in reading order, each line of a wrapped text following the one before. */
function piecesOf(runs: readonly RawTextRun[], inOrder = false): Piece[] {
  const pieces = (inOrder ? [...runs] : readingOrder(runs, (t) => t.bbox)).map(pieceOf);
  pieces.forEach((p, i) => (p.follows = pieces[i - 1]));
  return pieces;
}

const boxArray = (p: Piece): unknown => p.box && [p.box.x, p.box.y, p.box.w, p.box.h];

/** Pieces from several nodes, in reading order, joined. */
function joinMixed(pieces: readonly Piece[]): string {
  return joinPieces(readingOrder(pieces, boxArray));
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Page text on one line, without control characters: neither can pass for a line or a mark of ours. */
const clean = (s: string): string => squash(s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " "));

/**
 * One node's runs as painted, unseen ones left out. A run's full_text stands for that run only
 * (hidden words before go on the first run, after on the last), so the runs in order give the
 * text once.
 */
function shownRuns(runs: readonly RawTextRun[] | undefined): RawTextRun[] {
  return (Array.isArray(runs) ? runs : []).filter(
    (t) => !!t && typeof t === "object" && t.visibility !== "unseen",
  );
}

/** The pieces of n's text and of its descendants' that have no line of their own (a number, or disabled). */
function gather(n: RawNode): Piece[] {
  const out = piecesOf(shownRuns(n.text_runs));
  for (const c of childrenOf(n)) if (!usable(c.emsn) && !c.disabled) out.push(...gather(c));
  return out;
}

/** The text of a node's unseen runs (inside a closed DETAILS), joined; "" when none. */
function unseenText(n: RawNode): string {
  const runs = Array.isArray(n.text_runs) ? n.text_runs : [];
  return runs
    .filter((t) => t?.visibility === "unseen")
    .map(textOf)
    .filter(Boolean)
    .join(" ");
}

/**
 * Join pieces already in reading order.
 *
 * Pieces touching on one line join with no space, so a word with a span per character (and CJK)
 * does not read "T h i s"; white space the page had between them is kept. Touching is measured
 * between the text, not the elements: two table cells' boxes touch, their words do not. A text
 * wrapped onto the next line gets a space, as English breaks at one, unless Chinese or Japanese
 * meets at the break (a Chinese word broken by the line read with a space in it). A line the
 * browser split where a cover starts joins unless the text has white space there, though the
 * boxes leave a gap: the letter at the edge goes with the run before, whose box stops at the
 * cover. A piece painted again over a kept one is dropped; the same text elsewhere is content ("hello" has two l's).
 */
function joinPieces(pieces: readonly Piece[]): string {
  const kept: Piece[] = [];
  let out = "";
  for (const p of pieces) {
    if (!p.text) continue;
    if (kept.some((k) => k.text === p.text && (!k.box || !p.box || overlapShare(k.box, p.box) > 0.5))) continue;
    const prev = kept.at(-1);
    const a = prev?.end ?? prev?.box;
    const b = p.start ?? p.box;
    const joins =
      prev && !prev.trail && !p.lead && a && b &&
      (touching(a, b) || (coverEdge(prev, p) && sameLine(a, b) && b.x - (a.x + a.w) < 2 * Math.min(a.h, b.h)) ||
        (p.follows === prev && !sameLine(a, b) && (CJK_END.test(prev.text.replace(MARKS_END, "")) || CJK_START.test(p.text.replace(MARKS_START, "")))));
    out += prev && !joins ? ` ${p.text}` : p.text;
    kept.push(p);
  }
  return out;
}

/** p carries on prev's text past where a cover starts or ends: the browser split one run there. */
function coverEdge(prev: Piece, p: Piece): boolean {
  return p.follows === prev && !prev.covered !== !p.covered;
}

/** Elements laid out in a line of text rather than as a block of their own. */
const INLINE = new Set([
  "#text", "A", "ABBR", "B", "BDI", "BDO", "CITE", "CODE", "DATA", "DEL", "DFN", "EM", "FONT", "I", "INS",
  "KBD", "MARK", "Q", "S", "SAMP", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U", "VAR", "PDF-LINK",
]);

/** A table column: where its cells lie across. */
type Column = { lo: number; hi: number };

/** The column a cell starts, or else the one that holds its middle, or else the last that starts before it. */
function columnOf(columns: readonly Column[], box: Box): number {
  const at = columns.findIndex((c) => Math.abs(c.lo - box.x) <= 2);
  if (at >= 0) return at;
  const mid = columnAt(columns, box);
  if (mid !== undefined) return mid;
  let last = 0;
  columns.forEach((c, i) => {
    if (c.lo <= box.x + 2) last = i;
  });
  return last;
}

/** The column whose cells' span holds the middle of box. */
function columnAt(columns: readonly Column[], box: Box): number | undefined {
  const mid = box.x + box.w / 2;
  const i = columns.findIndex((c) => c.lo <= mid && mid <= c.hi);
  return i < 0 ? undefined : i;
}

/** A table cell as the browser gives it. */
function isCell(n: RawNode): boolean {
  return n?.node_name === "TD" || n?.node_name === "TH";
}

/** A table row: the browser gives it no name, only what is in it, a cell at least. */
function isRow(n: RawNode): boolean {
  if (!n || typeof n !== "object" || (n.node_name !== undefined && n.node_name !== "TR")) return false;
  const kids = childrenOf(n);
  return kids.length >= 2 && kids.some(isCell);
}

/** Nothing to read or act on: no number, name, text or state, here or below. */
function silent(n: RawNode): boolean {
  if (usable(n.emsn) || isControl(n) || (n.label !== undefined && String(n.label).trim())) return false;
  if (shownRuns(n.text_runs).some((t) => textOf(t)) || unseenText(n)) return false;
  return childrenOf(n).every(silent);
}

/** The box of the first line of text in n, in reading order. */
function firstRunBox(n: RawNode): unknown {
  const own = readingOrder(shownRuns(n.text_runs).filter((t) => textOf(t) && readBbox(t.bbox)), (t) => t.bbox);
  if (own.length) return own[0].bbox;
  for (const c of childrenOf(n)) {
    const b = firstRunBox(c);
    if (b) return b;
  }
  return undefined;
}

function isLink(n: RawNode): boolean {
  return n.node_name === "A" || n.node_name === "PDF-LINK" || n.role === "link";
}

/** b starts on a's line, at most a wide space after it (a space is about 20% of the height). */
function near(a: Box, b: Box): boolean {
  if (!sameLine(a, b)) return false;
  const gap = b.x - (a.x + a.w);
  const h = Math.min(a.h, b.h);
  return gap > -0.5 * h && gap < 0.6 * h;
}

// Held in the text until the line is done: an address (NOTE) and the end of a link in a sentence
// (LINK, the "](#12)" after its words). Control characters, so no page text can be taken for them.
const NOTE_OPEN = "\u0001";
const NOTE_CLOSE = "\u0002";
const NOTE = /\u0001([^\u0002]*)\u0002/g;
const LINK_OPEN = "\u0003";
const LINK_CLOSE = "\u0004";
const LINK = /\u0003(\d+)\u0004/g;
const LINK_START = "\u0005";
// What a link in a sentence adds around its words.
const MARKS_START = /^\u0005/;
const MARKS_END = /(\u0003\d+\u0004|\u0001[^\u0002]*\u0002)+$/;
/** A link in a sentence, held: its words and number. */
const LINKED = /\u0005([^\u0005\u0003]*)\u0003(\d+)\u0004/g;

/** Held text as the page has it: no marks of ours. */
function plain(s: string): string {
  return squash(s.replace(NOTE, "").replace(LINK, "").replaceAll(LINK_START, ""));
}

/**
 * Held text escaped, addresses aside. Escaped once whole rather than run by run, so marks split
 * over two runs ("[x](" and "#5)") are caught too.
 */
function escapeHeld(s: string): string {
  return s.split(/(\u0001[^\u0002]*\u0002)/).map((p, i) => (i % 2 ? p : escapeMarks(p))).join("");
}

/**
 * Page text that would read as our marks gets a backslash, as Markdown escapes: "](#12" as
 * "]\(#12", "[^3" as "[\^3", and one more where the page already has backslashes there. So only
 * an unescaped "[words](#12)" is a link and only "[^3]" an address.
 */
function escapeMarks(s: string): string {
  return s.replace(/\](\\*)\(#(?=\d)/g, "]$1\\(#").replace(/\[(\\*)\^(?=\d)/g, "[$1\\^");
}

// Han, kana and their punctuation; not Hangul, which spaces its words.
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff00-\\uffef";
const CJK_END = new RegExp(`[${CJK}]$`, "u");
const CJK_START = new RegExp(`^[${CJK}]`, "u");

/** On one line with a gap under 12% of its height; a space between words is about 20%. */
function touching(a: Box, b: Box): boolean {
  if (!sameLine(a, b)) return false;
  const gap = b.x - (a.x + a.w);
  return gap > -0.5 * Math.min(a.h, b.h) && gap < 0.12 * Math.min(a.h, b.h);
}

/** How much of the smaller box the two share. */
function overlapShare(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
}

/**
 * Whether an emsn value is usable. **Digits only** — the pdl declares an integer emsn and all
 * 48402 in the corpus are plain digits.
 *
 * Tightening to digits closes a loophole by construction: the renderer records a number by its
 * digits (see renderWithLinks), so an "a3" would render as `a3 SPAN "x"` — visible to the model,
 * used by it, never counted as shown, and then refused as a number never shown. Visible but
 * unusable is the hardest failure to diagnose.
 */
function usable(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return /^\d+$/.test(s) ? s : undefined;
}

/**
 * The content of a text run. **When cut, give the full text**: the model wants the whole hotel
 * name or title rather than the painted fragment (which may also break mid-word).
 */
function textOf(t: RawTextRun): string {
  return clean(String(rawTextOf(t) ?? ""));
}

function rawTextOf(t: RawTextRun): unknown {
  return t?.full_text !== undefined ? t.full_text : t?.text;
}

/**
 * Every emsn shown to the model in one annotatedContent; undefined when it will not parse.
 *
 * **Reuses the renderer**, so "the numbers shown" and "the numbers allowed" stay one set.
 * Unparsed content reaches the model as raw JSON, so there is no shown set to check against:
 * read back from that text, a line of page text starting "123 " would become the only number
 * allowed and every real one would be refused.
 */
export function collectEmsn(raw: unknown): Set<string> | undefined {
  return renderWithLinks(raw).numbers;
}

/** Parse into a tree; undefined when it will not parse. */
function parseTree(raw: unknown): RawNode | undefined {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (raw && typeof raw === "object") return raw as RawNode;
  return undefined;
}

/** aria-current as said: "current", or "current date" for a token; "" when absent or false. */
function currentMark(v: unknown): string {
  if (v === true || v === "true") return "current";
  if (typeof v !== "string" || !v || v === "false") return "";
  return /^[a-z]+$/.test(v) ? `current ${v}` : "current";
}

/**
 * A state its line must say, so its words do not fold into a sentence or a row's one line: selected,
 * or current on a table cell (today in a calendar). aria-current elsewhere marks breadcrumbs and
 * "you are here" links on any page, and there the sentence matters more than the mark.
 */
function marked(n: RawNode): boolean {
  return n.selected === true || (isCell(n) && !!currentMark(n.current));
}

/** Whether this entry is a control: it has a value, a hint or a checked state, or is an INPUT, SELECT or TEXTAREA. */
function isControl(n: RawNode): boolean {
  return (
    n.value !== undefined ||
    n.placeholder !== undefined ||
    n.checked !== undefined ||
    /^(INPUT|SELECT|TEXTAREA)$/.test(String(n.node_name ?? ""))
  );
}

/**
 * Everything after the emsn and the tag: `[name] "text" ="value" hint"grey" checked disabled`
 *
 * - `value` uses `=`, keeping it apart from the element's own text. Control
 *   entries have no text_runs, so a filled-in input renders as a bare line without it.
 * - `placeholder` is marked as a hint and must not look like `value`: acting on grey text as
 *   though it were entered content is unrecoverable.
 * - `checked` is emitted only when the key exists. Absent means "has no checked state".
 */
function describe(n: RawNode, text: string, reading = false): string {
  const parts: string[] = [];
  if (n.label !== undefined && String(n.label).trim()) {
    parts.push(`[${escapeMarks(clean(String(n.label)))}]`);
  }
  if (text) parts.push(`"${text}"`);
  // JSON-quoted: an editable area's line breaks would split the line, and
  // browser_input_text's place parameters take them as \n.
  if (n.value !== undefined && String(n.value)) parts.push(`=${JSON.stringify(String(n.value))}`);
  // An empty editable area (a new mail body) has nothing else to say it takes typing; an
  // empty field's tag already does.
  else if (n.value === "" && !/^(INPUT|SELECT|TEXTAREA)$/.test(String(n.node_name ?? ""))) parts.push('=""');
  if (!reading && Array.isArray(n.range) && n.range.length === 2) parts.push(`range ${n.range[0]} to ${n.range[1]}`);
  if (!reading) {
    const formats = describeFormats(n.formats);
    if (formats) parts.push(`formats ${formats}`);
  }
  if (n.placeholder !== undefined && String(n.placeholder).trim()) {
    parts.push(`hint "${escapeMarks(clean(String(n.placeholder)))}"`);
  }
  if (n.checked !== undefined) parts.push(n.checked ? "checked" : "unchecked");
  if (n.selected === true) parts.push("selected");
  const current = currentMark(n.current);
  if (current) parts.push(current);
  if (n.disabled) parts.push("disabled");
  if (!reading && n.readonly === true) parts.push("readonly");
  else if (!reading && n.readonly === "declared") parts.push("aria-readonly");
  if (!reading) parts.push(...actingMarks(n));
  if (!reading && n.shown === "no") parts.push("offscreen");
  else if (!reading && n.shown === "partial") parts.push("partly offscreen");
  return parts.length ? ` ${parts.join(" ")}` : "";
}

const TOGGLE_ROLES = new Set(["switch", "checkbox", "radio", "menuitemcheckbox", "menuitemradio"]);

/**
 * The tag as printed. What has a checked state (a switch or a checkbox?) and what is disabled (no
 * number to say it is a control) take their role when the tag does not say what they are: DIV:switch.
 * BUTTON says it, unless it is a button with a checked state and another role: BUTTON:switch.
 * A switch, checkbox or radio says its role without a checked state too: the page may not say
 * whether it is on (TDesign's switch), and it is still one.
 */
function shownTag(n: RawNode, tag: string): string {
  if (typeof n.role !== "string" || !n.role || /^(A|INPUT|SELECT|TEXTAREA)\b/.test(tag)) return tag;
  if (TOGGLE_ROLES.has(n.role)) return `${tag}:${n.role}`;
  if (n.checked === undefined && !n.disabled) return tag;
  if (/^BUTTON\b/.test(tag) && (n.checked === undefined || n.role === "button")) return tag;
  return `${tag}:${n.role}`;
}


/**
 * Options listed on one SELECT line; the kernel's refusal lists them all when one is missed.
 * A text field's suggestions (a datalist) are all listed: a value not among them is typed, not refused.
 */
const MAX_OPTIONS = 30;

/** The kernel's F0 marks that matter for acting on a page and not for reading it; the ones about acting on it only with an emsn. */
function actingMarks(n: RawNode): string[] {
  const out: string[] = [];
  if (n.modal === true) out.push("modal");
  if (n.unread === true) out.push("not loaded yet");
  if (!usable(n.emsn)) return out;
  if (Array.isArray(n.options) && n.options.length) {
    const max = n.node_name === "SELECT" ? MAX_OPTIONS : n.options.length;
    const shown = n.options.slice(0, max).map((o) => `"${escapeMarks(clean(String(o)))}"`);
    const more = n.options.length - shown.length;
    out.push(`options ${shown.join(" ")}${more > 0 ? ` and ${more} more` : ""}`);
  }
  if (n.certainty === "hover") out.push("hover-only");
  const also = alsoActions(n.actions);
  if (also.length) out.push(`also ${also.join(", ")}`);
  return out;
}

/**
 * The actions besides a plain click, every one the kernel lists (it sets no threshold on purpose,
 * b492e02e66). Who handles each is left out: acting on this number is what the model does either way.
 */
function alsoActions(actions: unknown): string[] {
  if (!actions || typeof actions !== "object" || Array.isArray(actions)) return [];
  return Object.keys(actions).filter((a) => a !== "click");
}

/**
 * An editable area's styled parts: `bold+italic "this", link "website" https://…,
 * quote from "…" to "…", bold "good" #2`. The kernel gives a part over 60 characters as from/to;
 * #n is browser_input_text's occurrence of those words.
 */
function describeFormats(formats: unknown): string {
  if (!Array.isArray(formats)) return "";
  return formats
    .filter((f) => f && typeof f === "object")
    .map((f) => {
      const style = Array.isArray(f.style) ? f.style.join("+") : "";
      const words =
        typeof f.text === "string"
          ? JSON.stringify(f.text)
          : `from ${JSON.stringify(String(f.from ?? ""))} to ${JSON.stringify(String(f.to ?? ""))}`;
      const n = num(f.occurrence);
      const href = typeof f.href === "string" && f.href ? ` ${f.href}` : "";
      return `${style} ${words}${n !== undefined ? ` #${n}` : ""}${href}`.trim();
    })
    .join(", ");
}

/** A finite number, or undefined. */
function num(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Whether this entry scrolls on its own. */
function isScroller(n: RawNode): boolean {
  return n.scroll_width !== undefined || n.scroll_height !== undefined;
}

type Room = { up: number; down: number; left: number; right: number };

const ROOM_WORDS = [
  ["down", "below"],
  ["up", "above"],
  ["right", "to the right"],
  ["left", "to the left"],
] as const;

/** "537px more below, 120px above" — only the directions with room left; "" when none has. */
function describeRoom(r: Room): string {
  return ROOM_WORDS.filter(([k]) => Math.round(r[k]) > 0)
    .map(([k, word], i) => `${Math.round(r[k])}px ${i === 0 ? "more " : ""}${word}`)
    .join(", ");
}

function readRoom(l: RawChainLink): Room {
  return {
    up: num(l.up) ?? 0,
    down: num(l.down) ?? 0,
    left: num(l.left) ?? 0,
    right: num(l.right) ?? 0,
  };
}

function chainOf(root: RawRoot): RawChainLink[] {
  return Array.isArray(root.current_scroll_chain)
    ? root.current_scroll_chain.filter((l) => !!l && typeof l === "object")
    : [];
}

/** The chain's element links by emsn (the page link is left out). */
function chainRooms(root: RawRoot): Map<string, Room> {
  const out = new Map<string, Room>();
  for (const l of chainOf(root)) {
    const e = usable(l.emsn);
    if (e && l.node_name !== "page") out.set(e, readRoom(l));
  }
  return out;
}

/**
 * How much a scroller has left in each direction.
 *
 * The chain's figures are the kernel's own and exact, so a scroller on the chain uses them.
 * Off the chain it is worked out from the entry: content size minus offset minus the box. The
 * box includes borders and a scrollbar, so this undercounts by a few pixels (measured 3px on a
 * bordered pane) — close enough to say "there is more", which is all the model needs.
 */
function roomOf(n: RawNode, chain: ReadonlyMap<string, Room>): Room | undefined {
  const e = usable(n.emsn);
  const exact = e ? chain.get(e) : undefined;
  if (exact) return exact;
  const box = readBbox(n.bbox);
  if (!box) return undefined;
  const sx = num(n.scroll_x) ?? 0;
  const sy = num(n.scroll_y) ?? 0;
  const sw = num(n.scroll_width) ?? box.w;
  const sh = num(n.scroll_height) ?? box.h;
  return {
    up: Math.max(0, sy),
    down: Math.max(0, sh - sy - box.h),
    left: Math.max(0, sx),
    right: Math.max(0, sw - sx - box.w),
  };
}

/** The document's height and the screen's, as the snapshot measured them; undefined from an older browser. */
export function pageHeights(raw: unknown): { page: number; screen: number } | undefined {
  const root = parseTree(raw) as RawRoot | undefined;
  const page = num(root?.page?.height);
  const screen = num(root?.viewport?.height);
  return page && screen ? { page, screen } : undefined;
}

/** One focus entry: {on_emsn} or a description of an element with no number; undefined when neither. */
function focusTarget(f: unknown): string | undefined {
  if (!f || typeof f !== "object") return undefined;
  const o = f as Record<string, unknown>;
  const n = usable(o.on_emsn);
  if (n) return n;
  const tag = typeof o.node_name === "string" ? o.node_name : "";
  if (!tag) return undefined;
  const role = typeof o.role === "string" && o.role ? ` (${o.role})` : "";
  const text = typeof o.text === "string" && o.text ? ` ${JSON.stringify(o.text)}` : "";
  const label = typeof o.label === "string" && o.label ? ` [${o.label}]` : "";
  const box = readBbox(o.bbox);
  const at = box ? ` at ${Math.round(box.x)},${Math.round(box.y)}` : "";
  return `an element with no number: ${tag}${role}${text}${label}${at}`;
}

/**
 * Where the next key press, or typing with no emsn, goes (pdl: focus), as one line; "" from a
 * browser too old to say.
 */
export function renderFocus(raw: unknown): string {
  const root = parseTree(raw) as RawRoot | undefined;
  if (!root || !("focus" in root)) return "";
  const f = root.focus;
  if (f === null) return "none: keys go to the page (Space scrolls it, Tab starts from the top)";
  if (f === "page_not_focused") return "the page does not have the keyboard: keys would be dropped";
  if (f === "frame_unread") return "in a frame this snapshot did not read";
  const target = focusTarget(f);
  if (!target) return "";
  const active = focusTarget((f as Record<string, unknown>).active);
  return active ? `${target}; the highlighted item, which arrow keys move and Enter picks: ${active}` : target;
}

/**
 * One paragraph on where this screen sits in the page and what a scroll would move, from the
 * scroll position fields. "" when the snapshot has none of them (an older kernel).
 *
 * Kept apart from renderAnnotatedContent on purpose: that output doubles as the "is this
 * snapshot empty" test and as the source of the usable-number list, and a header line would
 * make an empty tree look non-empty.
 *
 * **The document's size alone misleads on app-style pages** (mail, dashboards, chat): the
 * document does not scroll, so its height equals the screen and it reads "nothing more" while
 * a pane holds thousands of pixels. So that case is said outright, the chain is spelled out
 * whenever a scroll would move something other than the page, and panes are marked on their
 * own lines by renderAnnotatedContent.
 */
export function renderPagePosition(raw: unknown): string {
  const root = parseTree(raw) as RawRoot | undefined;
  if (!root) return "";
  const vh = num(root.viewport?.height);
  const ph = num(root.page?.height);
  const sy = num(root.viewport?.scroll_y) ?? 0;
  const out: string[] = [];

  if (vh && ph) {
    if (ph <= vh + 1) {
      out.push(
        "The page itself does not scroll; panes marked scrollable may.",
      );
    } else {
      const screens = Math.ceil(ph / vh);
      // Counted by the bottom edge, so the last screen reads "N of N" even when it overlaps the one before.
      const at = Math.min(screens, Math.max(1, Math.ceil((sy + vh) / vh)));
      const below = Math.round(Math.max(0, ph - sy - vh));
      out.push(
        `The page is ${Math.round(ph)}px tall and this screen shows ${Math.round(sy)}-${Math.round(sy + vh)} ` +
          `(screen ${at} of ${screens})` +
          (below > 0 ? `; ${below}px more below.` : "; this is the bottom."),
      );
    }
  }

  // A long read. Said as a count of numbered elements off the image rather than as a range of
  // the page: on an app-style page the extra content is inside a pane, so a page range reads
  // "0-857" while 2000px more was read; and content_bbox is no guide either (Wikipedia measured
  // one starting 99837px above the top, from an element parked off-page).
  const read = readBbox(root.content_bbox);
  if (read && vh && (read.y < 0 || read.y + read.h > vh + 1)) {
    let off = 0;
    let total = 0;
    const count = (n: RawNode): void => {
      if (usable(n.emsn)) {
        total++;
        if (n.shown === "no" || n.shown === "partial") off++;
      }
      childrenOf(n).forEach(count);
    };
    count(root);
    // What offscreen means and that such elements are acted on by emsn, the tool and server instructions say.
    out.push(`Long read: ${off} of ${total} numbered elements are offscreen.`);
  }

  const chain = chainOf(root);
  if (chain.length && chain[0].node_name !== "page") {
    const steps = chain.map((l) => {
      const room = describeRoom(readRoom(l)) || "at its end";
      return l.node_name === "page"
        ? `then the page (${room})`
        : `${usable(l.emsn) ?? "an unnumbered pane"} ${String(l.node_name ?? "")} (${room})`;
    });
    out.push(`A scroll without emsn now moves ${steps.join(", ")}.`);
    if (chain.some((l) => l.node_name === "page" && String(l.emsn) === "-1")) {
      out.push("To scroll the page itself instead, scroll with emsn -1.");
    }
  }
  return out.join(" ");
}

/**
 * Render annotatedContent. The input may be a JSON string or an already-parsed object.
 *
 * On a parse failure the input is **returned unchanged**: verbose JSON to the model beats a
 * blank.
 *
 * `numbers: false` is for reading only (browser_read_pages): no emsn, no "·" marking lines
 * without one, and none of the scroll room or offscreen notes that only matter for acting.
 *
 * `links: true` (needs returnHref) marks lines inside a link ` [^3]` and lists the addresses
 * after the text as `[^3]: https://...`.
 */
export function renderAnnotatedContent(
  raw: unknown,
  { numbers = true, links = false }: { numbers?: boolean; links?: boolean } = {},
): string {
  const { text, links: addresses } = renderWithLinks(raw, { numbers, links });
  return addresses.length === 0 ? text : `${text}\n\n${footnoteList(addresses, addresses.map((_, i) => i + 1))}`;
}

/** `[^n]: address` lines for these numbers; one with no address (page text reading "[^9]") is skipped. */
export function footnoteList(addresses: readonly string[], numbers: Iterable<number>): string {
  return [...numbers]
    .filter((n) => n >= 1 && n <= addresses.length)
    .map((n) => `[^${n}]: ${addresses[n - 1]}`)
    .join("\n");
}

/** The footnote numbers a piece of rendered text uses, in order. */
export function footnotesIn(text: string): number[] {
  return [...new Set([...text.matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1])))];
}

/**
 * Render with links as footnotes: `links[n - 1]` is footnote n. Marks rather than inline
 * addresses keep a big menu from pushing the text back, give one address one number however
 * often it appears, and let a caller paging through list only its part's addresses. `[^n]`,
 * because page text often contains `[n]`. `numbers`: each emsn the text shows; undefined when
 * the input will not parse.
 */
export function renderWithLinks(
  raw: unknown,
  { numbers = true, links = false }: { numbers?: boolean; links?: boolean } = {},
): { text: string; links: string[]; numbers?: Set<string>; lines: LineInfo[] } {
  const parsed = parseTree(raw);
  if (!parsed) return { text: typeof raw === "string" ? raw : "", links: [], lines: [] };

  const lines: string[] = [];
  const info: LineInfo[] = [];
  /** A line and what it shows; raw is its text held, unescaped. */
  const emit = (depth: number, line: string, kind: LineInfo["kind"], n?: RawNode, raw = "", tag?: string): void => {
    lines.push(`${indent(depth)}${line}`);
    const value = n?.value !== undefined && String(n.value) ? String(n.value) : undefined;
    const words = [plain(raw), ...[n?.label, n?.placeholder].filter((v) => v !== undefined).map((v) => clean(String(v)))];
    info.push({
      depth, kind, line: "", tag, emsn: kind === "element" && n ? Number(usable(n.emsn)) : undefined,
      words: words.filter(Boolean), value, typing: value?.includes("\u2038") || undefined,
      links: [...raw.matchAll(LINKED)].map((m) => ({ emsn: Number(m[2]), words: plain(m[1]) })),
      options: Array.isArray(n?.options) && usable(n?.emsn) ? n!.options.map((o) => clean(String(o))) : undefined,
      clickTarget: usable(n?.click_target) ? Number(n!.click_target) : undefined,
      disabled: !!n?.disabled || undefined,
      pane: (kind === "element" && n && (isScroller(n) || n.modal === true)) || undefined,
    });
  };
  const addresses: string[] = [];
  const footnote = new Map<string, number>();
  // An address's mark is held as NOTE_OPEN address NOTE_CLOSE until the end, so the footnotes
  // are numbered in the order the text shows them, not the order they were found.
  const noteOf = (h: string): string => `${NOTE_OPEN}${h}${NOTE_CLOSE}`;
  const linkSuffix = (hs: string[]): string => (links ? hs.map((h) => ` ${noteOf(h)}`).join("") : "");
  const chain = chainRooms(parsed as RawRoot);
  // A container's effective position has to be computed by walking its descendants; cache it so the same subtree is not unioned over and over.
  const boxCache = new Map<RawNode, unknown>();
  const indent = (d: number) => "\t".repeat(d);
  /** Nodes whose text went into a line around them, so they get no line of their own. */
  const folded = new Set<RawNode>();
  /** A PDF page and its entries: their words come in the document's reading order, columns and all. */
  const inDocOrder = new Set<RawNode>();
  const findPages = (n: RawNode): void => {
    if (n?.node_name === "PDF-PAGE") for (const x of [n, ...childrenOf(n)]) inDocOrder.add(x);
    else for (const c of childrenOf(n)) findPages(c);
  };
  findPages(parsed);

  /**
   * The pieces of an element that flows in a line of text: inline (a span, bold, a link), with
   * text and nothing else to say. A numbered one must be a link; its words are marked with its
   * number as Markdown writes a link (`[words](#30)`), and its address (`[^3]`) after them.
   */
  const inlinePieces = (n: RawNode, inLink = false): Piece[] | undefined => {
    if (!INLINE.has(String(n.node_name)) || isControl(n) || marked(n) || n.disabled || unseenText(n) || n.modal || n.unread) return undefined;
    const emsn = usable(n.emsn);
    const link = isLink(n);
    if (emsn && (!link || inLink)) return undefined;
    const ordered = inDocOrder.has(n);
    const pieces = piecesOf(shownRuns(n.text_runs), ordered);
    // A run without a position stands where its element does.
    for (const p of pieces) p.box ??= effectiveBoxOf(n, boxCache);
    let icon = false;
    for (const c of childrenOf(n)) {
      if (silent(c)) {
        icon = true; // beside the words
        continue;
      }
      const more = inlinePieces(c, inLink || link || !!hrefOf(n));
      if (!more) return undefined;
      pieces.push(...more);
    }
    if (!pieces.length) return undefined;
    const sorted = ordered ? pieces : readingOrder(pieces, boxArray);
    // An icon after the words fills the gap to what follows, which still joins them with no space.
    const [lastBox, whole] = [sorted[sorted.length - 1].box, effectiveBoxOf(n, boxCache)];
    if (icon && lastBox && whole && sameLine(lastBox, whole)) {
      sorted[sorted.length - 1].end = { ...lastBox, w: Math.max(lastBox.w, whole.x + whole.w - lastBox.x) };
    }
    // A name that says more than the words keeps a line of its own; one that only repeats them
    // ("http://realtor.com" on "realtor.com", a title "Safari (web browser)") need not.
    const label = n.label !== undefined ? clean(String(n.label)).toLowerCase() : "";
    if (label && !label.includes(joinPieces(sorted).toLowerCase())) return undefined;
    const [first, last] = [sorted[0], sorted[sorted.length - 1]];
    if (emsn && numbers) {
      first.text = `${LINK_START}${first.text}`;
      last.text += `${LINK_OPEN}${emsn}${LINK_CLOSE}`;
    }
    const href = hrefOf(n);
    if (href && links && !inLink) last.text += noteOf(href);
    return sorted;
  };

  /** Whether a link's text sits right beside some of the other text, as a word in a sentence does. */
  const besideText = (link: Piece[], text: readonly Piece[]): boolean => {
    const start = link[0].start ?? link[0].box;
    const end = link[link.length - 1].end ?? link[link.length - 1].box;
    return text.some((t) => {
      const [a, b] = [t.end ?? t.box, t.start ?? t.box];
      return (!!a && !!start && near(a, start)) || (!!end && !!b && near(end, b));
    });
  };

  /**
   * insideEmsn: an ancestor above already carries an emsn and will absorb our unnumbered text
   * into its line. Without this flag the same text is emitted twice — once rolled up, once on
   * a line of its own.
   */
  const walk = (node: RawNode, depth: number, insideEmsn: boolean): void => {
    if (!node || typeof node !== "object" || folded.has(node)) return;
    if (node.node_name === undefined) {
      // The root, regions and plain wrappers all lack node_name, but their children still need
      // sorting — missing this leaves the top level of the whole tree in arrival order.
      //
      // **The test is node_name, not "are there any fields"**: a region carries a bbox, so
      // testing field presence treats it as an element. A well-formed region has only a bbox
      // and renders the same either way; but the moment it carries something like a label, an
      // entry appears out of nowhere.
      if (!insideEmsn && childrenOf(node).some(isRow)) {
        walkTable(node, depth);
        return;
      }
      walkChildren(kids(node, boxCache).map((n) => ({ node: n })), depth, insideEmsn);
      return;
    }

    // A control appends its type to the tag (INPUT:password): the only way the model can tell a
    // password box from an ordinary text box.
    const tag =
      String(node.node_name ?? "?") +
      (node.type !== undefined ? `:${String(node.type)}` : "");
    const nodeEmsn = usable(node.emsn);
    const textRuns = shownRuns(node.text_runs);

    // All text runs fold into this node's line. **Sort before joining**: a run's arrival order
    // is not its screen order, and joining in array order produces scrambled sentences (85
    // confirmed cases in the old corpus).
    // A PDF page's runs come in the document's reading order; sorting by row would merge the
    // columns of a two-column page line by line.
    const inOrder = inDocOrder.has(node);
    const own = piecesOf(textRuns, inOrder);

    let childDepth = depth;
    // A scroller keeps only its own text. Since late September 2026 every scroller is numbered, and folding
    // a whole pane's text into one line (an app's main pane holds nearly the entire page)
    // would bury the structure; its contents render as their own lines beneath it instead.
    const scroller = !!nodeEmsn && isScroller(node);
    if (nodeEmsn) {
      // Collect positions along with the runs and sort everything into reading order at the
      // end — text runs from different descendants need sorting too.
      const pieces: Piece[] = [...own];
      const ownHref = hrefOf(node);
      const hrefs = new Set<string>(ownHref ? [ownHref] : []);
      const inSentence: Array<{ node: RawNode; pieces: Piece[] }> = [];
      // Fold in the text of every unnumbered descendant as well; a numbered descendant emits
      // its own line, so skip its whole subtree, unless it is a link in a sentence here.
      const collect = (n: RawNode): void => {
        for (const child of childrenOf(n)) {
          // A disabled control says so on a line of its own: its words are not this element's.
          if (child.disabled && !usable(child.emsn)) continue;
          if (usable(child.emsn)) {
            // A link inside a link is not a word in its sentence.
            const p = isLink(node) ? undefined : inlinePieces(child);
            if (p) inSentence.push({ node: child, pieces: p });
            continue;
          }
          pieces.push(...piecesOf(shownRuns(child.text_runs)));
          const h = hrefOf(child);
          if (h) hrefs.add(h);
          collect(child);
        }
      };
      if (!scroller) collect(node);
      const words = [...pieces];
      for (const l of inSentence) {
        if (!besideText(l.pieces, words)) continue;
        pieces.push(...l.pieces);
        folded.add(l.node);
      }

      const joined = inOrder ? joinPieces(pieces) : joinMixed(pieces);
      let rest = describe(node, escapeHeld(joined), !numbers);
      if (numbers) rest += coverMark(pieces);
      rest += linkSuffix([...hrefs]);
      const room = scroller && numbers ? roomOf(node, chain) : undefined;
      const left = room ? describeRoom(room) : "";
      if (left) rest += ` scrollable: ${left}`;
      if (numbers) {
        emit(depth, `${nodeEmsn} ${shownTag(node, tag)}${rest}`, "element", node, joined, tag);
      } else if (rest) {
        // For reading, a bare "svg" or "IMG" says nothing, and "#text" is not a tag a reader needs.
        emit(depth, tag === "#text" ? rest.trimStart() : `${shownTag(node, tag)}${rest}`, "element", node, joined, tag);
      }
      childDepth = depth + 1;
    } else if (!insideEmsn && own.length && (inOrder || !describe(node, "", true)) && !(links && hrefOf(node)) &&
      !isControl(node) && node.modal !== true && node.unread !== true) {
      // Plain text with its inline children (a paragraph and its links, bold words): the runs
      // and the children flow together, so one sentence is one line, not a line per piece.
      // A PDF page's name ("Page 2 of 59") goes on a line before its words, which flow into its links.
      const head = inOrder ? describe(node, "", !numbers) : "";
      if (head) emit(depth, numbers ? `·${head}` : head.trimStart(), "named", node);
      const entries: Entry[] = [...own.map((p) => ({ pieces: [p], shown: node.shown })), ...childrenOf(node).map((n) => ({ node: n }))];
      // By where each one's text starts: a text wrapped over two lines has a box as wide as the
      // paragraph, which would put it first.
      const startOf = (e: Entry): unknown =>
        e.pieces ? boxArray(e.pieces[0]) : (firstRunBox(e.node!) ?? effectiveBox(e.node!, boxCache));
      walkChildren(inOrder ? entries : readingOrder(entries, startOf), depth, false);
      walkUnseen(node, depth);
      return;
    } else {
      // No number of its own: emit whatever the ancestor's line could not absorb, read-only.
      //
      // Text only when there is no numbered ancestor — with one it has already been rolled up,
      // and emitting it again says it twice. Without this branch text is lost: 182 of 1195
      // snapshots once dropped top-level text that had no emsn ancestor to absorb it.
      //
      // Name, value, hint, checked and disabled go out either way: the roll-up only takes
      // text_runs. A `<label emsn=10><input placeholder="phone">` leaked exactly this way,
      // rendering as a bare `10 LABEL` with the input absent from the prompt.
      // A disabled control takes the words inside it, as a numbered one does.
      const pieces = node.disabled ? readingOrder(gather(node), boxArray) : insideEmsn ? [] : own;
      const s = joinPieces(pieces);
      // With a numbered ancestor, that ancestor's line already carries this address, but a disabled link's.
      const ownHref = insideEmsn && !node.disabled ? undefined : hrefOf(node);
      const link = linkSuffix(ownHref ? [ownHref] : []);
      const rest = describe(node, escapeHeld(s), !numbers) + (numbers && s ? coverMark(pieces) : "") + link;
      // A dialog's or an unread frame's tag too: "· modal" or "· not loaded yet" alone says
      // nothing about what is meant.
      const control = isControl(node) || node.disabled || node.modal === true || node.unread === true ? ` ${shownTag(node, tag)}` : "";
      // Nothing but an offscreen mark (a table's empty cells) says nothing.
      if (rest && (describe(node, s, true) || link || (numbers && actingMarks(node).length))) {
        emit(depth, numbers ? `·${control}${rest}` : `${control}${rest}`.trimStart(), s && !describe(node, "", true) && !control ? "text" : "named", node, s, tag);
      }
    }

    // Children are walked in reading order: arrival order is document order, and a grid's
    // reading order is not its document order (the A B C D / C D A B case in readingOrder).
    if (node.disabled && !nodeEmsn) childDepth = depth + 1;
    walkChildren(kids(node, boxCache).map((n) => ({ node: n })), childDepth, !scroller && (insideEmsn || !!nodeEmsn || !!node.disabled));
    walkUnseen(node, childDepth);
  };

  /**
   * A table: each row of cells one line, the cells split by " | " and put in their columns. The
   * browser leaves an empty cell out, and may give a cell as what is inside it (a link, a span),
   * so the columns come from where the cells of all the rows lie. A row with anything but text
   * and links in its cells (a button, a field) is walked as any other content.
   */
  const walkTable = (table: RawNode, depth: number): void => {
    const rows = childrenOf(table).filter(isRow);
    const columns: Column[] = [];
    // The cells first, by where they start; the narrowest says how wide the column is, as a cell over several is wider.
    for (const b of rows.flatMap((r) => childrenOf(r).filter(isCell)).map((c) => readBbox(c.bbox)).filter((b): b is Box => !!b && b.w > 2)
      .sort((p, q) => p.x - q.x)) {
      const last = columns.at(-1);
      if (last && b.x - last.lo <= 2) last.hi = Math.min(last.hi, b.x + b.w);
      else columns.push({ lo: b.x, hi: b.x + b.w });
    }
    // What stands in for a cell, outside every column so far: those that overlap make one more column.
    const extra: Column[] = [];
    const boxes = rows.flatMap((r) => [
      ...childrenOf(r).map((c) => effectiveBoxOf(c, boxCache)),
      ...shownRuns(r.text_runs).map((t) => readBbox(t.bbox)),
    ]);
    for (const b of boxes) {
      if (!b || b.w <= 2 || columnAt(columns, b) !== undefined) continue;
      const hit = extra.find((c) => b.x < c.hi && b.x + b.w > c.lo);
      if (hit) [hit.lo, hit.hi] = [Math.min(hit.lo, b.x), Math.max(hit.hi, b.x + b.w)];
      else extra.push({ lo: b.x, hi: b.x + b.w });
    }
    columns.push(...extra);
    columns.sort((p, q) => p.lo - q.lo);
    for (const child of kids(table, boxCache)) {
      if (!isRow(child) || !rowLine(child, columns, depth)) walk(child, depth, false);
    }
  };

  /** One row as a line; false when a cell holds more than text and links. */
  const rowLine = (row: RawNode, columns: Column[], depth: number): boolean => {
    const slots: string[] = columns.map(() => "");
    const spanned = new Set<number>();
    const all: Piece[] = [];
    const shown: unknown[] = [];
    // The row's own words (a rank the page's style writes) and its cells, each in its column.
    const items: Array<{ box?: Box; pieces?: Piece[]; node?: RawNode }> = [
      ...piecesOf(shownRuns(row.text_runs)).map((p) => ({ box: p.box, pieces: [p] })),
      ...childrenOf(row).map((n) => ({ box: effectiveBoxOf(n, boxCache), pieces: cellPieces(n), node: n })),
    ];
    for (const { box, pieces, node } of items) {
      if (!pieces) return false;
      if (!box) continue;
      const col = columnOf(columns, box);
      // A cell over several columns takes the first; the rest are not empty cells.
      for (let c = col + 1; c < columns.length && columns[c].lo < box.x + box.w - 2; c++) spanned.add(c);
      const text = joinPieces(readingOrder(pieces, boxArray));
      slots[col] = slots[col] && text ? `${slots[col]} ${text}` : slots[col] || text;
      all.push(...pieces);
      // A wrapper with no name says nothing of whether it shows.
      if (node?.node_name !== undefined) shown.push(node?.shown);
    }
    // A row of empty cells says nothing.
    if (!all.some((p) => p.text)) return true;
    const said = slots.filter((_, c) => !spanned.has(c)).join(" | ").trimEnd();
    const emsn = usable(row.emsn);
    if (emsn && numbers) {
      // A row that does something on its own (opens the item, shows a card on hover) keeps its number.
      emit(depth, `${emsn} TR${describe(row, escapeHeld(said), false)}${coverMark(all)}`, "element", row, said, "TR");
      return true;
    }
    const mark = !numbers || !shown.length
      ? ""
      : shown.every((v) => v === "no")
        ? " offscreen"
        : shown.some((v) => v === "no" || v === "partial")
          ? " partly offscreen"
          : "";
    emit(depth, `${numbers ? "· " : ""}"${escapeHeld(said)}"${mark}${numbers ? coverMark(all) : ""}`, "text", undefined, said);
    return true;
  };

  /**
   * A cell's words, a link among them marked as in a sentence; undefined when it holds anything
   * else. A numbered cell (a header that sorts the table) is marked as a link is.
   */
  const cellPieces = (n: RawNode, inNumbered = false): Piece[] | undefined => {
    const emsn = usable(n.emsn);
    if (emsn && !isCell(n)) return inNumbered ? undefined : inlinePieces(n);
    if (isControl(n) || marked(n) || n.disabled || n.modal || n.unread || unseenText(n) || actingMarks(n).length) return undefined;
    if (n.label !== undefined && String(n.label).trim() && !isCell(n)) return undefined;
    const pieces = piecesOf(shownRuns(n.text_runs));
    for (const p of pieces) p.box ??= effectiveBoxOf(n, boxCache);
    for (const c of childrenOf(n)) {
      if (silent(c)) continue;
      const more = cellPieces(c, inNumbered || !!emsn);
      if (!more) return undefined;
      pieces.push(...more);
    }
    if (emsn && numbers && pieces.length) {
      const sorted = readingOrder(pieces, boxArray);
      sorted[0].text = `${LINK_START}${sorted[0].text}`;
      sorted[sorted.length - 1].text += `${LINK_OPEN}${emsn}${LINK_CLOSE}`;
      return sorted;
    }
    return pieces;
  };

  /** After the children, so a closed DETAILS reads its SUMMARY first. */
  const walkUnseen = (node: RawNode, depth: number): void => {
    const hidden = unseenText(node);
    if (hidden) emit(depth, numbers ? `· "${escapeHeld(hidden)}" collapsed` : hidden, "text", undefined, hidden);
  };

  /** A node that is only text (no number, children, label or state): a word in a span. */
  const barePiece = (n: RawNode): Piece | undefined => {
    if (!n || typeof n !== "object" || n.node_name === undefined || usable(n.emsn)) return undefined;
    if (childrenOf(n).length > 0 || isControl(n) || marked(n) || n.disabled || (links && hrefOf(n))) return undefined;
    if (n.label !== undefined && String(n.label).trim()) return undefined;
    if (unseenText(n) || actingMarks(n).length) return undefined;
    const pieces = piecesOf(shownRuns(n.text_runs), inDocOrder.has(n));
    const text = joinPieces(pieces);
    if (!text) return undefined;
    const box = effectiveBoxOf(n, boxCache);
    const [first, last] = [pieces[0], pieces[pieces.length - 1]];
    return { text, box, start: first.box, end: last.box, lead: first.lead, trail: last.trail, covered: coveredOf(pieces) };
  };

  /** What a line of flowing text is made of: a node's own runs, or a node that may flow with them. */
  type Entry = { node?: RawNode; pieces?: Piece[]; shown?: unknown };

  /**
   * Entries in reading order; a run of text on one screen line is one line, not a word per line.
   * Inline pieces (spans, bold, a link in a sentence) also carry on over a line break, so a
   * wrapped paragraph stays one line.
   */
  function walkChildren(entries: Entry[], depth: number, insideEmsn: boolean): void {
    type Flow = { entry: Entry; pieces: Piece[]; inline: boolean; link?: RawNode };
    const flowOf = (e: Entry): Flow | undefined => {
      if (e.pieces) return { entry: e, pieces: e.pieces, inline: true };
      const n = e.node!;
      if (folded.has(n)) return undefined;
      const inline = inlinePieces(n);
      if (inline) return { entry: e, pieces: inline, inline: true, link: isLink(n) ? n : undefined };
      const bare = barePiece(n);
      return bare?.box ? { entry: e, pieces: [bare], inline: false } : undefined;
    };
    const flows = insideEmsn ? [] : entries.map(flowOf);
    const textOnly = (f: Flow | undefined): f is Flow => !!f && !f.link && !usable(f.entry.node?.emsn);
    // A link flows only beside text in its sentence; a run of links (a menu) keeps a line each.
    for (const [i, f] of flows.entries()) {
      if (!f?.link) continue;
      const near = [flows[i - 1], flows[i + 1]].filter(textOnly).flatMap((g) => g.pieces);
      if (!besideText(f.pieces, near)) flows[i] = undefined;
    }
    for (let i = 0; i < entries.length; ) {
      const group: Flow[] = [];
      for (let j = i; j < entries.length; j++) {
        const f = flows[j];
        const prev = group.at(-1);
        if (!f || (prev && !continues(prev, f))) break;
        group.push(f);
      }
      const single = group.length === 1 && !group[0].entry.pieces;
      if (!group.length || single) {
        if (entries[i].node) walk(entries[i].node!, depth, insideEmsn);
        i++;
        continue;
      }
      const shown = group.map((g) => g.entry.node?.shown ?? g.entry.shown);
      const mark = !numbers
        ? ""
        : shown.every((v) => v === "no")
          ? " offscreen"
          : shown.some((v) => v === "no" || v === "partial")
            ? " partly offscreen"
            : "";
      const all = group.flatMap((g) => g.pieces);
      const said = joinPieces(all);
      emit(depth, `${numbers ? "· " : ""}"${escapeHeld(said)}"${mark}${numbers ? coverMark(all) : ""}`, "text", undefined, said);
      for (const g of group) if (g.entry.node) folded.add(g.entry.node);
      i += group.length;
    }
  }

  /** Whether f carries on prev's line: on the same line, or, for inline text, on the next. */
  function continues(prev: { pieces: Piece[]; inline: boolean }, f: { pieces: Piece[]; inline: boolean }): boolean {
    const last = prev.pieces[prev.pieces.length - 1];
    const a = prev.inline ? (last.end ?? last.box) : last.box;
    const b = f.inline ? (f.pieces[0].start ?? f.pieces[0].box) : f.pieces[0].box;
    if (!a || !b) return false;
    if (sameLine(a, b)) return true;
    return prev.inline && f.inline && b.y > a.y && b.y - (a.y + a.h) < a.h;
  }

  walk(parsed, 0, false);
  // An open picker is not in the page's tree: its items follow the page, a Tab in under a line saying
  // what opened it, which stays when none could be read. Only when acting: a page read opens none.
  const picker = (parsed as RawRoot).picker;
  if (numbers && picker && typeof picker === "object" && !Array.isArray(picker)) {
    const opener = usable(picker.opener_emsn);
    emit(0, opener ? `picker opened by ${opener}:` : "picker:", "named");
    walk(picker, 1, false);
  }
  // Every number shown: one at a line's start, and each link in a sentence. Only when
  // numbering: a line read without numbers may start with the page's own digits.
  const shown = new Set<string>();
  const done = lines.map((line, i) => {
    const out = line
      .replaceAll(LINK_START, "[")
      .replace(LINK, (_, e: string) => `](#${e})`)
      .replace(NOTE, (_, h: string) => {
        if (!footnote.has(h)) footnote.set(h, addresses.push(h));
        return `[^${footnote.get(h)}]`;
      });
    const bare = out.replace(/^\t+/, "");
    const lead = numbers ? /^(\d+) /.exec(bare)?.[1] : undefined;
    for (const e of [...(lead ? [lead] : []), ...[...line.matchAll(LINK)].map((m) => m[1])]) {
      shown.add(e);
    }
    info[i].line = bare;
    return out;
  });
  return { text: done.join("\n"), links: addresses, numbers: shown, lines: info };
}
