import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { fileURLToPath, pathToFileURL } from "node:url";

const STUB = new URL("./stubs.mjs", import.meta.url);
const local = (path) => [path, `${path}.ts`, `${path}/index.ts`].find((candidate) => existsSync(candidate)) ?? null;

export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL?.endsWith("/src/main/soundcloud/http.ts")) {
    if (specifier === "./session" || specifier === "../system/log" || specifier === "../system/net-trouble") {
      return { url: STUB.href, shortCircuit: true };
    }
  }
  if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && context.parentURL.endsWith(".ts")) {
    const resolved = local(fileURLToPath(new URL(specifier, context.parentURL)));
    if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.endsWith(".ts")) return nextLoad(url, context);
  const source = await readFile(fileURLToPath(url), "utf8");
  const result = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return { format: "module", source: result.outputText, shortCircuit: true };
}
