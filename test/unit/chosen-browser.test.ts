import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

// The browser a person clicked Connect in, as the entry names it. config.ts reads these once when
// it loads, so they are set before importing it.
const home = mkdtempSync(path.join(os.tmpdir(), "browserdo-chosen-"));
const dir = path.join(home, "User Data");
mkdirSync(path.join(dir, "Profile 1"), { recursive: true });
delete process.env.EMBIODY_USER_DATA_DIR;
delete process.env.EMBIODY_EXE_PATH;
process.env.LOCALAPPDATA = home;
process.env.EMBIODY_DEBUG_LOG = path.join(home, "debug.log");
process.env.EMBIODY_BROWSER_EXE = process.execPath;
process.env.EMBIODY_BROWSER_USER_DATA_DIR = dir;
process.env.EMBIODY_BROWSER_PROFILE = "Profile 1";
const { EMBIODY_USER_DATA_DIR, SHARED_PROFILE, browserProfile, chosenBrowser } = await import("../../src/config.js");
const { readBrowserArgs } = await import("../../src/browser_args.js");
const { sharedLaunchArgs } = await import("../../src/embiody-browser.js");

after(() => rmSync(home, { recursive: true, force: true }));

describe("the browser the entry names", () => {
  it("is still the person's own browser, on the folder and profile named", () => {
    assert.equal(SHARED_PROFILE, true);
    assert.equal(EMBIODY_USER_DATA_DIR, dir);
    assert.equal(browserProfile(), "Profile 1");
    assert.deepEqual(sharedLaunchArgs(), [`--user-data-dir=${dir}`, "--profile-directory=Profile 1"]);
  });

  it("is the installed one on the default folder and Default when none is named", () => {
    assert.equal(chosenBrowser({}), null);
    assert.equal(browserProfile({}), "Default");
    assert.deepEqual(sharedLaunchArgs(null), ["--profile-directory=Default"]);
  });

  it("falls back to that when its exe is gone, or only part of it is named", () => {
    const named = { EMBIODY_BROWSER_USER_DATA_DIR: dir, EMBIODY_BROWSER_PROFILE: "Profile 1" };
    assert.equal(chosenBrowser({ ...named, EMBIODY_BROWSER_EXE: path.join(home, "gone.exe") }), null);
    assert.equal(chosenBrowser(named), null);
    assert.deepEqual(chosenBrowser({ ...named, EMBIODY_BROWSER_EXE: process.execPath }), {
      exe: process.execPath,
      userDataDir: dir,
      profile: "Profile 1",
    });
  });

  it("is Default when the profile's folder is gone, as when the person deleted it", () => {
    const named = { EMBIODY_BROWSER_EXE: process.execPath, EMBIODY_BROWSER_USER_DATA_DIR: dir };
    assert.equal(chosenBrowser({ ...named, EMBIODY_BROWSER_PROFILE: "Gone" })?.profile, "Default");
    assert.equal(browserProfile({ ...named, EMBIODY_BROWSER_PROFILE: "Gone" }), "Default");
    assert.deepEqual(sharedLaunchArgs(chosenBrowser({ ...named, EMBIODY_BROWSER_PROFILE: "Gone" })), [
      `--user-data-dir=${dir}`,
      "--profile-directory=Default",
    ]);
  });

  it("comes from the command line the entry runs", () => {
    const env: Record<string, string> = {};
    readBrowserArgs(
      ["--transport", "stdio", "--browser-exe", "C:/path/to/embiody.exe", "--browser-user-data-dir", "C:/path/to/data", "--browser-profile", "Work"],
      env,
    );
    assert.deepEqual(env, {
      EMBIODY_BROWSER_EXE: "C:/path/to/embiody.exe",
      EMBIODY_BROWSER_USER_DATA_DIR: "C:/path/to/data",
      EMBIODY_BROWSER_PROFILE: "Work",
    });
  });
});
