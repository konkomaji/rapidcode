#!/usr/bin/env node
// RapidCode entry point. The interactive session is milestone M1 (docs/SOP.md).
import { VERSION } from "./version.js"

const HELP = `rapidcode ${VERSION}  unofficial open-source terminal companion for Rapid Router

Usage:
  rapidcode                 interactive session            (milestone M1)
  rapidcode -p "<prompt>"   one-shot headless run          (milestone M7)
  rapidcode --version
  rapidcode --help

Plan: docs/SOP.md    Design: docs/blueprint/
`

const args = process.argv.slice(2)
if (args.includes("--version") || args.includes("-v")) {
  console.log(VERSION)
} else if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP)
} else {
  console.log(HELP)
  console.log("The interactive session is not built yet. Track it in docs/SOP.md (M1).")
  process.exitCode = 2
}
