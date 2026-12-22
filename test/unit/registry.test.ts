import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { readRegistryString, registryValueIn } from "../../src/registry.js";

const FILE = [
  "\uFEFFWindows Registry Editor Version 5.00",
  "",
  "[HKEY_CURRENT_USER\\Software\\Test\\App Paths\\a.exe]",
  '@="folder\\\\\u5f20\u4e09\\\\a.exe"',
  '"Path"="folder\\\\x \\"quoted\\""',
  "",
  "[HKEY_CURRENT_USER\\Software\\Test\\App Paths\\a.exe\\Sub]",
  '@="not this one"',
  "",
  "[HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\X]",
  '"UserDataDir"=hex(2):24,00,7b,00,70,00,72,00,6f,00,66,00,69,00,6c,00,65,00,7d,00,5c,00,\\',
  "  64,00,00,00",
  "",
].join("\r\n");

describe("registry values read from a .reg export", () => {
  it("takes the default or a named value of exactly that key, unescaped, in any language", () => {
    assert.equal(registryValueIn(FILE, "HKCU\\Software\\Test\\App Paths\\a.exe"), "folder\\\u5f20\u4e09\\a.exe");
    assert.equal(registryValueIn(FILE, "HKCU\\Software\\Test\\App Paths\\a.exe", "path"), 'folder\\x "quoted"');
    assert.equal(registryValueIn(FILE, "HKCU\\Software\\Test\\App Paths\\a.exe\\Sub"), "not this one");
    assert.equal(registryValueIn(FILE, "HKCU\\Software\\Test\\App Paths\\a.exe", "Missing"), null);
  });

  it("reads an expandable string, continued over lines, unexpanded", () => {
    assert.equal(registryValueIn(FILE, "HKLM\\SOFTWARE\\Policies\\X", "UserDataDir"), "${profile}\\d");
  });

  it("reads a real key with a Chinese path, which reg query garbles", { skip: process.platform !== "win32" }, () => {
    const reg = path.join(process.env.SystemRoot!, "System32", "reg.exe");
    const key = `HKCU\\Software\\BrowserDoTest-${process.pid}`;
    const value = "folder\\\u5f20\u4e09\\\u00e9\\embiody.exe";
    execFileSync(reg, ["add", key, "/ve", "/d", value, "/f"], { stdio: "ignore" });
    try {
      assert.equal(readRegistryString(key), value);
      assert.equal(readRegistryString(`${key}\\Nothing`), null);
    } finally {
      execFileSync(reg, ["delete", key, "/f"], { stdio: "ignore" });
    }
  });
});
