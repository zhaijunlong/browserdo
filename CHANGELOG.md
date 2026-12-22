# Changelog

What changed in each version of BrowserDo, newest first. Each version is on npm as
`browserdo-mcp`; 0.9.3 to 0.9.7 also as a Claude Desktop extension on
[GitHub](https://github.com/zhaijunlong/browserdo/releases). Also at
[embiody.com/browserdo/releases](https://embiody.com/browserdo/releases/); for the browser itself,
see the [Embiody release notes](https://embiody.com/releases/).

## 1.0.1

December 22, 2026

- **Mac:** BrowserDo starts Embiody as the Dock does, so macOS asks about and grants privacy permissions (Full Disk Access, files and folders, camera, microphone) to Embiody, not to the terminal or app the agent runs in. Before, Embiody started by an agent could not import from Chrome even with Full Disk Access turned on for it.

## 1.0.0

December 22, 2026

Made for Embiody 1.0.0.0. Older versions from 0.9.0.3 on still work; when the browser lacks something, the tool says to update it.

- **Mac:** runs on macOS 13 or newer with Apple silicon, and installs Embiody there too.
- **Connecting agents:** connect or remove an agent on Embiody's dashboard (`chrome://dashboard`): Claude Code, Claude Desktop, Codex, Grok Build (Cursor), VS Code, Gemini CLI, Antigravity, Cline and WorkBuddy.
- **Connecting agents:** the `browserdo` skill is also installed for Antigravity.
- **Updates:** says when a newer BrowserDo is out and how to get it.
- **Files:** `browser_choose_files` and `browser_list_files` upload files and folders, and choose where a page saves, with no system dialog.
- **Files:** `browser_list_downloads` shows where each download is saved and whether it finished.
- **Keyboard:** `browser_input_text` can paste long text, code, spreadsheet cells and formatted text, and choose how each line break is typed.
- **Mouse and keyboard:** points, distances, speeds and times with a fraction, such as the middle of a snapshot's box, are rounded instead of refused with the browser's raw "int32 value expected"; counts such as `repeatCount` and `occurrence` must be whole numbers.
- **Keyboard:** `ControlOrMeta` in `browser_press_key` is Command on a Mac and Control on Windows.
- **Page content:** `browser_read_pages` also reads tabs already open, reads slow pages sooner, says when a list loads more as it is scrolled, and says why an address could not be reached.
- **Page content:** `browser_navigate` says when it waited the whole `timeoutMs` for the `waitUntil` asked for and the page never got there, such as a page with an image that never loads.
- **Page content:** table rows read one per line, and links and form fields in PDFs can be acted on.
- **Page content:** snapshots show where the keyboard focus is, what is covered or greyed out, a slider's range, and switches that sites draw themselves.
- **Forms:** a date, time, colour or dropdown picker the agent opens is listed in the snapshot, with the chosen item and today marked, and its items are clicked by number.
- **Forms:** a text field's suggestions are listed in the snapshot, and `browser_input_text` fills one in as a person picking it does.
- **Tabs:** a call that names no tab uses the one the agent last opened or named, never one of yours or another agent's.
- **Dialogs:** `browser_close_popup_bubble` can accept a page's confirm or fill in its prompt, and the agent is told what an alert said.
- **Combos:** finding or waiting for a text matches whole words, so "OK" no longer finds "Book now".
- **Install:** a better estimate of the time left, and a failed install can be tried again in the same session.
- **Install:** fixed finding the browser under a non-English Windows user name, and checking the installer's signature when started from PowerShell 7.

Changed from 0.9.7:

- **Removed:** `browser_run_task` and `browser_stop_task`, with their model settings and `EMBIODY_TOOLS`. Your agent does the task with the other tools and its own model.
- **Settings:** the config file is read from `%LOCALAPPDATA%\Embiody\BrowserDo\browserdo.config.yaml` (on a Mac, `~/Library/Application Support/Embiody/BrowserDo/browserdo.config.yaml`), no longer from the folder the agent starts in.
- **Page content:** `browser_read_pages` lists link addresses only with `showLinks`.

## 0.9.7

November 22, 2026

- **Combos:** `browser_batch` waits for a text to appear or go, finds by text what an earlier step made appear, skips a step that may fail, returns only what changed, and takes any number of steps.
- **Install:** installs the `browserdo` skill for Claude Code, Codex, Cursor, Gemini CLI and GitHub Copilot in VS Code; also available on its own with `npx skills add zhaijunlong/browserdo -g`.
- **Install:** when another program blocks the Embiody installer, says which program and what to do.
- **Install:** right after startup, tools wait for the install check.
- **Tools:** an unknown parameter name is refused, with the valid ones listed.
- **Keyboard:** long text gets time to be typed.
- **Page content:** a link inside a sentence stays in the sentence in snapshots.

## 0.9.6

November 18, 2026

- **Install:** the Embiody installer runs only with a valid SELECTIOUS PTY LTD signature.
- **Working with a person:** when Embiody asks the person before the agent acts on their tab, the agent is told whether they answered, were busy or could not be asked.
- **Claude plugin:** the skill uses BrowserDo for every web lookup.

## 0.9.5

November 7, 2026

- **Page content:** `browser_read_pages` reads pages that draw after loading, such as Google Maps.
- **Page content:** an empty snapshot says the page has drawn nothing yet.

## 0.9.4

November 3, 2026

- **Install:** fixed error 75003 in the Microsoft Store version of Claude Desktop.
- **Claude plugin:** new, with a skill for web tasks.

## 0.9.3

November 2, 2026

- **Install:** Claude Desktop extension (`.mcpb`); no Node.js needed.
- **Install:** one browser install shared by several BrowserDo processes, with progress shown in each.
- **Navigation:** `browser_wait` waits for the first install.

## 0.9.0 to 0.9.2

November 1 to 2, 2026. First release, on npm as `browserdo-mcp`.

### Page content

- `browser_take_snapshot`: whole page or current screen, with an optional annotated screenshot.
- `browser_read_pages`: up to 10 pages at once, in background tabs.

### Mouse and keyboard

- Click, type, press keys, select text, scroll, hover and drag.
- Combos (`browser_batch`): several clicks, key presses and typing in one call, then a fresh snapshot.

### Tabs and windows

- Navigate, go back and forward, reload, stop and wait.
- Open, switch, close, show and minimize tabs and windows; mute tabs.
- Answer permission prompts and dialogs.

### Working with a person

- Hand a tab to the person and take it back.

### Install

- Downloads and installs Embiody on first use; `browser_status` shows progress.
- Works in the Default profile of the person's Embiody.
