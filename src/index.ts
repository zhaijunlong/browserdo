#!/usr/bin/env node

// Only the config loader is imported statically (it reads no env at import). Everything else uses
// dynamic import so it loads after loadConfigFile() has put the config file's values into process.env.
import { readBrowserArgs } from "./browser_args.js";
import { loadConfigFile } from "./config_file.js";

type Transport = "sse" | "stdio";

function now(): string {
  return new Date().toLocaleTimeString("en-GB"); // HH:MM:SS
}

const RED = "\x1b[31m";
const RESET = "\x1b[0m";
function red(text: string): string {
  return `${RED}${text}${RESET}`;
}

function parseArgs(): { config?: string; cdpHost?: string; transport: Transport } {
  const args = process.argv.slice(2);
  readBrowserArgs(args);
  let config: string | undefined;
  let cdpHost: string | undefined;
  let transport: Transport = "stdio";

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--config":
        config = args[++i];
        break;
      // This machine only (e.g. 127.0.0.1 vs localhost): the browser is still installed,
      // launched and its port read here, so a browser on another machine is not supported.
      case "--cdp-host":
        cdpHost = args[++i];
        break;
      // Chose between the removed browser_run_task and the browser tools; still in configs written before.
      case "--tools":
        i++;
        break;
      // readBrowserArgs took them.
      case "--browser-exe":
      case "--browser-user-data-dir":
      case "--browser-profile":
        i++;
        break;
      // SSE only when asked for by name: it serves HTTP on port 3000, and a typo must not turn it on.
      case "--transport": {
        const value = args[++i];
        if (value !== "stdio" && value !== "sse") {
          console.error(`Unknown --transport ${value}: use stdio (the default) or sse`);
          process.exit(1);
        }
        transport = value;
        break;
      }
      case "--runtime-task":
        console.error("--runtime-task was removed in BrowserDo 1.0.0: give the task to an agent that has BrowserDo's tools");
        process.exit(1);
    }
  }

  return { config, cdpHost, transport };
}

async function main() {
  // `setup` is for the browser's dashboard and uninstaller: no MCP server, no browser.
  if (process.argv[2] === "setup") {
    const { runSetupCommand } = await import("./agent_setup.js");
    process.exitCode = await runSetupCommand(process.argv.slice(3));
    return;
  }

  const { config, cdpHost, transport } = parseArgs();

  // 1) Load the config file first (it fills process.env).
  const configError = loadConfigFile(config);
  if (configError) {
    console.error(red(configError));
    const { startRefusing } = await import("./server.js");
    await startRefusing(configError, transport);
    return;
  }

  // 2) Only then dynamically import the modules that read those env vars.
  const { startStdio } = await import("./server.js");
  const { CdpClient } = await import("./cdp-client.js");
  const {
    ensureEmbiodyBrowser,
    willInstall,
    prepareEmbiodyBrowser,
    readExistingPort,
    assertProtocolSupported,
    readBrowserVersion,
  } = await import("./embiody-browser.js");
  const { CDP_DEFAULT_HOST, browserSystem } = await import("./config.js");
  const { appendDebugLog } = await import("./logger.js");
  const { installAgentSkills } = await import("./agent_skills.js");
  const { startUpdateCheck } = await import("./update_check.js");

  // Not where BrowserDo cannot work: the skill would send agents to tools that only say so.
  // In the background: a failure here only means agents miss the skill, never that BrowserDo stops.
  if (browserSystem()) {
    installAgentSkills().then(
      (result) => appendDebugLog("skills", "agent skills", result),
      (error) => appendDebugLog("skills", "agent skills failed", String(error)),
    );
  }

  const host = cdpHost ?? CDP_DEFAULT_HOST;
  // Finding a restarted browser reads this machine's port file and may start the browser here,
  // so only for a browser on this machine.
  const local = ["localhost", "127.0.0.1", "::1"].includes(host);
  const rediscovery = local
    ? { currentPort: readExistingPort, ensureRunning: ensureEmbiodyBrowser }
    : undefined;

  // 3) Started now, so a first install's download begins at once. It only installs the browser and
  //    leaves starting it to the first tool that needs it.
  const browserReady = prepareEmbiodyBrowser();
  // Its failure is handled below, after an await; without this Node would count it unhandled first.
  browserReady.catch(() => {});

  // The MCP server answers the host at once, not after the browser is up: a first install takes
  // minutes and the host would give up on the handshake. Until the install finishes every tool
  // replies with its progress (server.ts).
  const installing = await willInstall();
  // Last time's answer is read now, for the instructions; a fresh one comes in the background.
  void startUpdateCheck();
  const cdpClient = new CdpClient(host, readExistingPort() ?? 0, rediscovery);
  browserReady.then(
    async (port) => {
      // Not running: the first tool that needs it starts it (the CDP client's rediscovery).
      if (!port) return;
      cdpClient.connectWithRetry(port);
      for (let i = 0; i < 60 && !cdpClient.isConnected; i++) {
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!cdpClient.isConnected) return;
      console.error(`[${now()}] browser: ${await readBrowserVersion(port)}`);
      try {
        await assertProtocolSupported(cdpClient, port);
      } catch (e) {
        console.error(red(e instanceof Error ? e.message : String(e)));
      }
    },
    // Not fatal: the next tool that needs the browser tries again and reports why it failed.
    (e) => console.error(red(`Preparing the browser failed: ${e instanceof Error ? e.message : String(e)}`)),
  );

  if (transport === "stdio") {
    await startStdio(cdpClient, installing, browserReady);
  } else {
    const { createSseApp, listenSse, SSE_HOST } = await import("./sse.js");
    const app = createSseApp(cdpClient, installing);
    listenSse(app, 3000, () => {
      console.error(`browserdo listening on http://${SSE_HOST}:3000`);
      console.error(`SSE endpoint: http://${SSE_HOST}:3000/sse`);
      console.error(`CDP target: ${host}`);
    });
  }
}

main().catch((err) => {
  // Format defensively: a complex error object (a ZodError, say) can crash util.inspect and
  // bury the real error.
  let message: string;
  try {
    message = err instanceof Error ? err.stack ?? err.message : String(err);
  } catch {
    message = String(err);
  }
  console.error(red(`[${now()}] Fatal error: ${message}`));
  process.exit(1);
});
