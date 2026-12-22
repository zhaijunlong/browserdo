# Installing BrowserDo (for AI agents)

You are adding BrowserDo, an MCP server, to the client you are running in. It is published on npm
as `browserdo-mcp` and runs through `npx`.

## Do

1. Check the requirements: Windows 10 or 11, 64-bit, or macOS 13 or newer on a Mac with Apple
   silicon; and Node.js 20 or newer (`node -v`). If Node.js is missing or older, ask the user to run
   `winget install OpenJS.NodeJS.LTS` on Windows, or to install it from https://nodejs.org on a Mac,
   and restart the client, then continue.
2. Add one local (stdio) MCP server to **your own** MCP settings, with command `npx` and arguments
   `-y browserdo-mcp`:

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

   No API key or environment variable is needed.
3. Once the server is connected, call `browser_status`. Most clients load a new server's tools only in a
   new session: if you have no `browser_status` tool, ask the user to restart the client or open a new
   session, and carry on from here there. On first use BrowserDo downloads and installs
   the Embiody browser by itself (about 140 MB, a few minutes). Until it is ready, `browser_status`
   and every other tool reply with the progress; call `browser_status` again every half minute or so.
4. When it says the browser is ready or installed, verify with `browser_read_pages` on one page,
   for example `{"urls": ["https://example.com/"]}`. Reading its title means the setup is done.

## Do not

- Never stop or kill node processes (no Stop-Process, taskkill or pkill on node): other programs on
  this computer use them.
- Do not change the MCP settings of other clients (Claude Code, Claude Desktop, Grok Build (Cursor), VS Code and
  so on). The README lists them for their own users.
- Do not clone the repository or build it: the npm package is all that is needed.
- Do not install the browser yourself or look in its folders to see whether it is installed.
  `browser_status` tells you.

## If you are Cline

Cline 4 reads `%USERPROFILE%\.cline\data\settings\cline_mcp_settings.json`. If that folder exists,
edit that file, not the older one under
`%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\settings`. A person can open the same file
from MCP Servers → Edit configuration.

Running `npx -y browserdo-mcp` in a terminal does not install it for you; only the config entry
does. Don't install the package with `npm -g`.

## If something fails

If installing the browser fails, `browser_status` says why and gives a download link the user can
install from by hand; BrowserDo picks it up on the next call.
