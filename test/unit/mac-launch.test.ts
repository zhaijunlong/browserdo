import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

// Read when config loads: a temp home (and so BrowserDo's folder), install record, profile and a
// configured program that is there but cannot be run.
const dir = mkdtempSync(path.join(os.tmpdir(), "bd-mac-launch-"));
const record = path.join(dir, "installation.json");
const program = path.join(dir, "not-runnable");
writeFileSync(program, "");
chmodSync(program, 0o644);
Object.assign(process.env, {
  HOME: dir,
  EMBIODY_INSTALLATION_FILE: record,
  EMBIODY_EXE_PATH: program,
  EMBIODY_USER_DATA_DIR: path.join(dir, "profile"),
});
const { ensureEmbiodyBrowser, recordedExe } = await import("../../src/embiody-browser.js");
const { browserSystem } = await import("../../src/config.js");
const { INSTALL_LOCK_PIPE, launchLockPipe } = await import("../../src/install_lock.js");
after(() => rmSync(dir, { recursive: true, force: true }));

describe("the browser the install record names", { skip: browserSystem() !== "mac" && "Mac only" }, () => {
  it("is the program in its .app, and none when the .app has no program or there is no record", async () => {
    const app = path.join(dir, "Embiody.app");
    mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
    writeFileSync(record, JSON.stringify({ app }));
    assert.equal(await recordedExe(), null);
    writeFileSync(path.join(app, "Contents", "MacOS", "Embiody"), "");
    assert.equal(await recordedExe(), path.join(app, "Contents", "MacOS", "Embiody"));
    rmSync(record);
    assert.equal(await recordedExe(), null);
  });
});

describe("a program that cannot start", { skip: process.platform === "win32" && "started another way on Windows" }, () => {
  it("is reported, and BrowserDo goes on", async () => {
    await assert.rejects(ensureEmbiodyBrowser(), /EACCES/);
  });
});

describe("the lock sockets", { skip: process.platform !== "darwin" && "Mac only" }, () => {
  it("stay under the Mac's 104-byte limit, however long the home folder's path", () => {
    for (const pipe of [INSTALL_LOCK_PIPE, launchLockPipe(path.join(dir, "x".repeat(200)))]) {
      assert.ok(!pipe.startsWith(dir), pipe);
      assert.ok(Buffer.byteLength(pipe) < 104, pipe);
    }
  });
});
