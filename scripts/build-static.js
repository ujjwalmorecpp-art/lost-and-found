"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "dist");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const file of ["index.html", "styles.css", "config.js"]) {
  fs.copyFileSync(path.join(root, file), path.join(outDir, file));
}

for (const dir of ["assets", "js"]) {
  fs.cpSync(path.join(root, dir), path.join(outDir, dir), { recursive: true });
}

console.log("Static site built into dist/");
