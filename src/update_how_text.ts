/**
 * How to get a newer BrowserDo, in English for the agent and in each language the browser's
 * dashboard is shown in, keyed by its interface language. The dashboard writes the "BrowserDo X
 * has a newer Y:" before it.
 */

export type UpdateHow = { en: string } & Record<string, string>;

/**
 * A plugin or extension: swapped for the browser's launcher, which takes the latest at every start.
 * The dashboard counts an installed plugin as connected, so it goes first.
 */
export const UPDATE_BY_SWITCHING = (how: "plugin" | "mcpb", agent?: string): UpdateHow => {
  const page = "chrome://dashboard#connect";
  if (how === "mcpb") {
    return {
      en: `the BrowserDo extension is no longer updated: remove it in Claude Desktop's Settings, Extensions, then open ${page} in Embiody and click Connect beside Claude Desktop; from then on every restart takes the latest`,
      "zh-CN": `BrowserDo 扩展不再更新：在 Claude Desktop 的 Settings → Extensions 里移除它，再在 Embiody 里打开 ${page}，点 Claude Desktop 旁的“连接”，以后每次重启都会用上最新版`,
      "zh-TW": `BrowserDo 擴充功能不再更新：在 Claude Desktop 的 Settings → Extensions 中移除它，再在 Embiody 中開啟 ${page}，按 Claude Desktop 旁的「連接」（Connect），之後每次重新啟動都會用上最新版`,
    };
  }
  const code = agent === "Claude Code";
  return {
    en:
      "the BrowserDo plugin gets it when the plugin marketplace updates; to have it now, uninstall the BrowserDo plugin" +
      (code ? " (/plugin, the Installed tab, browserdo, Uninstall)" : "") +
      `, then open ${page} in Embiody and click Connect beside ${agent ?? "the AI app"}; from then on every restart takes the latest`,
    "zh-CN":
      "BrowserDo 插件要等插件市场更新；想现在就用新版，先卸掉 BrowserDo 插件" +
      (code ? "（Claude Code 里输入 /plugin，打开 Installed 标签，选 browserdo，点 Uninstall）" : "") +
      `，再在 Embiody 里打开 ${page}，点 ${agent ?? "AI 应用"} 旁的“连接”，以后每次重启都会用上最新版`,
    "zh-TW":
      "BrowserDo 外掛程式要等外掛程式市集更新；想現在就用新版，先解除安裝 BrowserDo 外掛程式" +
      (code ? "（在 Claude Code 中輸入 /plugin，開啟 Installed 分頁，選擇 browserdo，按 Uninstall）" : "") +
      `，再在 Embiody 中開啟 ${page}，按 ${agent ?? "AI 應用程式"} 旁的「連接」（Connect），之後每次重新啟動都會用上最新版`,
  };
};

/** npx and the browser's launcher fetch the latest at every start. */
export const UPDATE_BY_RESTART = (agent?: string): UpdateHow => {
  if (agent === "Claude Desktop" || agent === "Claude Desktop agent mode") {
    // On Mac Command-Q, as RESTART_HINTS says it.
    return process.platform === "darwin"
      ? {
          en: "quit Claude Desktop with Command-Q (closing the window is not enough) and open it again",
          "zh-CN": "按 Command-Q 退出 Claude Desktop（只关窗口不够），再重新打开",
          "zh-TW": "按 Command-Q 結束 Claude Desktop（只關閉視窗不夠），再重新開啟",
        }
      : {
          en: "quit Claude Desktop from its icon in the taskbar tray (closing the window is not enough) and open it again",
          "zh-CN": "从任务栏托盘的图标退出 Claude Desktop（只关窗口不够），再重新打开",
          "zh-TW": "從工作列系統匣的圖示結束 Claude Desktop（只關閉視窗不夠），再重新開啟",
        };
  }
  if (agent === "Claude Code") {
    return {
      en: "run /mcp in Claude Code and reconnect browserdo, or start Claude Code again",
      "zh-CN": "在 Claude Code 里运行 /mcp，重新连接 browserdo，或者重启 Claude Code",
      "zh-TW": "在 Claude Code 中執行 /mcp，重新連線 browserdo，或重新啟動 Claude Code",
    };
  }
  return {
    en: `restart ${agent ?? "the AI app"}: it fetches the latest BrowserDo when it starts BrowserDo`,
    "zh-CN": `重启 ${agent ?? "AI 应用"}：它启动 BrowserDo 时会取最新版`,
    "zh-TW": `重新啟動 ${agent ?? "AI 應用程式"}：它啟動 BrowserDo 時會取得最新版`,
  };
};
