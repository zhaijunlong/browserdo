import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { installProgress, onInstallRecheck, paceMeter, setInstallStatus } from "../../src/install_status.js";
import { EMBIODY_INSTALLER_NAME } from "../../src/config.js";

const MB = 1024 * 1024;
const downloading = (received: number, total: number | null, pace?: number) =>
  setInstallStatus({ phase: "downloading", source: "GitHub", received, total, startedAt: 0, pace });

describe("install progress", () => {
  afterEach(() => {
    setInstallStatus({ phase: "idle" });
    onInstallRecheck(async () => {});
  });

  it("says nothing when nothing is being installed", () => {
    assert.equal(installProgress(), null);
  });

  it("gives MB done, MB in all and the time left, install included, rounded down", () => {
    // 47 of 141 MB at 1 MB/s: 94 s more, plus 15 s to install, is 109 s.
    downloading(47 * MB, 141 * MB, MB);
    assert.match(installProgress()!, /from GitHub \(47 of 141 MB, about 1 min left, the install after it included\)/);
    downloading(140 * MB, 141 * MB, 2 * MB);
    assert.match(installProgress()!, /\(140 of 141 MB, under a minute left/);
  });

  it("says to check again when it should be ready, but in 30 s at most", () => {
    downloading(47 * MB, 141 * MB, MB);
    assert.match(installProgress()!, /browser_status in about 30 s; it is often ready sooner/);
    downloading(140 * MB, 141 * MB, 10 * MB);
    assert.match(installProgress()!, /about 15 s/);
  });

  it("gives no time left before there is a pace to go by, while stalled, or without a size", () => {
    downloading(2 * MB, 141 * MB);
    assert.match(installProgress()!, /\(2 of 141 MB, usually a minute or two in all, .*about 15 s/);
    downloading(50 * MB, 141 * MB, 0);
    assert.match(installProgress()!, /\(50 of 141 MB, usually a minute or two/);
    downloading(10 * MB, null, MB);
    assert.match(installProgress()!, /\(10 MB so far, usually a minute or two/);
  });

  it("says when it is installing, and when to check", () => {
    setInstallStatus({ phase: "installing" });
    assert.match(installProgress()!, /being installed.*browser_status in about 15 s/);
  });

  it("while another BrowserDo installs, says to check in 30 s", () => {
    setInstallStatus({ phase: "elsewhere" });
    assert.match(installProgress()!, /Another BrowserDo.*browser_status in about 30 s/);
  });

  it("after a failure gives the reason and a manual download", () => {
    setInstallStatus({ phase: "failed", error: "GitHub: fetch failed; cnb: HTTP 503" });
    const text = installProgress()!;
    assert.match(text, /failed: GitHub: fetch failed; cnb: HTTP 503\. browser_status with install: true tries again/);
    assert.ok(text.endsWith(EMBIODY_INSTALLER_NAME));
  });
});

describe("download pace", () => {
  it("leaves out the slow first seconds of connecting", () => {
    const pace = paceMeter(0);
    // 1 MB in the first 3 s, then 3 MB/s.
    assert.equal(pace(1 * MB, 2_900), undefined);
    assert.equal(pace(1 * MB, 3_000), undefined);
    assert.equal(pace(4 * MB, 4_000), undefined);
    assert.equal(pace(7 * MB, 5_000), 3 * MB);
  });

  it("goes by the last 5 s once there are more", () => {
    const pace = paceMeter(0);
    // 1 MB/s from 3 s to 8 s, then 4 MB/s.
    for (let t = 3; t <= 8; t++) pace((t - 3) * MB, t * 1000);
    let received = 5 * MB;
    let last: number | undefined;
    for (let t = 9; t <= 13; t++) last = pace((received += 4 * MB), t * 1000);
    assert.equal(last, 4 * MB);
  });
});
