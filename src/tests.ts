import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import * as vscode from "vscode";
import { CodeLensRequest } from "vscode-languageclient/node";
import * as z from "zod/mini";
import { debugTest } from "./debug/tested";
import { directory } from "./program";
import { place, result } from "./results";
import type { Server } from "./server";

/** What the server puts behind its lens `run test`: the program, and the name of the test. */
export const lens = "snacc.test";
const Lens = z.tuple([z.string(), z.string()]);

type Test = { readonly program: string; readonly file: string; readonly name: string };

/** What came of a run. `broken` are those that never ran, as in a program with a mistake. */
export type Count = { passed: number; failed: number; broken: number };

/** The test view. The server says where tests are, and `snacc test --json` what came of them. */
export class Tests implements vscode.Disposable {
  readonly #server: Server;
  readonly #control = vscode.tests.createTestController("snacc", "snacc");
  readonly #tests = new WeakMap<vscode.TestItem, Test>();
  readonly #waiting = new Map<string, NodeJS.Timeout>();
  readonly #parts: vscode.Disposable[];

  constructor(server: Server) {
    this.#server = server;
    this.#control.createRunProfile(
      "Run",
      vscode.TestRunProfileKind.Run,
      async (asked, stop) => {
        await this.#run(asked, stop);
      },
      true,
    );
    this.#control.createRunProfile("Debug", vscode.TestRunProfileKind.Debug, async (asked, stop) => {
      await this.debug(asked, stop);
    });
    this.#control.resolveHandler = (item) => (item ? undefined : this.#all("**/*.sn"));
    this.#control.refreshHandler = () => this.#all("**/*.sn");
    const files = vscode.workspace.createFileSystemWatcher("**/*.sn");
    this.#parts = [
      this.#control,
      files,
      files.onDidCreate((uri) => this.#soon(uri)),
      files.onDidChange((uri) => this.#soon(uri)),
      files.onDidDelete((uri) => this.#place(uri, [])),
      vscode.workspace.onDidOpenTextDocument(({ uri }) => this.#soon(uri)),
      vscode.workspace.onDidChangeTextDocument(({ document }) => this.#soon(document.uri)),
      server.onChange(({ kind }) => {
        if (kind === "running") for (const { uri } of vscode.workspace.textDocuments) this.#soon(uri);
      }),
    ];
  }

  /** Runs what a lens stands for. Gives nothing when no such test is known. */
  async lens(args: unknown[]): Promise<Count | undefined> {
    const [program, name] = Lens.parse(args);
    const front = vscode.window.activeTextEditor?.document.uri;
    if (front) await this.#look(front);
    return this.#start([...this.#under(program)].filter((item) => this.#tests.get(item)?.name === name));
  }

  /** Runs all tests of a program. */
  async program(program: string): Promise<Count | undefined> {
    if (path.extname(program) === ".sn") await this.#look(vscode.Uri.file(program));
    else await this.#all(new vscode.RelativePattern(vscode.Uri.file(program), "**/*.sn"));
    const item = this.#control.items.get(program);
    return this.#start(item ? [item] : []);
  }

  async #start(include: vscode.TestItem[]): Promise<Count | undefined> {
    if (include.length === 0) return undefined;
    const never = new vscode.CancellationTokenSource();
    return this.#run(new vscode.TestRunRequest(include), never.token).finally(() => never.dispose());
  }

  // Finding them.

  async #all(where: vscode.GlobPattern): Promise<void> {
    for (const uri of await vscode.workspace.findFiles(where)) await this.#look(uri);
  }

  #soon(uri: vscode.Uri): void {
    if (uri.scheme !== "file" || path.extname(uri.path) !== ".sn") return;
    const key = uri.toString();
    clearTimeout(this.#waiting.get(key));
    const look = () => {
      this.#waiting.delete(key);
      this.#look(uri).catch((error) => this.#server.output.error(`no tests of ${uri.fsPath}`, error));
    };
    this.#waiting.set(key, setTimeout(look, 300));
  }

  async #look(uri: vscode.Uri): Promise<void> {
    const client = this.#server.client;
    if (!client || uri.scheme !== "file") return;
    const textDocument = { uri: client.code2ProtocolConverter.asUri(uri) };
    const lenses = (await client.sendRequest(CodeLensRequest.type, { textDocument })) ?? [];
    const found = lenses.flatMap(({ command, range }) => {
      if (command?.command !== lens) return [];
      const [program, name] = Lens.parse(command.arguments);
      return [{ program, name, range: client.protocol2CodeConverter.asRange(range) }];
    });
    this.#place(uri, found);
  }

  /** Puts the tests of a file into the tree. Those that were there stay, with what came of them. */
  #place(uri: vscode.Uri, found: { program: string; name: string; range: vscode.Range }[]): void {
    const file = uri.fsPath;
    const [first] = found;
    for (const [id, top] of this.#control.items) {
      if (id === first?.program) continue;
      top.children.delete(file);
      if (top.children.size === 0) this.#control.items.delete(id);
    }
    if (!first) return;
    const label = vscode.workspace.asRelativePath(first.program, false);
    const top = this.#item(this.#control.items, first.program, label === first.program ? path.basename(label) : label);
    const inside = path.relative(directory(first.program), file);
    const middle = this.#item(top.children, file, inside, uri);
    const kept = found.map(({ program, name, range }) => {
      const item = middle.children.get(name) ?? this.#control.createTestItem(name, name, uri);
      item.range = range;
      this.#tests.set(item, { program, file, name });
      return item;
    });
    middle.children.replace(kept);
  }

  #item(all: vscode.TestItemCollection, id: string, label: string, uri?: vscode.Uri): vscode.TestItem {
    const item = all.get(id) ?? this.#control.createTestItem(id, label, uri);
    all.add(item);
    return item;
  }

  *#under(program: string): Generator<vscode.TestItem> {
    const top = this.#control.items.get(program);
    if (top) yield* this.#leaves(top, new Set());
  }

  *#leaves(item: vscode.TestItem, without: ReadonlySet<vscode.TestItem>): Generator<vscode.TestItem> {
    if (without.has(item)) return;
    if (this.#tests.has(item)) yield item;
    for (const [, child] of item.children) yield* this.#leaves(child, without);
  }

  // Running them.

  /** Runs the tests that were asked for, each in a debug session of its own, one after the other. */
  async debug(asked: vscode.TestRunRequest, stop: vscode.CancellationToken): Promise<Count> {
    const count: Count = { passed: 0, failed: 0, broken: 0 };
    if (!vscode.workspace.isTrusted) return count;
    const run = this.#control.createTestRun(asked);
    try {
      for (const item of this.#asked(asked)) {
        const test = this.#tests.get(item);
        if (!test || stop.isCancellationRequested || run.token.isCancellationRequested) break;
        run.started(item);
        const file = path.relative(directory(test.program), test.file);
        const { code, output } = await debugTest(test.program, { file, name: test.name }, run.token);
        run.appendOutput(output.replaceAll("\n", "\r\n"), undefined, item);
        if (code === 0) {
          count.passed += 1;
          run.passed(item);
        } else if (code === undefined) {
          run.skipped(item);
        } else {
          count.failed += 1;
          run.failed(item, message(output || `exit code ${code}`, directory(test.program)));
        }
      }
    } finally {
      run.end();
    }
    return count;
  }

  /** The tests that a request is about. */
  *#asked(asked: vscode.TestRunRequest): Generator<vscode.TestItem> {
    const without = new Set(asked.exclude);
    for (const top of asked.include ?? Array.from(this.#control.items, ([, item]) => item)) {
      yield* this.#leaves(top, without);
    }
  }

  /** The test of a program with this name, as a request that asks for it alone. */
  request(program: string, name: string): vscode.TestRunRequest | undefined {
    const include = [...this.#under(program)].filter((item) => this.#tests.get(item)?.name === name);
    return include.length === 0 ? undefined : new vscode.TestRunRequest(include);
  }

  async #run(asked: vscode.TestRunRequest, stop: vscode.CancellationToken): Promise<Count> {
    const count: Count = { passed: 0, failed: 0, broken: 0 };
    const snacc = await this.#server.binary();
    if (snacc === undefined || !vscode.workspace.isTrusted) return count;
    // snacc reads what is saved.
    await vscode.workspace.saveAll(false);
    const programs = new Map<string, Map<string, vscode.TestItem>>();
    for (const item of this.#asked(asked)) {
      const test = this.#tests.get(item);
      if (!test) continue;
      const wanted = programs.get(test.program) ?? new Map<string, vscode.TestItem>();
      programs.set(test.program, wanted.set(key(test.file, test.name), item));
    }
    const run = this.#control.createTestRun(asked);
    try {
      for (const [program, wanted] of programs) {
        if (stop.isCancellationRequested || run.token.isCancellationRequested) break;
        await this.#ask(snacc, program, wanted, run, stop, count);
      }
    } finally {
      run.end();
    }
    return count;
  }

  async #ask(
    snacc: string,
    program: string,
    wanted: Map<string, vscode.TestItem>,
    run: vscode.TestRun,
    stop: vscode.CancellationToken,
    count: Count,
  ): Promise<void> {
    const base = directory(program);
    const args = ["test", program, "--json"];
    const [only] = wanted.values();
    // The option takes all names that hold this one. What was not asked for is left out below.
    if (wanted.size === 1 && only) args.push("--only", only.id);
    for (const item of wanted.values()) run.started(item);
    const child = spawn(snacc, args, { cwd: base, stdio: ["ignore", "pipe", "pipe"] });
    const stops = [stop, run.token].map((one) => one.onCancellationRequested(() => child.kill()));
    const ended = new Promise<void>((done, fail) => child.once("close", () => done()).once("error", fail));
    const complaint = text(child.stderr);
    try {
      for await (const line of createInterface(child.stdout)) {
        const { file, name, time, failure } = result(line);
        const at = key(path.join(base, file), name);
        const item = wanted.get(at);
        if (!item) continue;
        wanted.delete(at);
        const took = time / 1e6;
        run.appendOutput(`${failure === null ? "✓" : "✗"} ${file}: ${name}\r\n`, undefined, item);
        if (failure === null) {
          count.passed += 1;
          run.passed(item, took);
        } else {
          count.failed += 1;
          run.failed(item, message(failure, base), took);
        }
      }
      await ended;
      const why = await complaint;
      run.appendOutput(why.replaceAll("\n", "\r\n"));
      for (const item of wanted.values()) {
        if (child.killed) {
          run.skipped(item);
          continue;
        }
        count.broken += 1;
        run.errored(item, message(why || "snacc said nothing about this test.", base));
      }
    } finally {
      for (const one of stops) one.dispose();
    }
  }

  dispose(): void {
    for (const one of this.#waiting.values()) clearTimeout(one);
    for (const one of this.#parts) one.dispose();
  }
}

function key(file: string, name: string): string {
  return `${file}\n${name}`;
}

function message(why: string, base: string): vscode.TestMessage {
  const out = new vscode.TestMessage(why.trimEnd());
  const at = place(why);
  if (at) {
    const from = new vscode.Position(at.line - 1, at.column - 1);
    out.location = new vscode.Location(vscode.Uri.file(path.resolve(base, at.file)), from);
  }
  return out;
}
