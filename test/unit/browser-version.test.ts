import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkEmbiodyVersion,
  compareVersions,
  FULL_EMBIODY_VERSION,
  MIN_EMBIODY_VERSION,
  parseEmbiodyVersion,
  withUpdateNote,
} from "../../src/browser_version.js";

describe("the Embiody version check", () => {
  it("reads the Embiody part of /json/version, not the Chrome part", () => {
    assert.equal(parseEmbiodyVersion("Chrome/156.0.8078.12 Embiody/0.9.0.4"), "0.9.0.4");
    assert.equal(parseEmbiodyVersion("Chrome/156.0.8078.12"), undefined);
    assert.equal(parseEmbiodyVersion(undefined), undefined);
  });

  it("compares part by part as numbers", () => {
    assert.equal(compareVersions("0.9.0.10", "0.9.0.4"), 1, "10 > 4, not as text");
    assert.equal(compareVersions("0.9.0.4", "0.9.0.4"), 0);
    assert.equal(compareVersions("0.9.1", "0.9.0.4"), 1, "a missing part counts as 0");
    assert.equal(compareVersions("0.8.9.99", "0.9.0.0"), -1);
    assert.equal(compareVersions("1.0.0", "0.9.7"), 1);
  });

  it("takes a test build for the version it is of", () => {
    assert.equal(compareVersions("1.0.0-e2e.2", "1.0.0"), 0);
    assert.equal(compareVersions("1.0.0-e2e.2", "0.9.7"), 1);
    assert.equal(compareVersions("1.0.1", "1.0.0-e2e.2"), 1);
  });

  it("accepts the minimum and newer, refuses older and unreadable", () => {
    assert.deepEqual(checkEmbiodyVersion(`Chrome/156.0.8078.12 Embiody/${MIN_EMBIODY_VERSION}`), { ok: true, version: MIN_EMBIODY_VERSION });
    assert.deepEqual(checkEmbiodyVersion("Chrome/157.0.1.1 Embiody/1.0.0.0"), { ok: true, version: "1.0.0.0" });

    const old = checkEmbiodyVersion("Chrome/156.0.8078.12 Embiody/0.9.0.2");
    assert.ok(!old.ok && old.tooOld);
    assert.match(old.message, new RegExp(`0\\.9\\.0\\.2.*${MIN_EMBIODY_VERSION.replace(/\./g, "\\.")}`));
    assert.match(old.message, /chrome:\/\/settings\/help.*restart the browser: BrowserDo checks again when it reconnects/);

    const unknown = checkEmbiodyVersion("Chrome/156.0.8078.12");
    assert.ok(!unknown.ok && !unknown.tooOld);
    assert.match(unknown.message, /Could not read the Embiody version/);
  });
});

describe("a refusal of something the browser does not know", () => {
  // As Embiody 0.9.0.5 words them.
  const refusals = [
    "'Embiody.browserChooseFiles' wasn't found",
    'Embiody.browserInputText has no parameter "method". Its parameters: text. Nothing was done: a name the command does not know is refused, not ignored.',
    'targets[0].tabs[0] has no field "returnLinks". Its fields: tabId.',
    'Embiody.browserGetWindowInfo takes no parameters, and was sent "verbose".',
    'unknown action "accept"; this build knows allowOnce, allow, deny, dismiss, ignore',
    '"meta+A": "meta" is not a modifier. Join Control, Shift or Alt to a key with "+", as in "Control+A". Nothing was pressed.',
    '"Meta+A": "Meta" is not a modifier. Join Control, Shift or Alt to a key with "+", as in "Control+A". Nothing was pressed.',
  ];

  it("ends by saying to update a browser older than the one with everything", () => {
    for (const refusal of refusals) {
      const said = withUpdateNote(refusal, "0.9.0.5");
      assert.ok(said.startsWith(`${refusal.replace(/\.$/, "")}. This Embiody is 0.9.0.5; it takes ${FULL_EMBIODY_VERSION} or newer. `), said);
      assert.match(said, /update it at chrome:\/\/settings\/help and restart it/);
    }
    assert.notEqual(withUpdateNote(refusals[0], "0.9.8.5"), refusals[0], "the last one before it");
  });

  it("is left as it is from that browser on", () => {
    for (const version of [FULL_EMBIODY_VERSION, "1.0.0.10", "1.0.1.0"]) assert.equal(withUpdateNote(refusals[0], version), refusals[0], version);
  });

  it("leaves every other failure as it is", () => {
    for (const text of [
      "Invalid parameters: emsn: integer value expected",
      "Tab 5 not found",
      "emsn 9 is not in this page's latest snapshot, a-1. Take a new one.",
      '"Foo+A": "Foo" is not a modifier. Join Control, Shift or Alt to a key with "+", as in "Control+A". Nothing was pressed.',
      '"Meta" is not a key this command presses. Keys: ArrowUp. Nothing was pressed.',
    ]) assert.equal(withUpdateNote(text, "0.9.0.5"), text);
  });
});
