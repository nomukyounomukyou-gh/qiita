const { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { spawnSync } = require("node:child_process");

const root = resolve(__dirname, "..");
const destination = join(__dirname, "dist");
mkdirSync(destination, { recursive: true });
const staging = mkdtempSync(join(destination, "archive-"));
const archive = join(destination, "function.zip");

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}`);
}

try {
  const entry = join(staging, "function");
  mkdirSync(entry);
  cpSync(join(root, "dist", "functions"), join(entry, "functions"), { recursive: true });
  cpSync(join(root, "dist", "db"), join(entry, "db"), { recursive: true });
  cpSync(join(__dirname, "package.json"), join(staging, "package.json"));
  cpSync(join(__dirname, "package-lock.json"), join(staging, "package-lock.json"));
  writeFileSync(join(entry, "index.js"), 'require("@fnproject/fdk").handle(require("./functions/src/handler").handler);\n');
  if (!process.env.npm_execpath) throw new Error("Run this command via npm run package:function");
  run(process.execPath, [process.env.npm_execpath, "ci", "--omit=dev", "--ignore-scripts"], staging);
  // The importer uses node-oracledb Thin mode. Do not ship Thick binaries.
  rmSync(join(staging, "node_modules", "oracledb", "build"), { recursive: true, force: true });
  if (process.platform === "win32") {
    run("tar.exe", ["-a", "-cf", archive, "function", "node_modules"], staging);
  } else {
    rmSync(archive, { force: true });
    run("zip", ["-q", "-r", archive, "function", "node_modules"], staging);
  }
  const bytes = statSync(archive).size;
  if (bytes > 25 * 1024 * 1024) throw new Error("ZIP exceeds the 25 MiB direct archive limit");
  console.log(`Created ${archive} (${bytes} bytes)`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
