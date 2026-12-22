import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import http from "node:http";
import { fileURLToPath } from "node:url";
import express from "express";
import type { CdpClient } from "../../src/cdp-client.js";
import { createSseApp, listenSse } from "../../src/sse.js";

/**
 * The SSE endpoint has no authentication, so neither another machine on the network nor a web
 * page open in the user's browser (directly or through DNS rebinding) may reach it.
 */

/** POST to /messages with chosen Host and Origin; past the guards it answers 400 (no such session). */
function post(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method: "POST", path: "/messages?sessionId=none", headers: { "Content-Type": "application/json", ...headers } },
      (res) => { res.resume(); resolve(res.statusCode ?? 0); },
    );
    req.once("error", reject);
    req.end("{}");
  });
}

describe("who may call the SSE server", () => {
  it("refuses a foreign Origin or Host, lets local ones and requests without Origin through", async (t) => {
    const server = listenSse(createSseApp({ setClientInfo() {} } as unknown as CdpClient), 0);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    t.after(() => server.close());
    const { port } = server.address() as AddressInfo;
    const host = `127.0.0.1:${port}`;

    assert.equal(await post(port, { Host: host }), 400, "no Origin (a command-line client)");
    for (const origin of ["http://localhost:6274", "http://127.0.0.1", "https://[::1]:8080"]) {
      assert.equal(await post(port, { Host: host, Origin: origin }), 400, origin);
    }
    for (const origin of ["https://evil.example", "null", "http://localhost.evil.example", "file://localhost"]) {
      assert.equal(await post(port, { Host: host, Origin: origin }), 403, origin);
    }
    assert.equal(await post(port, { Host: `evil.example:${port}` }), 403, "rebound Host");
    assert.equal(await post(port, { Host: `localhost:${port}` }), 400, "localhost Host");
  });
});

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 500 });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
  });
}

describe("the SSE server's address", () => {
  it("listens on loopback only, not on this machine's network addresses", async (t) => {
    const server = listenSse(express(), 0);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    t.after(() => server.close());
    const { address, port } = server.address() as AddressInfo;
    assert.equal(address, "127.0.0.1");
    assert.equal(await connects("127.0.0.1", port), true);

    const lanAddresses = Object.values(os.networkInterfaces())
      .flat()
      .filter((a) => a && !a.internal && a.family === "IPv4")
      .map((a) => a!.address);
    for (const lan of lanAddresses) {
      assert.equal(await connects(lan, port), false, `reachable on ${lan}`);
    }
  });
});

it("stdio starts without loading express", () => {
  const script = `await import(${JSON.stringify(new URL("../../src/server.js", import.meta.url).href)});
    const { createRequire } = await import("node:module");
    const loaded = Object.keys(createRequire(import.meta.url).cache);
    console.log(loaded.some((f) => /node_modules.ajv./.test(f)), loaded.some((f) => /node_modules.express./.test(f)));
    process.exit(0);`;
  // ajv, which the MCP SDK loads, shows that the list holds what was loaded.
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: path.dirname(fileURLToPath(import.meta.url)), encoding: "utf8" });
  assert.equal(out.trim(), "true false");
});
