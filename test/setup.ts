// Loaded before every test file: keep tests away from the real ~/.rapidcode (config, RAPIDCODE.md, commands, hooks, trust).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

if (!process.env.RAPIDCODE_HOME) process.env.RAPIDCODE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "rc-home-"))
