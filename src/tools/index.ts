import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CdpClient } from "../cdp-client.js";
import { registerStatusTool } from "./status.js";
import { registerThinBrowserTools } from "./thin.js";

export function registerAllTools(server: McpServer, cdpClient: CdpClient): void {
  registerStatusTool(server, cdpClient);
  registerThinBrowserTools(server, cdpClient);
}
