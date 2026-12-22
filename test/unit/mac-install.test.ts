import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { installFromDmg, verifyDmgSignature } from "../../src/embiody-browser.js";
import { findMacAppById, installedMacExe } from "../../src/mac_app.js";

const notMac = process.platform !== "darwin" && "Mac only";
const dir = mkdtempSync(path.join(tmpdir(), "bd-mac-install-"));
after(() => rmSync(dir, { recursive: true, force: true }));

describe("finding an installed Embiody.app", () => {
  it("takes the first folder that has one, and nothing for a bundle without its program", () => {
    const [a, b] = [path.join(dir, "a"), path.join(dir, "b")];
    mkdirSync(path.join(a, "Embiody.app", "Contents"), { recursive: true });
    mkdirSync(path.join(b, "Embiody.app", "Contents", "MacOS"), { recursive: true });
    writeFileSync(path.join(b, "Embiody.app", "Contents", "MacOS", "Embiody"), "");
    assert.equal(installedMacExe([a, b]), path.join(b, "Embiody.app", "Contents", "MacOS", "Embiody"));
    assert.equal(installedMacExe([a]), null);
  });
});

describe("finding an Embiody.app that was moved or renamed", { skip: notMac }, () => {
  const ID = "com.embiody.Embiody";
  const bundle = (dir: string, name: string, { id = ID, version = "0.9.8.0", program = true } = {}) => {
    const app = path.join(dir, name);
    mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
    if (program) writeFileSync(path.join(app, "Contents", "MacOS", "Embiody"), "");
    const versionKey = version ? `<key>CFBundleShortVersionString</key><string>${version}</string>` : "";
    writeFileSync(
      path.join(app, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string>` +
        `<key>CFBundleExecutable</key><string>Embiody</string>${versionKey}</dict></plist>`,
    );
    return app;
  };

  /** Signed by Embiody's team unless its name says it is a developer's build. */
  const signer = async (app: string) => (app.includes("dev build") ? null : "56HJV346NY");
  // The fixtures are in the temporary folder, which the search passes by unless told otherwise.
  const find = (dirs: string[], spotlight: string[], more: { minVersion?: string; asideDirs?: string[] } = {}) =>
    findMacAppById({ dirs, spotlight: async () => spotlight, team: signer, asideDirs: [], ...more });

  it("takes a renamed bundle at the top of an Applications folder by its bundle id, else asks Spotlight", async () => {
    const apps = path.join(dir, "moved-apps");
    bundle(apps, "Other.app", { id: "com.embiody.EmbiodyHelper" });
    bundle(apps, "No program.app", { program: false });
    const elsewhere = bundle(path.join(dir, "Downloads"), "Embiody.app");
    const notEmbiody = bundle(path.join(dir, "Downloads"), "Other.app", { id: "com.example.Other" });
    assert.equal(await find([apps], [notEmbiody, elsewhere]), elsewhere);
    assert.equal(await find([apps], [notEmbiody]), null);
    const renamed = bundle(apps, "Embiody 2.app");
    assert.equal(await find([path.join(dir, "none"), apps], [elsewhere]), renamed);
  });

  it("passes by a developer's build, and copies in the Trash, a hidden folder or a temporary folder", async () => {
    const apps = path.join(dir, "set-aside");
    const dev = bundle(apps, "dev build.app");
    const partial = bundle(apps, ".Embiody.app.browserdo-1");
    const trashed = bundle(path.join(dir, ".Trash"), "Embiody.app");
    const mounted = bundle(path.join(dir, "embiody-dmg-x"), "Embiody.app");
    assert.equal(await find([apps], [dev, partial, trashed]), null);
    assert.equal(await find([], [mounted]), mounted);
    // A folder, not a prefix of the name.
    assert.equal(await find([], [mounted], { asideDirs: [path.join(dir, "embiody-dmg")] }), mounted);
    assert.equal(await find([], [mounted], { asideDirs: [path.join(dir, "embiody-dmg-x")] }), null);
    // Spotlight gives /private/var/folders/… for the temporary folder os.tmpdir() calls /var/folders/….
    assert.equal(await findMacAppById({ dirs: [], spotlight: async () => [mounted, realpathSync(mounted)], team: signer }), null);
  });

  it("passes by a copy older than the version the browser's record names", async () => {
    const old = bundle(path.join(dir, "versions"), "Embiody old.app", { version: "0.9.7.0" });
    const same = bundle(path.join(dir, "versions"), "Embiody same.app");
    const unknown = bundle(path.join(dir, "versions"), "Embiody unknown.app", { version: "" });
    assert.equal(await find([], [old, unknown, same], { minVersion: "0.9.8.0" }), same);
    assert.equal(await find([], [old, unknown], { minVersion: "0.9.8.0" }), null);
    assert.equal(await find([], [old], { minVersion: "0.9.7" }), old);
    assert.equal(await find([], [old]), old);
  });

  it("reads no team from an ad hoc signature, as a developer's build has", async () => {
    const app = bundle(path.join(dir, "adhoc"), "Embiody.app");
    copyFileSync("/usr/bin/true", path.join(app, "Contents", "MacOS", "Embiody"));
    execFileSync("codesign", ["--force", "-s", "-", app]);
    assert.equal(await find([], [app]), app);
    assert.equal(await findMacAppById({ dirs: [], spotlight: async () => [app], asideDirs: [] }), null);
  });

  it("passes by one on a mounted disk, as the installer's dmg is", async () => {
    const image = path.join(dir, "disk.dmg");
    execFileSync("hdiutil", ["create", "-quiet", "-size", "2m", "-fs", "HFS+", "-volname", "bd-mac-install", image]);
    const out = execFileSync("diskutil", ["image", "attach", "--mountOptions", "nobrowse", image], { encoding: "utf8" });
    const volume = out.slice(out.indexOf("/Volumes/")).split("\n")[0].trim();
    try {
      const mounted = bundle(volume, "Embiody.app");
      assert.equal(await findMacAppById({ dirs: [], spotlight: async () => [mounted], team: signer }), null);
    } finally {
      execFileSync("diskutil", ["eject", volume]);
    }
  });
});

describe("the dmg's signature, checked by codesign", { skip: notMac }, () => {
  it("refuses Node: signed by Apple's Developer ID, but another team", async () => {
    await assert.rejects(verifyDmgSignature(process.execPath), /not opened: it is not signed by Embiody's Apple team/);
  });

  it("refuses an unsigned file", async () => {
    const file = path.join(dir, "Embiody $(whoami) 'x'.dmg");
    writeFileSync(file, "not a disk image");
    await assert.rejects(verifyDmgSignature(file), /not opened/);
  });
});

/** A real dmg made by publish_mac.py on this machine, when there is one: EMBIODY_TEST_DMG names it. */
const dmg = process.env.EMBIODY_TEST_DMG;
describe("installing from a real dmg", { skip: process.platform !== "darwin" || !dmg ? "needs EMBIODY_TEST_DMG on a Mac" : false }, () => {
  it("accepts its signature, and copies the app, signed and without the download mark on any file, to a folder it can write, over a shell left there", async () => {
    // Marked as downloaded, as BrowserDo's own download may be: every file mounted from it carries the mark.
    const copy = path.join(dir, "downloaded.dmg");
    copyFileSync(dmg!, copy);
    execFileSync("xattr", ["-w", "com.apple.quarantine", "0081;00000000;BrowserDo test;", copy]);
    await verifyDmgSignature(copy);
    const [locked, home] = [path.join(dir, "Applications"), path.join(dir, "home", "Applications")];
    mkdirSync(locked);
    // A shell left where it goes, without its program: replaced, not in the way.
    mkdirSync(path.join(home, "Embiody.app", "Contents"), { recursive: true });
    writeFileSync(path.join(home, "Embiody.app", "Contents", "left-over"), "");
    chmodSync(locked, 0o555);
    try {
      await installFromDmg(copy, [locked, home]);
    } finally {
      chmodSync(locked, 0o755);
    }
    const app = path.join(home, "Embiody.app");
    assert.equal(installedMacExe([locked, home]), path.join(app, "Contents", "MacOS", "Embiody"));
    execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
    assert.doesNotMatch(execFileSync("xattr", ["-r", app], { encoding: "utf8" }), /com\.apple\.quarantine/);
    assert.ok(!existsSync(path.join(home, `.Embiody.app.browserdo-${process.pid}`)), "no partial copy left");
    assert.ok(!existsSync(path.join(home, `.Embiody.app.old-${process.pid}`)), "the old shell is gone");
    assert.ok(!existsSync(path.join(app, "Contents", "left-over")));
    assert.doesNotMatch(execFileSync("hdiutil", ["info"], { encoding: "utf8" }), /bd-mac-install|embiody-dmg-/, "the dmg is detached");
  });
});
