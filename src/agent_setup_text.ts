/** What the browser's dashboard shows people for `setup`, in each language it shows. */

export type Text = { en: string; "zh-CN": string };

export const RESTART_HINTS: Record<string, Text> = {
  // A new session leaves the ones already open on the BrowserDo they started.
  "claude-code": {
    en: "Quit the Claude Code sessions still open, then start a new one.",
    "zh-CN": "退出还开着的旧 Claude Code 会话，再新开一个。",
  },
  "claude-desktop": process.platform === "darwin"
    ? { en: "Quit Claude Desktop (Command-Q), then open it again.", "zh-CN": "按 Command-Q 退出 Claude Desktop，再重新打开。" }
    : {
        en: "Quit Claude Desktop from the system tray, then open it again.",
        "zh-CN": "从任务栏右下角的托盘图标退出 Claude Desktop，再重新打开。",
      },
  codex: { en: "Quit the Codex sessions still open, then start a new one.", "zh-CN": "退出还开着的旧 Codex 会话，再新开一个。" },
  cursor: { en: "Restart Grok Build (Cursor).", "zh-CN": "重启 Grok Build (Cursor)。" },
  vscode: {
    en: "Restart VS Code, then use BrowserDo in a Copilot chat session.",
    "zh-CN": "重启 VS Code，在 Copilot 聊天会话里使用。",
  },
  // WorkBuddy trusts a server by its command: a new or rewritten entry is off until the person trusts it, and WorkBuddy
  // does not say so; its agent then works around BrowserDo, slowly.
  workbuddy: {
    en:
      (process.platform === "darwin" ? "Quit WorkBuddy (Command-Q) and open it again." : "Quit WorkBuddy from the system tray and open it again.") +
      " Then go to Experts · Skills · Connectors → Connectors → Custom connectors (top right) and click Trust on the browserdo row;" +
      " once it is switched on, start a new task.",
    "zh-CN":
      (process.platform === "darwin" ? "按 Command-Q 退出 WorkBuddy，再重新打开。" : "从任务栏右下角的托盘图标退出 WorkBuddy，再重新打开。") +
      "然后打开「专家·技能·连接器」→「连接器」→ 右上角「自定义连接器」，在 browserdo 那一行点「信任」，开关打开后新开任务才用得上。",
  },
  // A first entry is picked up while it runs, but a BrowserDo it already started keeps running on the old
  // entry until Antigravity is quit (seen in 2.39.0).
  antigravity: process.platform === "darwin"
    ? { en: "Quit Antigravity (Command-Q), then open it again.", "zh-CN": "按 Command-Q 退出 Antigravity，再重新打开。" }
    : { en: "Quit Antigravity, then open it again.", "zh-CN": "退出 Antigravity，再重新打开。" },
  cline: { en: "Cline picks it up by itself: start a new Cline task.", "zh-CN": "Cline 会自己读到：新开一个 Cline 任务。" },
  "gemini-cli": {
    en:
      "Quit the Gemini CLI sessions still open, then start it again in a folder you trust: in other folders it " +
      "turns off all MCP servers.",
    "zh-CN": "退出还开着的旧 Gemini CLI 会话，再在信任过的文件夹里重新启动：没信任的文件夹里它不启用任何 MCP 服务器。",
  },
};

export const ERROR_TEXTS = {
  config_unreadable: (detail: string, file: string): Text => ({
    en: `${detail}. The file was left unchanged.`,
    "zh-CN": `配置文件 ${file} 格式有误，没有改动。`,
  }),
  not_utf8: (detail: string, file: string): Text => ({
    en: `${detail}. Save it as UTF-8 and try again; the file was left unchanged.`,
    "zh-CN": `配置文件 ${file} 不是 UTF-8 编码，没有改动。请把它另存为 UTF-8 后再试。`,
  }),
  cannot_edit: (detail: string, file: string): Text => ({
    en: `${detail}. BrowserDo cannot add itself to a file written this way; add the entry by hand. The file was left unchanged.`,
    "zh-CN": `配置文件 ${file} 的这种写法 BrowserDo 改不了，没有改动。请照说明手工添加。`,
  }),
  file_unreadable: (detail: string, file: string): Text => ({
    en: `${detail}. The file was left unchanged.`,
    "zh-CN": `读不了配置文件 ${file}，没有改动。`,
  }),
  write_failed: (detail: string, file: string): Text => ({
    en: `Could not write ${file}: ${detail}`,
    "zh-CN": `写不进配置文件 ${file}：${detail}`,
  }),
  not_installed: (agent: string): Text => ({
    en: `${agent} is not installed on this computer.`,
    "zh-CN": `这台电脑上没有装 ${agent}。`,
  }),
};

export const IMPROVABLE_TEXTS = {
  // Plain npx asks npm at every start; the launcher needs no network. Said by the result, for the person
  // who installed it the way the website said.
  plain_npx: (_agent: string): Text => ({
    en: "Optimize it to start faster and more reliably.",
    "zh-CN": "优化后启动更快更稳。",
  }),
};
