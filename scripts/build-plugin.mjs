// Puts the server into the Claude plugin as source that can be read, so the plugin downloads nothing
// to start: claude/plugin/server, and the version in plugin.json. Then starts the plugin from a copy
// outside this repository and compares its tools with the npm package's. Run as
// `npm run build:plugin`, at each release, and commit what it wrote.
//
// Our code is compiled with its comments kept, one file per source file; the packages it imports are
// bundled, not minified, into vendor/. The directory holds back a plugin with a file it cannot read,
// one over 256 KiB, or more than 512 files.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build } from "esbuild";
import ts from "typescript";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 512;

/** Parts of packages given files of their own: without this the file holding them is over the limit. */
const SPLIT = [
  "zod/v3", "zod/v4/core", "zod/v4/locales", "ajv",
  "ajv/dist/compile/index.js", "ajv/dist/vocabularies/draft7.js",
  "iconv-lite", "iconv-lite/encodings/tables/cp936.json", "iconv-lite/encodings/tables/cp950.json",
  "mime-db", "body-parser",
];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const plugin = path.join(root, "claude", "plugin");
const server = path.join(plugin, "server");
const at = (...p) => path.join(server, ...p);
const read = (file) => readFileSync(file, "utf8");
const filesIn = (dir) =>
  readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => statSync(f).isFile());

const { version } = JSON.parse(read(path.join(root, "package.json")));

rmSync(server, { recursive: true, force: true });
const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [tsc, "--removeComments", "false", "--declaration", "false", "--outDir", at("dist")], { cwd: root, stdio: "inherit" });

/** The name in vendor/ of what is imported as `specifier`. */
const vendorName = (specifier) => specifier.replace(/^@/, "").replace(/\.js$/, "").replace(/[/.]/g, "-");

const imported = new Set();
for (const file of filesIn(at("dist"))) {
  let text = read(file);
  const vendor = path.relative(path.dirname(file), at("vendor")).replaceAll("\\", "/");
  // From the last back, so the positions before it hold.
  for (const { fileName: name, pos } of ts.preProcessFile(text).importedFiles.reverse()) {
    if (name.startsWith(".") || name.startsWith("node:") || builtinModules.includes(name)) continue;
    imported.add(name);
    // pos is at the opening quote.
    text = text.slice(0, pos + 1) + `${vendor}/${vendorName(name)}.js` + text.slice(pos + 1 + name.length);
  }
  writeFileSync(file, text);
}

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: Object.fromEntries([...imported, ...SPLIT].map((name) => [vendorName(name), name])),
  outdir: at("vendor"),
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node20",
  charset: "utf8",
  // The bundled CommonJS packages (express, ws) call require.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  metafile: true,
  logLevel: "warning",
});

// Only what makes Node read the files as modules: with dependencies named, they could be installed.
writeFileSync(at("package.json"), JSON.stringify({ private: true, type: "module" }, null, 2) + "\n");
cpSync(path.join(root, "bin"), at("bin"), { recursive: true });
cpSync(path.join(root, "LICENSE"), at("LICENSE"));
writeFileSync(at("THIRD-PARTY-LICENSES.txt"), thirdPartyLicenses(Object.keys(metafile.inputs)));
// At the same path relative to the server as in the npm package (src/agent_skills.ts).
const skill = path.join("claude", "plugin", "skills", "browserdo", "SKILL.md");
cpSync(path.join(root, skill), at(skill));

const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
writeFileSync(manifest, read(manifest).replace(/("version": ")[^"]*/, `$1${version}`));

const files = filesIn(plugin).map((f) => ({ name: path.relative(plugin, f), size: statSync(f).size }));
const big = files.filter((f) => f.size > MAX_FILE_BYTES);
if (big.length) fail(`over 256 KiB, so name a part of it in SPLIT: ${big.map((f) => `${f.name} (${f.size})`).join(", ")}`);
if (files.length > MAX_FILES) fail(`${files.length} files; the directory's limit is ${MAX_FILES}`);

await check();
const largest = Math.max(...files.map((f) => f.size));
console.log(`plugin ${version}: ${files.length} files, the largest ${Math.round(largest / 1024)} KiB; its tools are the npm package's`);

function fail(why) {
  console.error(`The plugin is not fit to release: ${why}`);
  process.exit(1);
}

/** The license of every package with code in vendor/. */
function thirdPartyLicenses(inputs) {
  const dirs = new Set(inputs.map((f) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(f)?.[0]).filter(Boolean));
  const parts = [...dirs].sort().map((dir) => {
    const pkg = JSON.parse(read(path.join(root, dir, "package.json")));
    const file = readdirSync(path.join(root, dir)).find((f) => /^licen[sc]e/i.test(f));
    const text = file ? read(path.join(root, dir, file)).replaceAll("\r\n", "\n").trim() : "(its package carries no license file)";
    return `${pkg.name} ${pkg.version} (${pkg.license})\n\n${text}\n`;
  });
  return `The files in vendor/ contain code from these packages.\n\n${parts.join(`\n${"-".repeat(78)}\n\n`)}`;
}

/** Starts the plugin as its .mcp.json says and the npm package, away from this repository's node_modules. */
async function check() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "browserdo-plugin-"));
  try {
    const copy = path.join(tmp, "plugin");
    cpSync(plugin, copy, { recursive: true });
    const { command, args, env } = JSON.parse(read(path.join(copy, ".mcp.json"))).mcpServers.browserdo;
    const ours = await start(tmp, "plugin-home", command, args.map((a) => a.replace("${CLAUDE_PLUGIN_ROOT}", copy)), env);
    const npm = await start(tmp, "npm-home", process.execPath, [path.join(root, "bin", "browserdo.cjs")], {});
    if (ours.version !== version) fail(`it says it is ${ours.version}, not ${version}`);
    if (ours.tools !== npm.tools) fail("its tools are not those of the npm package");
    if (!existsSync(path.join(tmp, "plugin-home", ".agents", "skills", "browserdo", "SKILL.md"))) {
      fail("it did not install the skill for the other agents");
    }
    // Not reached over stdio.
    const sse = pathToFileURL(path.join(copy, "server", "dist", "sse.js")).href;
    execFileSync(process.execPath, ["-e", `import(${JSON.stringify(sse)})`], { stdio: "inherit" });
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Connects once, in a home folder of its own with Codex in it, and with no browser to install or start. */
async function start(tmp, name, command, args, env) {
  const home = path.join(tmp, name);
  mkdirSync(path.join(home, ".codex"), { recursive: true });
  const client = new Client({ name: "build-plugin", version: "0" });
  await client.connect(new StdioClientTransport({
    command,
    args,
    cwd: tmp,
    stderr: "ignore",
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, CODEX_HOME: "", CLAUDE_CONFIG_DIR: "", EMBIODY_EXE_PATH: process.execPath, ...env },
  }));
  const { tools } = await client.listTools();
  const skill = path.join(home, ".agents", "skills", "browserdo", "SKILL.md");
  for (let i = 0; i < 50 && !existsSync(skill); i++) await new Promise((r) => setTimeout(r, 100));
  const { version } = client.getServerVersion();
  await client.close();
  return { version, tools: JSON.stringify(tools) };
}
