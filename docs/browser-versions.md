# Which Embiody each BrowserDo needs

The browser and BrowserDo update separately: the browser by itself in the background; BrowserDo at every start with
`npx -y browserdo-mcp`, with the plugin as a Claude plugin, and by hand as a Claude Desktop extension. So either can
be the newer one, and each works with the other's previous release.

| BrowserDo | Oldest Embiody | Embiody with everything it uses |
| --- | --- | --- |
| 0.9.0 | 0.9.0.3 | |
| 1.0.0 | 0.9.0.3 | 1.0.0.0 |

Both are in `src/browser_version.ts`; add a row here when one changes:

- `MIN_EMBIODY_VERSION`, the oldest: raise it only when BrowserDo cannot work at all with a browser that old.
- `FULL_EMBIODY_VERSION`: raise it when BrowserDo starts using something newer. That browser must then be released
  with at least this number, and nothing without it may carry the number.

## What happens with an older browser

**Between the two**, everything the browser can do works. What it does not have yet it refuses, and the refusal
ends by naming both versions and saying to update it at `chrome://settings/help`. With Embiody 0.9.0.5 that is:

- `browser_input_text` with `method`, `format` or `newline`
- `browser_press_key` with `Meta` (`ControlOrMeta` works: on Windows BrowserDo sends it as `Control`)
- `browser_close_popup_bubble` with `accept` or `promptText`; that browser answers a page's confirm or prompt with Cancel itself
- `browser_choose_files`, `browser_list_files` and `browser_list_downloads`

**Older than the oldest**, every tool call fails with an error that names both versions. The first one also opens
`chrome://settings/help` in the browser, where the update is fetched. After updating, restart the browser; BrowserDo
checks again when it reconnects.

BrowserDo reads the version from `/json/version` (`Chrome/156.0.8078.12 Embiody/0.9.0.3`) each time it connects. If it
cannot be read at all, for example because the browser is not Embiody, every tool call fails with an error saying so,
and no page is opened.
