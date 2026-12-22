// Apply EMBIODY_TEST_CONFIG. **Must be imported before any other src/ module.**
//
// config.ts reads the browser's path and profile from env once, when it loads, and ESM hoists
// imports above every statement: loaded later, the file's values come too late, and the test
// connects to whatever browser the default profile has running.
import { loadConfigFile } from "../../src/config_file.js";

if (process.env.EMBIODY_TEST_CONFIG) loadConfigFile(process.env.EMBIODY_TEST_CONFIG);
