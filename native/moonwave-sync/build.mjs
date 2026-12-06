// Optional host-native build. No postinstall hook: developers without Rust keep using JavaScript.
import console from "node:console";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const dir = dirname(fileURLToPath(import.meta.url));
const result = spawnSync("cargo", ["build", "--locked", "--release", "--manifest-path", join(dir, "Cargo.toml")], { stdio: "inherit" });
if (result.error || result.status !== 0) {
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const library = process.platform === "win32" ? "moonwave_sync.dll" : process.platform === "darwin" ? "libmoonwave_sync.dylib" : "libmoonwave_sync.so";
const target = process.env.CARGO_TARGET_DIR ?? join(dir, "target");
const destination = join(dir, `moonwave-sync.${process.platform}-${process.arch}.node`);
mkdirSync(dir, { recursive: true });
copyFileSync(join(target, "release", library), destination);
console.log(`Built ${destination}`);
