import test from "node:test";
import assert from "node:assert/strict";
import { INSTRUCTIONS_MAX, instructionsFor } from "../../src/server_instructions.js";

// Claude Code drops what is past about 2000 characters, silently.
test("instructions fit in what a host keeps, with or without the install note", () => {
  for (const installing of [false, true]) {
    for (const latest of [undefined, "10.10.10.10"]) {
      const text = instructionsFor(installing, latest);
      assert.ok(text.length <= INSTRUCTIONS_MAX, `installing=${installing}, latest=${latest}: ${text.length} characters`);
    }
  }
});

test("the text opens by saying to search and read with these tools; when installing, the note comes first", () => {
  assert.match(instructionsFor(), /^Search the web and read pages with these tools/);
  assert.match(instructionsFor(true), /^BrowserDo first downloads and installs the Embiody browser.*\n\nSearch the web/s);
});
