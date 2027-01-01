// Runs the suite in a VS Code of its own, with nothing of the one that somebody uses.
// SNACC is the binary to test with, and VSCODE the version of the editor: stable without it.
import { chmod, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";

const snacc = process.env.SNACC;
if (!snacc) throw new Error("SNACC has to be the path of a snacc");
const root = path.join(import.meta.dirname, "..", "..");
const vscodeExecutablePath = await downloadAndUnzipVSCode(process.env.VSCODE ?? "stable");

// Without this it would open on the desktop of whoever runs it, whatever xvfb-run says.
delete process.env.WAYLAND_DISPLAY;

for (const suite of ["trusted", "debugging", "restricted", "alone"]) {
  const trusted = suite !== "restricted";
  // Short, since a socket stands in it.
  const top = await mkdtemp(path.join(tmpdir(), "sn-"));
  try {
    const work = path.join(top, "work");
    await cp(path.join(import.meta.dirname, "program"), work, { recursive: true });
    const alone = path.join(top, "alone.sn");
    await cp(path.join(import.meta.dirname, "alone.sn"), alone);
    await mkdir(path.join(top, "bin"));
    await mkdir(path.join(top, "home"));
    await symlink(path.resolve(snacc), path.join(top, "bin", "snacc"));
    if (!trusted) {
      // What somebody could put into a folder that others open.
      await mkdir(path.join(work, ".vscode"));
      await writeFile(path.join(work, ".vscode", "settings.json"), JSON.stringify({ "snacc.path": "own/snacc" }));
      await mkdir(path.join(work, "own"));
      await writeFile(path.join(work, "own", "snacc"), `#!/bin/sh\ntouch "${work}/ran"\necho snacc 9.9.9\n`);
      await chmod(path.join(work, "own", "snacc"), 0o755);
    }
    await runTests({
      vscodeExecutablePath,
      enableWorkspaceTrust: !trusted,
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(root, "dist", "test", "suite.cjs"),
      launchArgs: [
        suite === "alone" ? alone : work,
        "--disable-gpu",
        "--ozone-platform=x11",
        // The shell of a login may set a PATH of its own.
        "--force-disable-user-env",
        `--user-data-dir=${path.join(top, "data")}`,
        `--extensions-dir=${path.join(top, "extensions")}`,
      ],
      extensionTestsEnv: {
        HOME: path.join(top, "home"),
        PATH: `${path.join(top, "bin")}:/usr/bin:/bin`,
        SUITE: suite,
        // Somebody may have it, and what is a warning has to stay one.
        NO_COLOR: "1",
      },
    });
  } finally {
    await rm(top, { recursive: true, maxRetries: 5 });
  }
}
