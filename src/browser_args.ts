// Reads no environment of its own: index.ts runs it before config.ts loads.

const BROWSER_ARGS: Record<string, keyof NodeJS.ProcessEnv> = {
  "--browser-exe": "EMBIODY_BROWSER_EXE",
  "--browser-user-data-dir": "EMBIODY_BROWSER_USER_DATA_DIR",
  "--browser-profile": "EMBIODY_BROWSER_PROFILE",
};

/** The browser the entry's command line names (setup connect writes it) into `env`, for config.ts to read. */
export function readBrowserArgs(args: string[], env: NodeJS.ProcessEnv = process.env): void {
  for (let i = 0; i < args.length - 1; i++) {
    const name = BROWSER_ARGS[args[i]];
    if (name) env[name] = args[++i];
  }
}
