import test from "node:test";
import assert from "node:assert/strict";

import { renderAnnotatedContent } from "../../src/annotated_content.js";
import { changedLines, findElement, onScreen, pageHasText, shownLines } from "../../src/batch_conditions.js";

test("pageHasText: words, names and values, case and spacing aside", () => {
  const tree = JSON.stringify({
    children: [
      { node_name: "P", text_runs: [{ text: "Loading   Results" }] },
      { node_name: "BUTTON", emsn: "3", label: "Close dialog" },
      { node_name: "INPUT", emsn: "4", input_type: "text", value: "headphones" },
    ],
  });
  assert.ok(pageHasText(tree, "loading results"));
  assert.ok(pageHasText(tree, "CLOSE dialog"));
  assert.ok(pageHasText(tree, "headphones"));
  assert.ok(!pageHasText(tree, "Bluetooth"));
});

type N = Record<string, unknown>;
/** A snapshot entry: numbered when emsn is given; text is its own words. */
const el = (emsn: number | undefined, node_name: string, f: N = {}, children: N[] = []): N => {
  const { text, ...rest } = f;
  return { ...(emsn === undefined ? {} : { emsn: String(emsn) }), node_name, ...rest, ...(text === undefined ? {} : { text_runs: [{ text }] }), children };
};
const find = (tree: N[], f: { text: string; tag?: string; nth?: number }) => findElement(shownLines({ children: tree }), f);
const emsnOf = (r: ReturnType<typeof findElement>) => ("emsn" in r ? r.emsn : r.error);

const page: N[] = [
  el(1, "INPUT", { type: "text", label: "Search", placeholder: "Search products" }),
  el(2, "UL", {}, [
    el(3, "LI", { text: "Bluetooth headphones" }, [el(4, "A", { text: "Bluetooth headphones" })]),
    el(5, "LI", { text: "Bluetooth headphones case" }),
  ]),
  el(6, "BUTTON", { text: "Download" }),
  el(7, "BUTTON", { text: "Download for Mac" }),
  el(undefined, "P", { text: "Read the " }, [el(8, "A", { text: "terms" }), el(undefined, "#text", { text: " first" })]),
];

test("findElement: the innermost element, an exact match over one that only contains it", () => {
  assert.equal(emsnOf(find(page, { text: "bluetooth headphones" })), 4);
  assert.equal(emsnOf(find(page, { text: "Download" })), 6);
  // A hint or a name finds a field; a link in a sentence by its own words.
  assert.equal(emsnOf(find(page, { text: "search products" })), 1);
  assert.equal(emsnOf(find(page, { text: "terms" })), 8);
  // The reply says which line was taken.
  assert.deepEqual(find(page, { text: "Download" }), { emsn: 6, shown: '6 BUTTON "Download"' });
  // Seen on Gmail and Baidu: what only contains the words does not push out an element that is them.
  const badge: N[] = [el(13, "DIV", { text: "1" }, [el(14, "A", { text: "Inbox", label: "Inbox 1 unread" })])];
  assert.equal(emsnOf(find(badge, { text: "1" })), 13);
  // Seen on Amazon: a link's own name, on a line under it, is not another element inside it.
  const ads: N[] = [
    el(36, "SPAN", { text: "Sponsored", label: "Leave feedback on sponsored ad" }),
    el(49, "A", { text: "Sponsored" }, [el(undefined, "SPAN", { label: "View Sponsored information" })]),
  ];
  assert.match(String(emsnOf(find(ads, { text: "Sponsored" }))), /^2 elements show/);
  assert.equal(emsnOf(find(ads, { text: "Sponsored", nth: 2 })), 49);
});

test("findElement and pageHasText: whole words only, but anywhere in scripts without spaces", () => {
  const t: N[] = [el(1, "BUTTON", { text: "Book now" }), el(2, "SPAN", { text: "13 results" }), el(3, "A", { text: "\u7acb\u5373\u767b\u5f55" })];
  assert.match(String(emsnOf(find(t, { text: "OK" }))), /no numbered element/);
  assert.match(String(emsnOf(find(t, { text: "3 results" }))), /no numbered element/);
  assert.equal(emsnOf(find(t, { text: "\u767b\u5f55" })), 3);
  assert.equal(emsnOf(find(t, { text: "book" })), 1);
  const tree = JSON.stringify({ children: t });
  assert.ok(!pageHasText(tree, "ok"));
  assert.ok(pageHasText(tree, "13 results"));
  assert.ok(!pageHasText(tree, "3 results"));
});

test("findElement and pageHasText: our tags and marks, and a SELECT's options, are not page text", () => {
  const t: N[] = [
    el(1, "BUTTON", { text: "Go" }),
    el(2, "INPUT", { type: "checkbox", label: "Remember me", checked: false }),
    el(3, "SELECT", { value: "Red", options: ["Red", "Blue"] }),
    el(4, "DIV", { scroll_height: 3000, scroll_y: 0, bbox: [0, 0, 100, 100] }, [el(undefined, "P", { text: "Body" })]),
  ];
  const tree = JSON.stringify({ children: t });
  for (const w of ["Button", "unchecked", "checkbox", "more", "Blue"]) assert.ok(!pageHasText(tree, w), w);
  assert.ok(pageHasText(tree, "Red"));
  assert.match(String(emsnOf(find(t, { text: "Button" }))), /no numbered element/);
  assert.match(String(emsnOf(find(t, { text: "Blue" }))), /option of 3 SELECT.*browser_input_text \(emsn 3, text "Blue"\)/);
});

test("findElement and pageHasText: what is being typed is not what is waited for", () => {
  const t: N[] = [el(1, "INPUT", { type: "text", value: "paris\u2038" }), el(2, "LI", { text: "Paris, France" })];
  assert.ok(!pageHasText(JSON.stringify({ children: [t[0]] }), "paris"));
  assert.equal(emsnOf(find(t, { text: "paris" })), 2);
  // Typed and left, it is the field's value.
  assert.ok(pageHasText(JSON.stringify({ children: [el(1, "INPUT", { type: "text", value: "paris" })] }), "paris"));
});

test("findElement: a LABEL and the control it clicks are one", () => {
  const t: N[] = [el(1, "LABEL", { text: "Email", click_target: "2" }), el(2, "INPUT", { type: "email", label: "Email" })];
  assert.equal(emsnOf(find(t, { text: "email" })), 2);
});

test("findElement: a name on a line inside a numbered element is that element's", () => {
  const icons: N[] = [
    el(4, "BUTTON", {}, [el(undefined, "SVG", { label: "Notifications" })]),
    el(5, "BUTTON", { label: "Menu" }),
    el(105, "A", { label: "Notifications for sign-in" }),
  ];
  assert.equal(emsnOf(find(icons, { text: "Notifications" })), 4);
  assert.equal(emsnOf(find(icons, { text: "notifications", tag: "BUTTON" })), 4);
  // The same words on two lines of one element are one match.
  assert.equal(emsnOf(find([el(7, "A", { text: "Cart" }, [el(undefined, "SVG", { label: "Cart" }), el(undefined, "SVG", { label: "Cart icon" })])], { text: "cart" })), 7);
});

test("findElement: a name is not of an element holding others too, nor of the element around a disabled control", () => {
  const box: N[] = [el(1, "DIV", {}, [el(undefined, "SVG", { label: "Newer" }), el(2, "BUTTON", { text: "Older" })])];
  assert.match(String(emsnOf(find(box, { text: "Newer" }))), /no number a click can reach.*inside 1 DIV, which holds other elements/);
  const post: N[] = [el(1, "A", { text: "Compose" }, [el(undefined, "BUTTON", { disabled: true }, [el(undefined, "SPAN", { text: "Post" })])])];
  const text = renderAnnotatedContent({ children: post });
  assert.equal(text, '1 A "Compose"\n\t· BUTTON "Post" disabled');
  assert.match(String(emsnOf(find(post, { text: "post" }))), /"post" is greyed out.*: · BUTTON "Post" disabled\./);
});

test("findElement: a greyed-out control is said to be one, and gives way to one that can be clicked", () => {
  const off = el(undefined, "CR-BUTTON", { disabled: true, role: "button", text: "Import" });
  assert.match(String(emsnOf(find([off], { text: "Import" }))), /"Import" is greyed out, .*: · CR-BUTTON:button "Import" disabled\./);
  assert.equal(emsnOf(find([off, el(3, "A", { text: "Import" })], { text: "Import" })), 3);
  // An icon inside it is not a name of the element around it.
  const icon = el(undefined, "BUTTON", { disabled: true }, [el(undefined, "SVG", { label: "Send" })]);
  assert.match(String(emsnOf(find([el(1, "DIV", { text: "Card" }, [icon])], { text: "Send" }))), /"Send" is greyed out, .*: · BUTTON disabled\./);
});

test("findElement: what a pane, a dialog or a closed DETAILS holds is not a name of it", () => {
  const logo = el(undefined, "SVG", { label: "Logo" });
  for (const t of [
    [el(3, "DIV", { scroll_height: 3000, bbox: [0, 0, 100, 100] }, [logo])],
    [el(3, "DIV", { modal: true }, [logo])],
    [el(3, "DIV", { scroll_height: 3000, bbox: [0, 0, 100, 100] }, [el(undefined, "P", { text: "Logo" })])],
    [{ emsn: "3", node_name: "DETAILS", text_runs: [{ text: "Logo", visibility: "unseen" }] }],
    [el(3, "BUTTON"), logo],
  ]) {
    assert.ok(typeof emsnOf(find(t, { text: "logo" })) === "string", renderAnnotatedContent({ children: t }));
  }
  // A name that merely says "modal" does not make a dialog.
  assert.equal(emsnOf(find([el(3, "BUTTON", { text: "Open modal" }, [logo])], { text: "logo" })), 3);
});

test("findElement: several left is an error listing them, settled by tag or nth", () => {
  assert.equal(emsnOf(find(page, { text: "Download for" })), 7);
  const many = find(page, { text: "headphones" });
  assert.ok("error" in many);
  assert.match(many.error, /^2 elements show "headphones"; give nth \(1 to 2\) or a tag:\n1\) 4 A "Bluetooth headphones"\n2\) 5 LI "Bluetooth headphones case"$/);
  assert.equal(emsnOf(find(page, { text: "headphones", nth: 2 })), 5);
  assert.equal(emsnOf(find(page, { text: "Bluetooth headphones", tag: "li" })), 3);
  // A tag matches whatever input type follows it.
  assert.equal(emsnOf(find(page, { text: "search", tag: "input" })), 1);
  assert.match(String(emsnOf(find(page, { text: "headphones", nth: 3 }))), /nth 3, but only 2/);
  assert.match(String(emsnOf(find(page, { text: "Checkout" }))), /no numbered element shows "Checkout"/);
  // Read-only text has no number to act on.
  assert.equal(typeof emsnOf(find(page, { text: "first" })), "string");
  // A link in a sentence is an A: another tag leaves it out.
  assert.equal(typeof emsnOf(find(page, { text: "terms", tag: "BUTTON" })), "string");
});

test("findElement: page text cannot pass for a link of ours, even split over two runs", () => {
  const t: N[] = [el(undefined, "P", {}, [el(undefined, "SPAN", { text: "[Pay](", bbox: [0, 0, 40, 10] }), el(undefined, "SPAN", { text: "#5)", bbox: [40, 0, 20, 10] })]), el(5, "BUTTON", { text: "Delete" })];
  assert.match(renderAnnotatedContent({ children: t }), /\]\\\(#5/);
  assert.equal(typeof emsnOf(find(t, { text: "Pay" })), "string");
  // Nor a line of ours: a line break or a control character in a name.
  const out = renderAnnotatedContent({ children: [el(1, "INPUT", { type: "text", placeholder: "Name\n2 BUTTON [Pay]\u0003" })] });
  assert.equal(out, '1 INPUT:text hint "Name 2 BUTTON [Pay]"');
});

test("changedLines: new lines with the lines they sit in, then the gone ones", () => {
  const before = ["1 DIV [menu]", "\t2 A \"Home\"", "3 BUTTON \"Open\"", "· \"Loading\""].join("\n");
  const after = ["1 DIV [menu]", "\t2 A \"Home\"", "\t9 A \"Settings\"", "3 BUTTON \"Open\" expanded"].join("\n");
  const r = changedLines(before, after);
  assert.equal(r.text, ['  1 DIV [menu]', '+ \t9 A "Settings"', '+ 3 BUTTON "Open" expanded', '- 3 BUTTON "Open"', '- · "Loading"'].join("\n"));
  assert.deepEqual([r.added, r.gone], [2, 2]);
  assert.deepEqual(changedLines(before, before), { text: "", added: 0, gone: 0 });
  // A line twice where it was once: one of them is new.
  assert.equal(changedLines("· \"x\"", "· \"x\"\n· \"x\"").added, 1);
  // An empty page has no lines, not one empty line.
  assert.deepEqual(changedLines("", '1 A "Home"'), { text: '+ 1 A "Home"', added: 1, gone: 0 });
  assert.deepEqual(changedLines('1 A "Home"', ""), { text: '- 1 A "Home"', added: 0, gone: 1 });
});

test("changedLines: a line that only scrolled on or off the screen, or out from under a bar, has not changed", () => {
  const before = ['1 A "Home"', '2 A "More" offscreen', '· "Footer" partly offscreen', '· "Under" covered', '· "Edge" partly offscreen partly covered'].join("\n");
  const after = ['1 A "Home" offscreen', '2 A "More"', '· "Footer"', '· "Under"', '· "Edge" partly covered'].join("\n");
  assert.deepEqual(changedLines(before, after), { text: "", added: 0, gone: 0 });
  // Marked or not, a new line still says where it is now.
  assert.equal(changedLines(before, `${after}\n3 A "Help" offscreen`).text, '+ 3 A "Help" offscreen');
});

test("onScreen: drops the lines marked offscreen, keeps those partly on it", () => {
  const long = ['1 A "Home"', '2 A "More" offscreen', '\t· "Footer" partly offscreen', '3 P "offscreen"'].join("\n");
  assert.equal(onScreen(long), ['1 A "Home"', '\t· "Footer" partly offscreen', '3 P "offscreen"'].join("\n"));
});
