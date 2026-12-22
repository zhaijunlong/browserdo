/**
 * Serving MCP over HTTP (--transport sse). On its own, so that stdio, which nearly everyone uses,
 * starts without loading express.
 */
import type { Server } from "node:http";
import express from "express";
import { localhostHostValidation } from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import type { CdpClient } from "./cdp-client.js";
import { createMcpServer } from "./server.js";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

/** A page served from this machine, on any port. A request with no Origin is not from a web page and is not checked here. */
function isLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      LOCAL_HOSTNAMES.includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function createSseApp(cdpClient: CdpClient, installing = false) {
  const app = express();

  // DNS rebinding protection, which the MCP spec requires of HTTP transports: under a rebound
  // name the Host is the attacker's domain, and a web page's request carries its own Origin.
  app.use(localhostHostValidation());
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!isLocalOrigin(origin)) {
        res.status(403).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: `Origin not allowed: ${origin}` },
          id: null,
        });
        return;
      }
      res.header("Access-Control-Allow-Origin", origin);
      res.header("Vary", "Origin");
    }
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json());

  const mcpServer = createMcpServer(cdpClient, installing);
  const transports = new Map<string, SSEServerTransport>();

  app.get("/sse", async (_req, res) => {
    const transport = new SSEServerTransport("/messages", res);
    transports.set(transport.sessionId, transport);

    res.on("close", () => {
      transports.delete(transport.sessionId);
    });

    await mcpServer.connect(transport);
  });

  app.post("/messages", async (req, res) => {
    const sessionId = req.query.sessionId as string;
    const transport = transports.get(sessionId);

    if (!transport) {
      res.status(400).send("No transport found for sessionId");
      return;
    }

    await transport.handlePostMessage(req, res, req.body);
  });

  return app;
}

/** Loopback only: the SSE endpoint has no authentication and drives a browser with the user's sign-ins. */
export const SSE_HOST = "127.0.0.1";

export function listenSse(
  app: express.Express,
  port: number,
  onListening?: () => void,
): Server {
  return app.listen(port, SSE_HOST, onListening);
}
