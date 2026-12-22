import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, statSync, unlinkSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BROWSERDO_DATA_DIR } from "./config.js";

/**
 * Where the Unix sockets go. A Mac binds no socket path over 104 bytes, which BrowserDo's folder
 * reaches with a long user name; so there, as Chrome does for its SingletonSocket, the user's own
 * temp folder: short, private, and the same for every process, whatever TMPDIR says.
 */
const SOCKET_DIR = process.platform === "darwin" ? darwinUserTempDir() ?? BROWSERDO_DATA_DIR : BROWSERDO_DATA_DIR;

function darwinUserTempDir(): string | null {
  try {
    return execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * One install of the browser at a time across BrowserDo processes: Claude Desktop starts the
 * server twice (a probe, then the real one), and two clients can start together. Run at the same
 * time, two installers fail each other (75075). The lock is a named pipe on Windows, which the
 * system drops when its process dies, even when killed mid-download; elsewhere a Unix socket in
 * SOCKET_DIR, whose file a killed holder leaves behind (see acquireInstallLock).
 */
export const INSTALL_LOCK_PIPE = process.platform === "win32"
  ? `\\\\.\\pipe\\browserdo-install-${os.userInfo().username.replace(/[^\w.-]/g, "_")}`
  : path.join(SOCKET_DIR, "browserdo-install.sock");

/**
 * One start of a browser at a time, per user data folder: two BrowserDo processes starting it
 * together, the second start opens a window in the first one's browser.
 */
export function launchLockPipe(userDataDir: string): string {
  const tag = createHash("sha256").update(userDataDir.toLowerCase()).digest("hex").slice(0, 12);
  return process.platform === "win32"
    ? `\\\\.\\pipe\\browserdo-launch-${os.userInfo().username.replace(/[^\w.-]/g, "_")}-${tag}`
    : path.join(SOCKET_DIR, `browserdo-launch-${tag}.sock`);
}

/**
 * Take the lock, or null when another process holds it; call release() when done. Whoever
 * connects to the pipe is sent describe(), so processes waiting can show the holder's progress.
 */
export async function acquireInstallLock(
  describe: () => string = () => "",
  pipe = INSTALL_LOCK_PIPE,
): Promise<{ release(): void } | null> {
  if (process.platform !== "win32") mkdirSync(path.dirname(pipe), { recursive: true });
  const listen = (): Promise<{ release(): void } | null | "in use"> =>
    new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        socket.on("error", () => {});
        socket.end(describe());
      });
      server.once("error", (error: NodeJS.ErrnoException) => {
        // EEXIST on a Mac when another process makes the socket file at the same moment.
        if (error.code === "EADDRINUSE" || error.code === "EEXIST") resolve("in use");
        else reject(error);
      });
      server.listen(pipe, () => {
        server.unref();
        resolve({ release: () => server.close() });
      });
    });
  const first = await listen();
  if (first !== "in use" || process.platform === "win32") return first === "in use" ? null : first;
  // A socket file nobody answers on was left by a holder that was killed: take it over, one taker
  // at a time. Two at once could each find it dead, and the later one delete the socket the earlier
  // one had just made: both would hold the lock.
  const guard = `${pipe}.takeover`;
  let fd: number;
  try {
    fd = openSync(guard, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Another taker is at it; a guard older than any takeover takes was left by a killed one.
    try {
      if (Date.now() - statSync(guard).mtimeMs > 10_000) unlinkSync(guard);
    } catch {
      // Gone meanwhile.
    }
    return null;
  }
  try {
    if (await answers(pipe)) return null;
    try {
      unlinkSync(pipe);
    } catch {
      // Already gone.
    }
    const second = await listen();
    return second === "in use" ? null : second;
  } finally {
    closeSync(fd);
    unlinkSync(guard);
  }
}

function answers(pipe: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(pipe);
    socket.setTimeout(1_000, () => {
      socket.destroy();
      resolve(true); // Slow, but there.
    });
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

/** What the lock's holder sends, or null when nobody holds it or it does not answer within a second. */
export function readInstallLock(pipe = INSTALL_LOCK_PIPE): Promise<string | null> {
  return new Promise((resolve) => {
    let text = "";
    const socket = net.connect(pipe);
    socket.setTimeout(1_000, () => socket.destroy());
    socket.on("data", (chunk) => (text += chunk));
    socket.on("end", () => resolve(text));
    socket.on("error", () => resolve(null));
    socket.on("close", () => resolve(null));
  });
}
