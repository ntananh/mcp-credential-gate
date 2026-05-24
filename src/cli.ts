#!/usr/bin/env node

const subcommand = process.argv[2];

if (subcommand === "init") {
  await import("./init.js");
} else {
  await import("./index.js");
}
