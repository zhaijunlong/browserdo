#!/usr/bin/env node
// Written so any old Node can parse it: say why BrowserDo cannot start before loading what it cannot run.
var version = process.versions.node;
if (parseInt(version, 10) < 20) {
  process.stderr.write("BrowserDo needs Node.js 20 or newer; this is Node.js " + version + " (" + process.execPath + ")\n");
  process.exitCode = 1;
} else {
  require("./load.cjs");
}
