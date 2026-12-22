import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CdpClient } from "./cdp-client.js";
import { refuseUnknownArgs } from "./strict_args.js";
import { withInstallNotice } from "./install_notice.js";
import { appendDebugLog } from "./logger.js";
import { canInstall, installChecked, installProgress, recheckFailedInstall } from "./install_status.js";
import { registerAllTools } from "./tools/index.js";
import { instructionsFor } from "./server_instructions.js";
import { noneUnknown, unknownValuesNote, withUnknownValues, type Unknown } from "./unknown_values.js";
import { latestBrowserDo, newerBrowserDo, packaging, updateHow, updateNote, updateReminder, whenLatestFound } from "./update_check.js";

/**
 * Tools that change nothing, declared so: Codex asks the person before every call of a tool not
 * declared read-only, unless its config says otherwise.
 */
const READ_ONLY = new Set([
  "browser_status", "browser_take_snapshot", "browser_read_pages", "browser_get_window_info",
  "browser_wait", "browser_list_files", "browser_list_downloads",
]);

/** Tools that work without the browser, so they still run while it is being installed. */
const NO_BROWSER_NEEDED = new Set(["browser_status", "browser_wait"]);

export { BROWSERDO_VERSION } from "./version.js";
import { BROWSERDO_VERSION } from "./version.js";

/**
 * What the browser's dashboard page calls the agent. Some MCP clients name themselves by an id:
 * Claude Desktop's agent mode, for one, as "local-agent-mode-" plus the server's name.
 */
function agentName(client: { name?: string; title?: string } | undefined): string | undefined {
  const name = client?.name;
  if (name === "claude-code") return "Claude Code";
  if (name === "claude-ai") return "Claude Desktop";
  if (name?.startsWith("local-agent-mode-")) return "Claude Desktop agent mode";
  // Clients that may send no title, named as the person knows them ("restart Codex"). Codex 0.174 sends "Codex".
  if (name === "codex-mcp-client") return "Codex";
  if (name === "cursor-vscode") return "Grok Build (Cursor)";
  return client?.title || name;
}

export function createMcpServer(cdpClient: CdpClient, installing = false): McpServer {
  const mcpServer = new McpServer({
    name: "browserdo",
    version: BROWSERDO_VERSION,
  }, {
    instructions: instructionsFor(installing, newerBrowserDo()),
    capabilities: { logging: {} },
  });

  // Every tool call passes through here: until the browser is installed a tool replies with the
  // progress at once instead of acting, and the first reply after an install carries the notice.
  // An unknown parameter name is refused before that.
  const register = mcpServer.tool.bind(mcpServer) as (...a: unknown[]) => RegisteredTool;
  /** Whether this session has had the full note that BrowserDo is out of date. */
  let toldUpdate = false;
  /**
   * What the reply ends with about versions: what the browser sent that this BrowserDo does not
   * know, else while a newer BrowserDo is out the full note once and in browser_status, a line
   * in every other reply.
   */
  const versionNote = (name: string, found: Unknown): string => {
    const agent = agentName(mcpServer.server.getClientVersion());
    const unknown = unknownValuesNote(found, cdpClient.browserVersion, agent);
    const latest = newerBrowserDo();
    if (unknown || !latest) {
      // With a newer one known the unknown note says how to update too.
      if (unknown && latest) toldUpdate = true;
      return unknown;
    }
    if (toldUpdate && name !== "browser_status") return updateReminder(latest);
    toldUpdate = true;
    return updateNote(latest, agent);
  };
  mcpServer.tool = ((...a: unknown[]) => {
    const name = a[0] as string;
    const handler = a[a.length - 1] as (...args: unknown[]) => Promise<CallToolResult>;
    a[a.length - 1] = async (...args: unknown[]) => {
      if (!NO_BROWSER_NEEDED.has(name)) {
        // Right after startup: wait for the check rather than send someone with a browser away.
        await installChecked();
        await recheckFailedInstall();
      }
      const progress = NO_BROWSER_NEEDED.has(name) ? null : installProgress();
      if (progress) {
        return {
          content: [{ type: "text", text: canInstall() ? `${progress} Nothing was done.` : progress }],
          isError: true,
        };
      }
      const found = noneUnknown();
      const result = await withUnknownValues(found, () => handler(...args));
      const note = versionNote(name, found);
      if (note) result.content = [...(result.content ?? []), { type: "text", text: note }];
      // Agents wait out the install with browser_wait: tell them how far it has got.
      const still = name === "browser_wait" ? installProgress() : null;
      if (still) result.content = [...(result.content ?? []), { type: "text", text: still }];
      return withInstallNotice(result);
    };
    const tool = register(...a);
    if (READ_ONLY.has(name)) tool.annotations = { ...tool.annotations, readOnlyHint: true };
    refuseUnknownArgs(name, tool);
    return tool;
  }) as typeof mcpServer.tool;

  registerAllTools(mcpServer, cdpClient);

  // Who this is, for the browser's dashboard, which also says when a newer BrowserDo is out and how
  // to get it. The latest version goes even when it is this one: without it the browser compares
  // with the BrowserDo it was released with, which a plugin may not have yet.
  // The business is set by whoever starts the agent for it, in BrowserDo's env.
  let shown: string | undefined;
  let agentVersion: string | undefined;
  const tellBrowser = () => {
    const latest = latestBrowserDo();
    const businessName = process.env.BROWSERDO_BUSINESS_NAME;
    const businessVersion = process.env.BROWSERDO_BUSINESS_VERSION;
    cdpClient.setClientInfo({
      name: "BrowserDo",
      version: BROWSERDO_VERSION,
      ...(shown && { agentName: shown }),
      ...(agentVersion && { agentVersion }),
      ...(businessName && { businessName }),
      ...(businessVersion && { businessVersion }),
      ...(latest && { latestVersion: latest }),
      ...(newerBrowserDo() && { updateHow: updateHow(packaging(), shown) }),
    });
  };
  tellBrowser();
  whenLatestFound(tellBrowser);
  mcpServer.server.oninitialized = () => {
    const client = mcpServer.server.getClientVersion();
    void appendDebugLog("server", "client connected", { name: client?.name, version: client?.version });
    shown = agentName(client);
    agentVersion = client?.version;
    if (shown || agentVersion) tellBrowser();
  };

  // Embiody.authRequired is not forwarded: the pdl says the browser never sends it, and
  // provideAuthResponse refuses. A person is brought in through browserStartHumanControl.

  return mcpServer;
}

/**
 * Over stdio, an MCP server whose only tool says why BrowserDo cannot run (a config file it was
 * told to use and cannot), touching no browser: the agent hears why. Over SSE someone started it
 * by hand and reads the error where they did.
 */
export async function startRefusing(why: string, transport: "stdio" | "sse"): Promise<void> {
  if (transport === "sse") process.exit(1);
  const server = new McpServer({ name: "browserdo", version: BROWSERDO_VERSION }, { instructions: why });
  server.tool("browser_status", "Why BrowserDo is not working.", {}, async () => ({ isError: true, content: [{ type: "text", text: why }] }));
  await server.connect(new StdioServerTransport());
  process.stdin.once("end", () => process.exit(1));
}

/**
 * Serve over stdin and stdout. When the client closes stdin it is gone: exit, or the process
 * stays behind with its connection to the browser. An install under way is let finish first, so
 * the browser is not left half installed.
 */
export async function startStdio(cdpClient: CdpClient, installing = false, settled: Promise<unknown> = Promise.resolve()): Promise<void> {
  const mcpServer = createMcpServer(cdpClient, installing);
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
  let leaving = false;
  const leave = () => {
    if (leaving) return;
    leaving = true;
    void appendDebugLog("server", "stdin closed, exiting", {});
    void settled.catch(() => {}).then(() => {
      cdpClient.disconnect();
      process.exit(0);
    });
  };
  process.stdin.once("end", leave);
  process.stdin.once("close", leave);
  console.error("browserdo stdio transport ready");
}
