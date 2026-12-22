import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { acquireInstallLock, readInstallLock } from "../../src/install_lock.js";

const pipe = process.platform === "win32"
  ? `\\\\.\\pipe\\browserdo-install-test-${process.pid}`
  : path.join(mkdtempSync(path.join(os.tmpdir(), "browserdo-lock-")), "install.sock");
if (process.platform !== "win32") after(() => rmSync(path.dirname(pipe), { recursive: true, force: true }));

describe("install lock", () => {
  it("is held by one taker at a time and free again once released", async () => {
    const first = await acquireInstallLock(undefined, pipe);
    assert.ok(first);
    assert.equal(await acquireInstallLock(undefined, pipe), null);
    first.release();
    const again = await acquireInstallLock(undefined, pipe);
    assert.ok(again);
    again.release();
  });

  it("sends what its holder describes to whoever asks, and nothing once free", async () => {
    let received = 5;
    const lock = await acquireInstallLock(() => JSON.stringify({ phase: "downloading", received }), pipe);
    assert.ok(lock);
    received = 47;
    assert.deepEqual(JSON.parse((await readInstallLock(pipe))!), { phase: "downloading", received: 47 });
    lock.release();
    assert.equal(await readInstallLock(pipe), null);
  });

  it("is freed when its holder is killed", async () => {
    const code = `require("node:net").createServer().listen(${JSON.stringify(pipe)}, () => console.log("held"))`;
    const holder = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    assert.equal(await acquireInstallLock(undefined, pipe), null);
    holder.kill();
    await new Promise((resolve) => holder.once("exit", resolve));
    const lock = await acquireInstallLock(undefined, pipe);
    assert.ok(lock);
    lock.release();
  });

  // A killed holder leaves its socket file behind; several processes finding it at once must not all take it.
  it("goes to one taker when several find a killed holder's socket at once", { skip: process.platform === "win32" && "a pipe leaves no file" }, async () => {
    const module = JSON.stringify(new URL("../../src/install_lock.js", import.meta.url).href);
    for (let round = 0; round < 5; round++) {
      const held = spawn(process.execPath, ["-e", `require("node:net").createServer().listen(${JSON.stringify(pipe)}, () => console.log("held"))`], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      await new Promise((resolve) => held.stdout.once("data", resolve));
      held.kill("SIGKILL");
      await new Promise((resolve) => held.once("exit", resolve));
      const code = `const { acquireInstallLock } = await import(${module}); const lock = await acquireInstallLock(undefined, ${JSON.stringify(pipe)}); console.log(lock ? "got" : "none"); setTimeout(() => lock?.release(), 1500);`;
      const takers = Array.from({ length: 4 }, () =>
        spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] }),
      );
      const said = await Promise.all(
        takers.map((t) => new Promise<string>((resolve) => {
          t.stdout.once("data", (d) => resolve(String(d).trim()));
          t.once("exit", (code) => resolve(`exit ${code}`));
        })),
      );
      await Promise.all(takers.map((t) => new Promise((resolve) => t.once("exit", resolve))));
      assert.equal(said.filter((w) => w === "got").length, 1, `round ${round}: ${said.join(" ")}`);
    }
  });
});
