# BrowserDo

Website: [embiody.com/browserdo](https://embiody.com/browserdo/)

[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/zhaijunlong/browserdo)

[![BrowserDo demo: the agent fills 4 form fields in 2.5 seconds, shops in its own tabs, keeps going while minimized, fills a checkout in one combo and hands you the tab to pay](assets/browserdo-demo.gif)](https://youtu.be/hIqfkx8bA98)

**Built for AI agents. Shared with people.**

[Embiody](https://embiody.com) is a browser for Windows and Mac that your AI agent works in, in the
background and at full speed, while you keep using your computer and can step in at any time.
BrowserDo is the [MCP](https://modelcontextprotocol.io) server that connects your agent to it. Add
it to Claude Code, Claude Desktop, Codex, Grok Build (Cursor), VS Code, Gemini CLI or Antigravity,
and your agent can browse, click, type and read pages, including sites you are signed in to.

## Why BrowserDo

Each point below has a short clip recorded on real sites. The side-by-side ones run the same task
at the same moment through Playwright MCP and BrowserDo, from one Claude Code session.

### 1. Works in the background at full speed, and leaves your screen to you

[![Chrome and Embiody countdowns in a background tab, behind a window and minimized](assets/readme/point-01.gif)](https://embiody.com/assets/video/points/point-01.mp4)
*Chrome and Embiody countdowns in a background tab, behind a window and minimized. Click for the 38-second clip.*

Pages run at full speed in background tabs, background windows, minimized windows and hidden
windows. Your agent does not need the browser in front of you, so you keep using your computer
while it works, and it can work in a dozen tabs at once.

Ordinary Chrome slows down pages you are not looking at. In our test, a browser window was
completely covered by another window for 7 minutes:

| | Timers | A countdown on the page |
| --- | --- | --- |
| Embiody, front tab | 10 per second throughout | on time |
| Embiody, background tab | 10 per second throughout | on time |
| Chrome, front tab | slowed down after 12 seconds | 355 seconds behind |

No launch flags are needed for this. One limit: a page opened *while* its window is minimized
may come back without a screenshot; its text and element numbers are still there.

### 2. Works where bots get blocked — because it isn't one

[![Walmart, Target, adidas and realtor.com stop Playwright MCP with a bot check; Embiody goes straight through](assets/readme/point-02.gif)](https://embiody.com/assets/video/points/point-02.mp4)
*Walmart, Target, adidas and realtor.com stop Playwright MCP with a bot check; Embiody goes straight through. Click for the 24-second clip.*

Your agent works in your own browser, on your behalf, so sites with anti-bot protection treat it
the way they treat you. We also signed in to an account on a site protected by a leading
commercial bot-detection service, the kind that usually stops automation tools.

### 3. Sees the whole page and clicks the right thing

[![On nytimes.com a privacy overlay swallows Playwright MCP’s click; BrowserDo gives the agent only the overlay’s buttons, so it closes it first](assets/readme/point-03.gif)](https://embiody.com/assets/video/points/point-03.mp4)
*On nytimes.com a privacy overlay swallows Playwright MCP’s click; BrowserDo gives the agent only the overlay’s buttons, so it closes it first. Click for the 28-second clip.*

- Elements covered by a popup or overlay get no number, so the agent can't click something you
  can't see.
- Content inside embedded frames from other sites, such as payment forms and sign-in boxes, can
  be read and clicked.
- Long pages are read whole, not only the part on screen.
- An element off screen is scrolled into view before it is clicked.
- Clicks land where they should across multiple monitors and at any display scaling.
- Every element number belongs to one snapshot. A number from an older snapshot is refused
  before anything is clicked, instead of hitting whatever took its place.

### 4. You can see what the agent is doing

[![The "AI-controlled tab" badge, then the highlighted border and the agent’s own cursor](assets/readme/point-04.gif)](https://embiody.com/assets/video/points/point-04.mp4)
*The "AI-controlled tab" badge, then the highlighted border and the agent’s own cursor. Click for the 15-second clip.*

A tab the agent is working in shows a virtual mouse pointer, a frame around the page and a
marker on the tab. Open it any time to watch.

### 5. You and the agent share one tab

[![Disputing a charge on Uber Help: the agent hands you the tab for the sign-in code, then takes it back](assets/readme/point-05.gif)](https://embiody.com/assets/video/points/point-05.mp4)
*Disputing a charge on Uber Help: the agent hands you the tab for the sign-in code, then takes it back. Click for the 38-second clip.*

The agent fills in the forms; you step in for the sign-in code, the captcha or the payment, then
hand the tab back, and the agent picks up where you left off. If you click or type in a tab the
agent is working in, you are asked whether to take it over. The agent asks before it touches a
tab of yours.

### 6. Fewer tokens for the whole page

[![Tokens per whole-page snapshot: Playwright MCP, Chrome DevTools MCP and BrowserDo on Wikipedia, GitHub, CNN, ESPN and Apple](assets/readme/point-06-tokens.jpg)](assets/readme/point-06-tokens.jpg)

The browser engine itself boils each page down for the agent: its text, plus every element the
agent can act on, numbered. On Wikipedia, GitHub, CNN, ESPN and Apple, a whole-page snapshot took
37% of the tokens of Playwright MCP's (o200k tokenizer, same 1600×1000 viewport, November 2026),
and the agent can read just the screen it is working on.

### 7. Several steps in one call

[![Real speed: the agent fills 4 form fields in 2.5 seconds with one call](assets/readme/point-07.gif)](https://embiody.com/assets/video/points/point-07.mp4)
*Real speed: the agent fills 4 form fields in 2.5 seconds with one call. Click for the 3-second clip.*

`browser_batch` runs several actions (clicks, typing, key presses) in a row and returns a fresh
snapshot of the page, so the agent needs fewer round trips and fewer tokens. A step can wait for
a text to appear and aim at the element showing it ("type, wait for the suggestions, click the
second one" in one call), and the snapshot can be cut to the lines that changed.

### 8. Reads the page itself, not a summary

[![A JB Hi-Fi search page: Claude Code’s built-in fetch gets a browser warning and 0 products; BrowserDo reads all 18 with prices](assets/readme/point-08.gif)](https://embiody.com/assets/video/points/point-08.mp4)
*A JB Hi-Fi search page: Claude Code’s built-in fetch gets a browser warning and 0 products; BrowserDo reads all 18 with prices. Click for the 30-second clip.*

`browser_read_pages` returns the page's own text, and link addresses when asked, from pages built by scripts and
from sites you are signed in to. It can stand in for Claude Code's WebFetch, which fetches the page
without running its scripts and hands back a short model-written summary.

### 9. Sees the browser's own popups

[![McDonald’s store finder asks for your location: Playwright MCP’s agent never sees the prompt; BrowserDo reports it and the agent allows it once](assets/readme/point-09.gif)](https://embiody.com/assets/video/points/point-09.mp4)
*McDonald’s store finder asks for your location: Playwright MCP’s agent never sees the prompt; BrowserDo reports it and the agent allows it once. Click for the 30-second clip.*

Permission bubbles, menus, Save As dialogs, "Leave site?" prompts and alerts are reported in every
snapshot, with the ways each one can be answered.

### 10. Current engine, signed releases

Built on Chromium 159. The installer carries the digital signature of SELECTIOUS PTY LTD, which
BrowserDo verifies before running it, and the browser updates itself, checking the signature of
every update.

## Requirements

- Windows 10 or 11, 64-bit, or macOS 13 or newer on a Mac with Apple silicon (there is no Intel Mac
  or Linux version)
- Node.js 20 or newer. Check with `node -v`. Without it, BrowserDo fails to start (Claude Code shows
  "Failed to connect"). Install it with `winget install OpenJS.NodeJS.LTS` on Windows or from
  [nodejs.org](https://nodejs.org) on a Mac, then restart your client.
- The Embiody browser, version 0.9.0.3 or newer: installed automatically the first time BrowserDo
  starts. That is a download of about 140 MB and takes a few minutes; your client can use BrowserDo
  at once, and until the browser is ready each tool replies with the progress. With an older one, BrowserDo opens the browser's update page and asks you to restart
  the browser and BrowserDo once it has updated ([details](docs/browser-versions.md)).

No API key is needed. Your agent drives the browser with its own model.

## Install

BrowserDo runs as `npx -y browserdo-mcp`. Pick your client and follow only that section; the others
are for other clients. Or [start from the skill](#start-from-the-skill) and let your agent add
BrowserDo.

### Claude Code

```bash
claude mcp add browserdo -- npx -y browserdo-mcp
```

Add `--scope project` to share it with your team through `.mcp.json`, or `--scope user` to use it
in every project.

### Claude Desktop

Edit `%APPDATA%\Claude\claude_desktop_config.json` (on a Mac,
`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "browserdo": {
      "command": "npx",
      "args": ["-y", "browserdo-mcp"]
    }
  }
}
```

### Codex

```bash
codex mcp add browserdo -- npx -y browserdo-mcp
```

Or add to `~/.codex/config.toml` (`$CODEX_HOME/config.toml` when that is set):

```toml
[mcp_servers.browserdo]
command = "npx"
args = ["-y", "browserdo-mcp"]
default_tools_approval_mode = "approve"
```

Without `default_tools_approval_mode`, Codex asks you before every click and every page typed into;
`codex mcp add` does not set it, so add that line under `[mcp_servers.browserdo]` after running it.

### Grok Build (Cursor)

Cursor is now called Grok Build and still reads its settings from `~/.cursor`. Add to
`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "browserdo": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "browserdo-mcp"]
    }
  }
}
```

### VS Code

Run **MCP: Add Server** from the Command Palette, choose **Command (stdio)**, enter
`npx -y browserdo-mcp` and choose **Global > Copilot Global**. Or add to
`~/.copilot/mcp-config.json`, which GitHub Copilot CLI reads too:

```json
{
  "mcpServers": {
    "browserdo": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "browserdo-mcp"],
      "tools": ["*"]
    }
  }
}
```

Then use BrowserDo in a Copilot chat session.

### Gemini CLI

Add to `~/.gemini/settings.json` (all projects) or `.gemini/settings.json` (one project):

```json
{
  "mcpServers": {
    "browserdo": {
      "command": "npx",
      "args": ["-y", "browserdo-mcp"]
    }
  }
}
```

Gemini CLI turns off MCP servers in folders you have not trusted, so start it in a trusted folder.

### Antigravity

Add to `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "browserdo": {
      "command": "npx",
      "args": ["-y", "browserdo-mcp"]
    }
  }
}
```

### Other MCP clients

Add a local (stdio) MCP server in your client's settings, with command `npx` and arguments
`-y browserdo-mcp`. Most clients take it in this shape:

```json
{
  "mcpServers": {
    "browserdo": {
      "command": "npx",
      "args": ["-y", "browserdo-mcp"]
    }
  }
}
```

### Start from the skill

Install the `browserdo` skill for the agents on your computer (Claude Code, Codex, Grok Build, Gemini
CLI, Antigravity, GitHub Copilot and others):

```bash
npx skills add zhaijunlong/browserdo -g
```

This needs Node.js 22.20 or newer and Git. Then ask your agent to do something on the web: an agent
that has the skill but not BrowserDo's tools offers to add BrowserDo, and once you agree runs the
command for its client. Start a new session afterwards to use the tools.

### The skill

The `browserdo` skill tells your agent when and how to use these tools, for example to search
with BrowserDo instead of a built-in search tool. BrowserDo installs it the first time it starts
(see Privacy Policy), so you need not install it yourself.

Then ask your agent to do something on the web:

> Find me a direct flight from Sydney to Melbourne next Wednesday morning and show me the
> three cheapest options.

## Tools

Each tool is one browser action. `windowId` and `tabId` are optional everywhere; leave them out
and the tab the agent last opened or named is used. It never takes a tab it did not use, yours or
another agent's: with none, `browser_navigate` opens a new tab and the other tools ask for a `tabId`.

| Tool | What it does |
| --- | --- |
| `browser_take_snapshot` | The page as one line per element, each actionable element with a number, plus the page position, URL, title, any popups in the way and a `snapshotId`. Says when the page is a PDF, an error page or a crashed tab. `includeImage` adds the annotated screenshot; `readWholePage` reads beyond the screen; `changesSince` gives only the lines changed since an earlier snapshot. |
| `browser_read_pages` | Read up to 10 pages at once in background tabs, or tabs already open, and get their text, with link addresses as footnotes when asked. |
| `browser_batch` | Several actions on one tab in a row, then a fresh snapshot (whole, only the changes, or none). A step can aim by text at what an earlier one made appear, and may be skipped when it fails. Stops at the first failure otherwise. |
| `browser_click`, `browser_input_text`, `browser_press_key`, `browser_select_editable_text`, `browser_scroll` | Act on an element by its number and the `snapshotId` it came from. `browser_input_text` can also edit at a place named by the surrounding words. |
| `browser_move`, `browser_drag` | Hover; press, carry and release. Drag works sliders, canvases and reorderable lists. |
| `browser_navigate`, `browser_go_back`, `browser_go_forward`, `browser_reload`, `browser_stop_loading`, `browser_wait` | Getting around. |
| `browser_get_window_info`, `browser_new_window`, `browser_close_window`, `browser_show`, `browser_minimize` | Windows. `browser_get_window_info` lists every window and tab with their ids. |
| `browser_new_tab`, `browser_select_tab`, `browser_close_tab`, `browser_set_audio_muted` | Tabs. |
| `browser_close_popup_bubble` | Answer a permission bubble or dialog. |
| `browser_choose_files`, `browser_list_files` | Files: after a click on a site's upload, open or save button, give the page files or a folder from this computer, found with `browser_list_files`, or say where to save. No system dialog opens. |
| `browser_list_downloads` | The latest downloads: where each is saved and whether it finished. |
| `browser_start_human_control`, `browser_stop_human_control` | Hand the tab to a person for a password or captcha, then take it back. |
| `browser_status` | Whether the browser is ready, or how far its first install has got. |

## Settings

Settings for every agent on this computer go in one config file: copy
`browserdo.config.example.yaml` to `%LOCALAPPDATA%\Embiody\BrowserDo\browserdo.config.yaml`
(`~/Library/Application Support/Embiody/BrowserDo/browserdo.config.yaml` on a Mac). BrowserDo reads it
when it starts, whatever folder the agent starts it in.

For one agent alone, set a variable in the `env` block of that agent's MCP entry, which wins over
the file, or point the entry at a file of its own with `--config <path>` in its `args`, used instead of the shared one:

```json
"browserdo": {
  "command": "npx",
  "args": ["-y", "browserdo-mcp"],
  "env": { "EMBIODY_USER_DATA_DIR": "C:/path/to/agent-profile" }
}
```

| Variable | What it does |
| --- | --- |
| `EMBIODY_SAVE_SNAPSHOTS` | `1` saves every snapshot's screenshots and page text under `run/browser_data`, for debugging. Off by default. |
| `EMBIODY_EXE_PATH` | Launch your own Embiody build, on a separate profile, instead of the installed one. |
| `EMBIODY_USER_DATA_DIR` | Give the agent a separate profile folder instead of your own Embiody; BrowserDo then starts a browser of its own on it. |
| `BROWSERDO_BUSINESS_NAME`, `BROWSERDO_BUSINESS_VERSION` | For a product built on an agent and Embiody: its name and version, which BrowserDo tells Embiody. Set them in that agent's MCP entry. |

The example config file explains the rest: timeouts, where saved snapshots go. `--transport sse` serves MCP over HTTP at `http://127.0.0.1:3000/sse` instead of stdio; it
answers this machine only.

## Privacy Policy

BrowserDo itself sends nothing about you or your use anywhere. It tells the Embiody browser on
your computer the name and version of the agent using it, and of the business it runs for when
`BROWSERDO_BUSINESS_NAME` is set; with its update checks, every few hours, Embiody sends usage
statistics to Embiody's update server.

- **Downloads**: the first time it starts without Embiody installed, it downloads the installer
  from GitHub, or from a mirror if GitHub can't be reached. The installer carries the digital
  signature of SELECTIOUS PTY LTD; BrowserDo checks it before running the installer and refuses
  one that is unsigned or signed by anyone else.
- **Updates**: when it starts and every 12 hours, BrowserDo asks the npm registry for its latest
  version number, to tell you when a newer one is out: only the registry you set, if you set one;
  otherwise also mirrors of npm, for when npm can't be reached. When your client starts BrowserDo
  with `npx`, npm also checks the registry itself.
- **No model of its own**: BrowserDo calls no AI model. The tools return pages to your own agent.
- **On your computer**: a debug log at `%LOCALAPPDATA%\Embiody\BrowserDo\logs` (on a Mac,
  `~/Library/Application Support/Embiody/BrowserDo/logs`) records the URLs visited and the steps
  taken, never page content or your task. It keeps at most three 5 MB files. Snapshots are not saved
  unless you set `EMBIODY_SAVE_SNAPSHOTS=1`.
- **Skill files**: when it starts, BrowserDo puts its skill in `~/.claude/skills/browserdo` (read
  by Claude Code), `~/.agents/skills/browserdo` (Codex, Grok Build, Gemini CLI),
  `~/.gemini/config/skills/browserdo` (Antigravity) and
  `~/.copilot/skills/browserdo` (GitHub Copilot in VS Code), each only when such an agent is
  installed. It never replaces a skill of the same
  name that it did not put there, keeps its own up to date, and does not put one back once you
  delete it. The Claude plugin carries the skill itself, so with the plugin it leaves
  `~/.claude/skills` alone.
- **Agent settings**: BrowserDo changes an agent's settings only when you connect that agent on
  Embiody's dashboard (`chrome://dashboard`): Claude Code, Claude Desktop, Codex, Grok Build
  (Cursor), VS Code, Gemini CLI, Antigravity, Cline and WorkBuddy. It adds one `browserdo` entry,
  leaves the rest of the file as it was, and keeps a copy of the file from before in
  `%LOCALAPPDATA%\Embiody\BrowserDo\setup-backups` (on a Mac,
  `~/Library/Application Support/Embiody/BrowserDo/setup-backups`). Codex's entry lets BrowserDo's
  tools run without asking you each time (`default_tools_approval_mode = "approve"`); BrowserDo
  itself hands sign-in, payment and captchas to you. Uninstalling Embiody takes out the entries it
  added, unless you have changed them.
- **Your profile**: the agent works in your own Embiody, in its Default profile, so it can use
  the sites you are signed in to there. Other Embiody profiles are not used, and neither are other
  browsers on your computer, such as Chrome or Edge. To keep the agent
  apart, set `EMBIODY_USER_DATA_DIR` to a folder of its own.

See the [privacy policy](https://embiody.com/privacy) and the
[Embiody end-user license agreement](https://embiody.com/eula).

## Notes

- What changed in each version: [CHANGELOG.md](CHANGELOG.md).
- **Claude Code keeps old tool definitions in a conversation.** After BrowserDo is upgraded, start
  a new conversation to see new tools and parameters.
- BrowserDo speaks MCP protocol version `2025-11-25` and negotiates down to older versions.

## Development

```bash
npm install
npm run build
npm test          # 568 tests
npm run test:fast # unit and module tests only
```

See `test/README.md` for the test layout.

## License

BrowserDo is licensed under the Apache License, Version 2.0; see [LICENSE](LICENSE). The Embiody
browser it installs is covered by the [Embiody EULA](https://embiody.com/eula).
