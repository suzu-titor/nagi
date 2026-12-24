// Runs every check. Interface checks run side by side; Rust checks run one
// after another because they share a build folder and need a lot of memory.
import { spawn } from "node:child_process";

const cargo = ["--manifest-path", "src-tauri/Cargo.toml"];
const run = (name, command, args) =>
  new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, { shell: process.platform === "win32" });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (e) => (output += e.message));
    child.on("close", (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`${code === 0 ? "pass" : "FAIL"}  ${name}  ${seconds}s`);
      if (code !== 0) console.log(output);
      resolve(code === 0);
    });
  });

const rust = async () => [
  await run("rust format", "cargo", ["fmt", ...cargo, "--check"]),
  await run("clippy", "cargo", ["clippy", ...cargo, "--all-targets", "--", "-D", "warnings"]),
  await run("rust tests", "cargo", ["test", ...cargo]),
];
const results = await Promise.all([
  run("lint", "pnpm", ["lint"]),
  run("types", "pnpm", ["typecheck"]),
  run("interface tests", "pnpm", ["test"]),
  run("notices", "pnpm", ["notices", "--check"]),
  rust(),
]);
process.exit(results.flat().every(Boolean) ? 0 : 1);
