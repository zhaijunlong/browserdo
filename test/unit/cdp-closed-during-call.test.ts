import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callBegan, CdpClient } from "../../src/cdp-client.js";

describe("a browser closed during a tool call", () => {
  const lost = (at: number) => {
    let starts = 0;
    const cdp = new CdpClient("127.0.0.1", 1, {
      currentPort: () => null,
      ensureRunning: async () => {
        starts++;
        throw new Error("not started in this test");
      },
    });
    (cdp as unknown as { lostAt: number }).lostAt = at;
    return { cdp, starts: () => starts };
  };

  it("is not started again by that call's later commands", async () => {
    const { cdp, starts } = lost(Date.now());
    await callBegan.run(Date.now() - 1_000, () =>
      assert.rejects(cdp.sendCommand("Embiody.browserTakeSnapshot"), /closed during this call; the next call starts it again/),
    );
    assert.equal(starts(), 0);
  });

  it("is started by the next call, and by commands outside any call", async () => {
    const { cdp, starts } = lost(Date.now() - 5_000);
    await callBegan.run(Date.now(), () => assert.rejects(cdp.sendCommand("Embiody.browserTakeSnapshot"), /not started in this test/));
    await assert.rejects(cdp.sendCommand("Embiody.browserTakeSnapshot"), /not started in this test/);
    assert.equal(starts(), 2);
  });
});
