import { AsyncLocalStorage } from "node:async_hooks";
import WebSocket from "ws";
import { BROWSER_UPDATE_URL, BrowserVersionError, checkEmbiodyVersion, type VersionVerdict, withUpdateNote } from "./browser_version.js";
import { CDP_COMMAND_TIMEOUT_MS } from "./config.js";
import { appendDebugLog } from "./logger.js";
import { unknownReplyFields } from "./protocol_fields.js";
import { unknownFields } from "./unknown_values.js";

/**
 * Commands the kernel may hold to ask the person first (close their tab, use their tab, take
 * control back). Before doing anything it may wait 15 s for another question in the window and
 * then 10 s for the answer, so these get that long on top of their own time.
 */
export const ASKS_PERSON = new Set([
  "browserCloseWindow", "browserCloseTab", "browserStopHumanControl",
  "browserSelectTab", "browserNavigate", "browserGoBack", "browserGoForward", "browserReload",
  "browserStopLoading", "browserSetAudioMuted", "browserClick", "browserMove", "browserDrag",
  "browserInputText", "browserSelectEditableText", "browserPressKey", "browserScroll",
  "browserClosePopupBubble",
].map((m) => `Embiody.${m}`));
const PERSON_ASK_MAX_MS = 25_000;

/** The time one command may take: its own (or the global default), plus the asking time when it may ask. */
export function commandTimeoutMs(method: string, timeoutMs?: number): number {
  return (timeoutMs ?? CDP_COMMAND_TIMEOUT_MS) + (ASKS_PERSON.has(method) ? PERSON_ASK_MAX_MS : 0);
}

interface PendingCommand {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
}

type CdpEventHandler = (method: string, params: any) => void;

export interface ClientInfo {
  name: string;
  version: string;
  /** The agent BrowserDo works for, as its MCP client names itself. */
  agentName?: string;
  /** Its version, as its MCP client gives it. */
  agentVersion?: string;
  /** The business the agent runs for (BROWSERDO_BUSINESS_NAME), and its version. */
  businessName?: string;
  businessVersion?: string;
  /** The latest BrowserDo on npm, once a check has answered; may be this one. */
  latestVersion?: string;
  /** How to get it while it is newer, by the browser's interface language; en always there. */
  updateHow?: Record<string, string>;
}

/** How to find the browser again after it restarts: it comes back on a new port. */
export interface Rediscovery {
  /** The port a running browser is on, or null. Must not start one: the background retries use it. */
  currentPort: () => number | null;
  /**
   * Start the browser if needed and return its port. Only a command that finds no connection
   * calls this; retrying in the background would reopen a window the person just closed.
   */
  ensureRunning: () => Promise<number>;
}

/**
 * When the tool call being served began. A browser lost after that was closed during the call,
 * most likely by the person: the call's later commands (closing the tabs it opened, the next look
 * of a wait) must not start it again. The next call does.
 */
export const callBegan = new AsyncLocalStorage<number>();

export class CdpClient {
  private ws: WebSocket | null = null;
  private commandId = 0;
  private pending = new Map<number, PendingCommand>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connected = false;
  private eventHandler: CdpEventHandler | null = null;
  private recovering: Promise<string | null> | null = null;
  /** Whether the connected browser is new enough; checked on every connection. */
  private version: VersionVerdict | null = null;
  private updatePageOpened = false;
  private clientInfo: ClientInfo | null = null;
  /** The parameters browserSetClientInfo takes on this connection, once a refusal has listed them. */
  private clientInfoTakes: Set<string> | null = null;
  /** One telling at a time, so the browser gets them in order and a refusal is learnt before the next. */
  private telling: Promise<void> = Promise.resolve();

  constructor(
    private host: string,
    private port: number,
    private rediscovery?: Rediscovery,
  ) {}

  async connect(): Promise<void> {
    const { url, browser } = await this.discoverBrowserEndpoint();
    this.version = checkEmbiodyVersion(browser);
    this.updatePageOpened = false;
    await this.connectWebSocket(url);
  }

  /** Keep trying to connect in the background; port is where the browser was just started. */
  connectWithRetry(port?: number): void {
    if (port) this.port = port;
    if (this.isConnected || this.recovering) return;
    const now = this.rediscovery?.currentPort();
    if (now) this.port = now;
    this.connect()
      .then(() => {
        console.error(`CDP connected to ${this.host}:${this.port}`);
      })
      .catch(() => {
        console.error(`CDP not available at ${this.host}:${this.port}, retrying in 3s...`);
        this.reconnectTimer = setTimeout(() => {
          this.connectWithRetry();
        }, 3_000);
      });
  }

  /** Who is on this connection, for the browser's chrome://dashboard; told again on every connection. */
  setClientInfo(info: ClientInfo): void {
    this.clientInfo = info;
    if (this.isConnected) this.tellClientInfo();
  }

  private tellClientInfo(): void {
    this.telling = this.telling.then(() => this.tellClientInfoOnce());
  }

  /**
   * A failure is only logged: nothing depends on it. A browser older than one of the parameters
   * refuses the whole command, listing the ones it takes: told again with only those, and with
   * only those for the rest of this connection.
   */
  private async tellClientInfoOnce(): Promise<void> {
    if (!this.clientInfo || !this.ws) return;
    const takenOf = (all: object) =>
      Object.fromEntries(Object.entries(all).filter(([name]) => this.clientInfoTakes?.has(name) ?? true));
    const tell = (info: object) =>
      this.send("Embiody.browserSetClientInfo", info).then(
        () => null,
        (error) => {
          void appendDebugLog("cdp", "browserSetClientInfo refused", { error: String(error) });
          return String(error);
        },
      );
    const sent = takenOf(this.clientInfo);
    const refusal = await tell(sent);
    const takes = refusal && /Its parameters: ([^.]*)\./.exec(refusal)?.[1];
    if (!takes) return;
    this.clientInfoTakes = new Set(takes.split(", "));
    const fewer = takenOf(sent);
    if (Object.keys(fewer).length < Object.keys(sent).length) await tell(fewer);
  }

  get isConnected(): boolean {
    return this.connected && this.ws !== null;
  }

  /** The connected browser's Embiody version, when it is one BrowserDo works with. */
  get browserVersion(): string | undefined {
    return this.version?.ok ? this.version.version : undefined;
  }

  /** Why the connected browser cannot be used (too old, version unreadable), or null. */
  get versionProblem(): string | null {
    return this.version && !this.version.ok ? this.version.message : null;
  }

  onEvent(handler: CdpEventHandler): void {
    this.eventHandler = handler;
  }

  /** Send one CDP command. timeoutMs overrides the global timeout for a command known to wait long. */
  async sendCommand(
    method: string,
    params?: object,
    timeoutMs?: number,
  ): Promise<any> {
    let why: string | null = null;
    const began = callBegan.getStore();
    if (!this.isConnected && began !== undefined && this.lostAt >= began) {
      throw new Error("CDP not connected: the browser was closed during this call; the next call starts it again");
    }
    if (!this.isConnected && this.rediscovery) why = await this.recover();
    if (!this.connected || !this.ws) {
      throw new Error(why ? `CDP not connected: ${why}` : "CDP not connected");
    }
    if (this.version && !this.version.ok) {
      // A browser too old also gets its update page opened, once per connection.
      if (this.version.tooOld && !this.updatePageOpened) {
        this.updatePageOpened = true;
        await this.send("Target.createTarget", { url: BROWSER_UPDATE_URL }).catch(() => {});
      }
      throw new BrowserVersionError(this.version.message);
    }
    const reply = await this.send(method, params, commandTimeoutMs(method, timeoutMs));
    // Here, not where the reply arrives: the tool call that sent it is the one to tell.
    if (method.startsWith("Embiody.")) unknownFields(unknownReplyFields(method.slice("Embiody.".length), reply));
    return reply;
  }

  private send(method: string, params?: object, timeoutMs?: number): Promise<any> {
    const id = ++this.commandId;
    const message = JSON.stringify({ id, method, params: params ?? {} });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timeout: ${method}`));
      }, timeoutMs ?? CDP_COMMAND_TIMEOUT_MS);

      this.pending.set(id, { resolve, reject, timer, method });
      this.ws!.send(message);
    });
  }

  /** Start the browser if need be and connect; resolves to why it failed, or null. Concurrent callers share one attempt. */
  private recover(): Promise<string | null> {
    this.recovering ??= (async () => {
      try {
        this.clearReconnectTimer();
        this.port = await this.rediscovery!.ensureRunning();
        await this.connect();
        console.error(`CDP reconnected to ${this.host}:${this.port}`);
        return null;
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        console.error(`CDP recovery failed: ${why}`);
        return why;
      } finally {
        this.recovering = null;
      }
    })();
    return this.recovering;
  }

  disconnect(): void {
    this.clearReconnectTimer();
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = null;
    }
    this.rejectAllPending("CDP disconnected");
    this.connected = false;
  }

  /**
   * The browser's endpoint, not a page's: a page's socket closes with the page. Embiody.* is
   * served on every session type (chrome_devtools_session.cc).
   */
  private async discoverBrowserEndpoint(): Promise<{ url: string; browser?: string }> {
    // Bounded: a port that accepts but never answers would otherwise hang every command waiting
    // on this recovery.
    const response = await fetch(`http://${this.host}:${this.port}/json/version`, {
      signal: AbortSignal.timeout(10_000),
    });
    const info: { webSocketDebuggerUrl?: string; Browser?: string } = await response.json();
    if (!info.webSocketDebuggerUrl) {
      throw new Error(`No browser endpoint at http://${this.host}:${this.port}/json/version`);
    }
    return { url: info.webSocketDebuggerUrl, browser: info.Browser };
  }

  private connectWebSocket(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      // A browser that accepts the connection but never answers would hold every caller.
      const ws = new WebSocket(url, { handshakeTimeout: 10_000 });

      ws.on("open", () => {
        // Two attempts can race (a background retry and a command's recovery); keep the first.
        if (this.isConnected) {
          ws.removeAllListeners();
          ws.close();
          resolve();
          return;
        }
        this.ws = ws;
        this.connected = true;
        this.clientInfoTakes = null;
        console.error(`CDP connected to ${url}`);
        this.tellClientInfo();
        resolve();
      });

      ws.on("message", (data: WebSocket.Data) => {
        this.handleMessage(data.toString());
      });

      ws.on("close", () => {
        if (ws !== this.ws) return;
        this.ws = null;
        this.connected = false;
        this.rejectAllPending("CDP connection closed");
        this.scheduleReconnect();
      });

      ws.on("error", (err) => {
        if (ws === this.ws) this.connected = false;
        reject(err);
      });
    });
  }

  private handleMessage(data: string): void {
    try {
      const msg = JSON.parse(data);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const pending = this.pending.get(msg.id)!;
        clearTimeout(pending.timer);
        this.pending.delete(msg.id);

        if (msg.error) {
          // "Invalid parameters" says which one, and why, only in data.
          const data = typeof msg.error.data === "string" && msg.error.data ? `: ${msg.error.data}` : "";
          const text = `${msg.error.message || "CDP error"}${data}`;
          pending.reject(new Error(this.version?.ok && pending.method.startsWith("Embiody.") ? withUpdateNote(text, this.version.version) : text));
        } else {
          pending.resolve(msg.result);
        }
      } else if (msg.method && this.eventHandler) {
        this.eventHandler(msg.method, msg.params ?? {});
      }
    } catch {
      // Ignore non-JSON messages
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  /** When the connection last dropped. */
  private lostAt = 0;

  private scheduleReconnect(): void {
    this.lostAt = Date.now();
    this.clearReconnectTimer();
    console.error("CDP disconnected, reconnecting in 3s...");
    this.reconnectTimer = setTimeout(() => {
      this.connectWithRetry();
    }, 3_000);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
