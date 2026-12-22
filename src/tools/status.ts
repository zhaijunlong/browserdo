import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CdpClient } from "../cdp-client.js";
import { CONNECTIONS_OFF_MESSAGE, connectionsTurnedOff } from "../embiody-browser.js";
import { answerReinstall } from "../install_record.js";
import { installProgress, recheckFailedInstall } from "../install_status.js";

export function registerStatusTool(server: McpServer, cdp: CdpClient): void {
  server.tool(
    "browser_status",
    "Say whether the browser is ready, without doing anything in it. On first use BrowserDo " +
      "downloads and installs the Embiody browser, which usually takes a minute or two; until then every " +
      "other tool replies with the progress instead of acting, and this one reports it.",
    {
      install: z.boolean().optional().describe(
        "Only when BrowserDo has asked, after the person uninstalled the browser, whether to install it again: their " +
          "answer. true also tries again after an install failed.",
      ),
    },
    async ({ install }) => {
      await recheckFailedInstall();
      const text =
        (install !== undefined ? await answerReinstall(install) : null) ??
        installProgress() ??
        cdp.versionProblem ??
        (cdp.isConnected
          ? "The Embiody browser is ready."
          : connectionsTurnedOff()
            ? CONNECTIONS_OFF_MESSAGE
            : "The Embiody browser is installed but not connected yet; the next tool that needs " +
              "it starts it, or says why it cannot.");
      return { content: [{ type: "text" as const, text }] };
    },
  );
}
