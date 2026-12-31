// Makes dist/extension.cjs, and with --tests the suite that runs in VS Code. --small is for the package.
import { rm } from "node:fs/promises";
import { parseArgs } from "node:util";
import { type BuildOptions, build } from "esbuild";

const { values } = parseArgs({ options: { small: { type: "boolean" }, tests: { type: "boolean" } } });
const small = values.small ?? false;
const all: BuildOptions = {
  bundle: true,
  platform: "node",
  format: "cjs",
  // The one of the oldest VS Code in package.json.
  target: "node20",
  external: ["vscode"],
  minify: small,
  sourcemap: !small,
  logLevel: "warning",
};
await rm("dist", { recursive: true, force: true });
await build({ ...all, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs" });
if (values.tests) {
  await build({
    ...all,
    entryPoints: ["test/editor/suite.ts"],
    outfile: "dist/test/suite.cjs",
    external: ["vscode", "mocha"],
  });
}
