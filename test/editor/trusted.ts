import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import type { Health } from "../../src/server";
import { Tasks } from "../../src/tasks";
import { file, inside, open, until, write } from "./inside";

const wrong = 'main := (sys: System) {\n    sys.stdout.print(1 + "one")\n}\n';
const right = 'main := (sys: System) {\n    sys.stdout.print("one")\n}\n';

async function health(kind: Health["kind"]): Promise<Health> {
  const { server } = await inside();
  return until(
    `the server should be ${kind}`,
    () => server.health,
    (it) => it.kind === kind,
  );
}
function problems(uri: vscode.Uri) {
  return vscode.languages.getDiagnostics(uri).map(({ message, severity, range }) => ({
    message: message.split("\n")[0],
    severity: vscode.DiagnosticSeverity[severity],
    line: range.start.line + 1,
  }));
}
async function scratch(name: string, text: string): Promise<vscode.TextEditor> {
  await writeFile(file(name).fsPath, text);
  return open(file(name));
}

describe("the editor", () => {
  before(() => health("running"));
  afterEach(() => vscode.commands.executeCommand("workbench.action.closeAllEditors"));

  it("shows a mistake, and takes it back once it is gone", async () => {
    const editor = await open(file("main.sn"));
    const kept = editor.document.getText();
    await write(editor, wrong);
    const [first] = await until(
      "a mistake",
      () => problems(editor.document.uri),
      (all) => all.length > 0,
    );
    assert.deepEqual(first, { message: "expected `int`, found `str`", severity: "Error", line: 2 });
    await write(editor, kept);
    await until(
      "no mistake",
      () => problems(editor.document.uri),
      (all) => all.length === 0,
    );
    await editor.document.save();
  });

  it("formats on save", async () => {
    const editor = await scratch("broken/main.sn", right);
    // VS Code formats nothing in its first seconds, whoever asks for it.
    const saved = async () => {
      await write(editor, right.replace("    sys", "  sys").replace("main :=", "main   :="));
      await editor.document.save();
      return editor.document.getText();
    };
    await until("the layout", saved, (text) => text === right);
  });

  it("renames in all files at once", async () => {
    const editor = await open(file("main.sn"));
    const at = editor.document.positionAt(editor.document.getText().indexOf("area(3)"));
    const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
      "vscode.executeDocumentRenameProvider",
      editor.document.uri,
      at,
      "size",
    );
    const files = edit.entries().map(([uri]) => vscode.workspace.asRelativePath(uri));
    assert.deepEqual(files.sort(), ["main.sn", "shapes/square.sn"]);
    // A name that is there already is refused, with the reason of the server.
    const name = editor.document.positionAt(editor.document.getText().indexOf("double(2)"));
    await assert.rejects(
      async () =>
        await vscode.commands.executeCommand("vscode.executeDocumentRenameProvider", editor.document.uri, name, "Main"),
    );
  });
});

describe("tests", () => {
  before(() => health("running"));

  it("run for a program, each with what came of it", async () => {
    const { tests } = await inside();
    assert.deepEqual(await tests.program(file().fsPath), { passed: 2, failed: 1, broken: 0 });
  });

  it("run from the lens above them", async () => {
    const { tests } = await inside();
    const { document } = await open(file("main.sn"));
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
      "vscode.executeCodeLensProvider",
      document.uri,
    );
    assert.deepEqual(
      lenses.map(({ command, range }) => [command?.title, range.start.line + 1]),
      [
        ["run test", 9],
        ["run test", 10],
      ],
    );
    assert.deepEqual(await tests.lens(lenses[0]?.command?.arguments ?? []), { passed: 1, failed: 0, broken: 0 });
    assert.equal(await tests.lens([file().fsPath, "no such test"]), undefined);
  });

  it("say so when the program has a mistake", async () => {
    const { tests } = await inside();
    await scratch("broken/main.sn", `${wrong}\ntest "never runs" { 1 == 1 }\n`);
    assert.deepEqual(await tests.program(file("broken").fsPath), { passed: 0, failed: 0, broken: 1 });
  });
});

describe("tasks", () => {
  before(async () => {
    await health("running");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  async function run(command: string, at?: string): Promise<number | undefined> {
    const definition = { type: "snacc", command, ...(at === undefined ? {} : { path: at }) };
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    // As VS Code does it for what stands in a `tasks.json`.
    const provider = new Tasks((await inside()).server);
    const task = await provider.resolveTask(new vscode.Task(definition, folder, `${command} ${at}`, "snacc"));
    assert.ok(task);
    const ended = new Promise<number | undefined>((done) => {
      const listener = vscode.tasks.onDidEndTaskProcess(({ execution, exitCode }) => {
        if (execution.task.name !== task.name) return;
        listener.dispose();
        done(exitCode);
      });
    });
    await vscode.tasks.executeTask(task);
    return ended;
  }

  it("run a program", async () => {
    assert.equal(await run("run"), 0);
  });

  it("list what is wrong in a closed file, as serious as it is", async function () {
    // The oldest one keeps from an extension what a matcher found under the same owner. Its list has it.
    if (vscode.version.startsWith("1.91.")) this.skip();
    const uri = file("noted", "main.sn");
    assert.deepEqual(problems(uri), []);
    assert.equal(await run("check", "noted"), 1);
    const [first, second] = await until(
      "a problem",
      () => problems(uri),
      (all) => all.length > 0,
    );
    assert.deepEqual(first, { message: "unused variable `unused`", severity: "Warning", line: 2 });
    assert.deepEqual(second, { message: "a string with nothing but one value", severity: "Information", line: 4 });
  });

  it("are offered for the program in front and for the folder", async () => {
    await open(file("noted", "main.sn"));
    const all = await vscode.tasks.fetchTasks({ type: "snacc" });
    const commands = ["run", "test", "build", "check"];
    assert.deepEqual(
      all.map(({ definition }) => [definition.command, definition.path]),
      [...commands.map((one) => [one, undefined]), ...commands.map((one) => [one, "noted"])],
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  it("leave an open file to the server, so that nothing is there twice", async () => {
    const uri = file("noted", "main.sn");
    await open(uri);
    const both = await until(
      "both, as the server says them, and none that a task left",
      () => problems(uri),
      (all) => all.length > 1 && all.every((one) => one.severity === "Hint"),
    );
    assert.equal(await run("check", "noted"), 1);
    assert.equal(await run("run"), 0);
    assert.deepEqual(problems(uri), both);
  });
});

describe("the server", () => {
  const settings = () => vscode.workspace.getConfiguration("snacc");
  const set = (to: string | undefined) => settings().update("path", to, vscode.ConfigurationTarget.Global);
  afterEach(async () => {
    await set(undefined);
    await health("running");
  });

  it("is looked for where the setting says, and nowhere else", async () => {
    await health("running");
    await set(file("nowhere").fsPath);
    const { kind } = await health("absent");
    assert.equal(kind, "absent");
  });

  it("is taken from the settings of a folder that is trusted", async () => {
    const own = file("own-snacc").fsPath;
    await writeFile(own, '#!/bin/sh\nexec snacc "$@"\n');
    await chmod(own, 0o755);
    const to = (path: string | undefined) => settings().update("path", path, vscode.ConfigurationTarget.Workspace);
    const { server } = await inside();
    const path = () => (server.health.kind === "running" ? server.health.path : undefined);
    await to("own-snacc");
    await until("the snacc of the folder", path, (at) => at === own);
    await to(undefined);
    await until("the snacc of the machine", path, (at) => at !== undefined && at !== own);
  });

  it("comes back after it was ended from outside", async () => {
    const { server } = await inside();
    const before = await health("running");
    assert.equal(before.kind, "running");
    const seen: string[] = [];
    const listener = server.onChange(({ kind }) => seen.push(kind));
    execFileSync("pkill", ["-P", String(process.pid), "-f", "snacc lsp"]);
    await until(
      "starting and running",
      () => seen,
      (all) => all.at(-1) === "running",
    );
    listener.dispose();
    assert.ok(!seen.includes("dead"));
  });

  it("gives up on one that ends each time, and says so", async () => {
    const fake = file("fake").fsPath;
    const log = path.join(path.dirname(fake), "starts");
    await writeFile(fake, `#!/bin/sh\nif [ "$1" = lsp ]; then echo x >> "${log}"; exit 1; fi\necho snacc 1.0.0\n`);
    await chmod(fake, 0o755);
    await set(fake);
    await health("dead");
    assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 5);
  });
});
