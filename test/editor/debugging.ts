import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import * as vscode from "vscode";
import * as z from "zod/mini";
import { file, inside, open, until } from "./inside";

const Told = z.looseObject({
  type: z.literal("event"),
  event: z.string(),
  body: z.optional(z.looseObject({ reason: z.optional(z.string()), output: z.optional(z.string()) })),
});
const Stack = z.object({
  stackFrames: z.array(
    z.looseObject({
      id: z.number(),
      name: z.string(),
      line: z.number(),
      presentationHint: z.optional(z.string()),
    }),
  ),
});
const Scopes = z.object({ scopes: z.array(z.looseObject({ name: z.string(), variablesReference: z.number() })) });
const Variables = z.object({
  variables: z.array(z.looseObject({ name: z.string(), value: z.string(), variablesReference: z.number() })),
});
const Evaluated = z.looseObject({ result: z.string() });

/** What the sessions told since the last `forget`. */
const told: { event: string; reason?: string | undefined; output?: string | undefined }[] = [];
const stops = () => told.filter(({ event }) => event === "stopped").map(({ reason }) => reason);
const output = () => told.map((one) => one.output ?? "").join("");
const over = () =>
  until(
    "the end of the session",
    () => vscode.debug.activeDebugSession?.name,
    (name) => !name,
  );
/** gdb and the programs of sessions that still run. Their command lines start like this. */
const left = () => {
  try {
    const ours = `^(${tmpdir()}/snacc-debug-|gdb .* -i dap$)`;
    return execFileSync("pgrep", ["-af", ours], { encoding: "utf8" }).trim();
  } catch {
    // pgrep says with its code that there is none.
    return "";
  }
};

function breakAt(uri: vscode.Uri, line: number, condition?: string): void {
  const at = new vscode.Location(uri, new vscode.Position(line - 1, 0));
  vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(at, true, condition)]);
}

function start(program: string, more: Record<string, unknown> = {}): Thenable<boolean> {
  const config = { type: "snacc", request: "launch", name: "Debug program", program: file(program).fsPath, ...more };
  return vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], config);
}

async function stopped(count: number): Promise<vscode.DebugSession> {
  await until("a stop", stops, (all) => all.length >= count).catch((error) => {
    throw new Error(`${error.message}, after ${JSON.stringify(told).slice(-3000)}`);
  });
  // The oldest VS Code names the session a moment after its stop.
  const session = await until(
    "the session",
    () => vscode.debug.activeDebugSession,
    (one) => one !== undefined,
  );
  assert.ok(session);
  return session;
}

async function frames(session: vscode.DebugSession) {
  return Stack.parse(await session.customRequest("stackTrace", { threadId: 1 })).stackFrames;
}

async function locals(session: vscode.DebugSession) {
  const [top] = (await frames(session)).filter((one) => one.presentationHint !== "subtle");
  assert.ok(top);
  const { scopes } = Scopes.parse(await session.customRequest("scopes", { frameId: top.id }));
  assert.equal(scopes.at(-1)?.name, "Registers");
  const all = [];
  for (const { name, variablesReference } of scopes) {
    if (name === "Registers") continue;
    all.push(...Variables.parse(await session.customRequest("variables", { variablesReference })).variables);
  }
  return { frame: top, all: Object.fromEntries(all.map((one) => [one.name, one])) };
}

describe("debugging", () => {
  if (process.platform !== "linux") return;
  const main = () => file("debug", "main.sn");
  let tracker: vscode.Disposable;

  before(async () => {
    const { server } = await inside();
    await until(
      "the server",
      () => server.health.kind,
      (kind) => kind === "running",
    );
    tracker = vscode.debug.registerDebugAdapterTrackerFactory("snacc", {
      createDebugAdapterTracker: () => ({
        onDidSendMessage: (message: unknown) => {
          const read = Told.safeParse(message);
          if (read.success) told.push({ ...read.data.body, event: read.data.event });
        },
      }),
    });
  });
  after(() => tracker.dispose());
  afterEach(async () => {
    await vscode.debug.stopDebugging();
    await over();
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    told.length = 0;
    await until("no process of a session", left, (all) => all === "");
  });

  it("stops at a breakpoint, shows values as snacc prints them, and steps", async () => {
    breakAt(main(), 8);
    const own = vscode.debug.breakpoints.length;
    await start("debug", { args: ["two words", "$HOME"], env: { WHO: "me" } });
    const session = await stopped(1);
    const { frame, all } = await locals(session);
    assert.equal(frame.line, 8);
    assert.equal(all.names?.value, '["ann", "bo"]');
    assert.equal(all.p?.value, 'Point(x = 4, name = "here")');
    assert.equal(all.sum?.value, "8");
    const ref = all.names?.variablesReference;
    const items = Variables.parse(
      await session.customRequest("variables", { variablesReference: ref, filter: "indexed", start: 0, count: 2 }),
    );
    assert.deepEqual(
      items.variables.map(({ value }) => value),
      ['"ann"', '"bo"'],
    );
    for (const context of ["hover", "watch", "repl"]) {
      const said = await session.customRequest("evaluate", { expression: "p", frameId: frame.id, context });
      assert.equal(Evaluated.parse(said).result, 'Point(x = 4, name = "here")', context);
    }
    assert.match(output(), /two words.*\$HOME.*Some\("me"\)/);
    await session.customRequest("next", { threadId: 1 });
    await stopped(2);
    assert.equal((await frames(session))[0]?.line, 9);
    await session.customRequest("stepIn", { threadId: 1 });
    await stopped(3);
    assert.match((await frames(session))[0]?.name ?? "", /at$/);
    assert.deepEqual(stops(), ["breakpoint", "step", "step"]);
    assert.equal(vscode.debug.breakpoints.length, own, "the list of breakpoints is that of the editor");
    assert.doesNotMatch(output(), /Breakpoint \d/);
  });

  it("stops at a panic, with the program on top", async () => {
    // F5 without a launch.json takes the program in front.
    await open(main());
    await vscode.commands.executeCommand("workbench.action.debug.start");
    const session = await stopped(1);
    assert.deepEqual(stops(), ["exception"]);
    const all = await frames(session);
    assert.equal(all[0]?.presentationHint, "subtle");
    const first = all.find((one) => one.presentationHint !== "subtle");
    assert.equal(first?.line, 14);
    await until(
      "the frame of the program",
      () => vscode.debug.activeStackItem,
      (item) => item instanceof vscode.DebugStackFrame && item.frameId === first?.id,
    );
    const said = await session.customRequest("exceptionInfo", { threadId: 1 });
    assert.match(z.looseObject({ description: z.string() }).parse(said).description, /^panic: index 8 out of bounds/);
  });

  it("stops at the entry, and not at a panic when told so", async () => {
    await start("debug", { stopOnEntry: true, panics: false });
    const session = await stopped(1);
    assert.deepEqual(stops(), ["entry"]);
    await session.customRequest("continue", { threadId: 1 });
    await over();
    assert.deepEqual(stops(), ["entry"]);
    assert.match(output(), /panic: index 8 out of bounds/);
  });

  it("debugs one test from the test view", async () => {
    const { tests } = await inside();
    const program = file("debug").fsPath;
    await tests.program(program);
    const request = tests.request(program, "twice");
    assert.ok(request);
    breakAt(main(), 18);
    const never = new vscode.CancellationTokenSource();
    const count = tests.debug(request, never.token);
    const session = await stopped(1);
    assert.equal((await locals(session)).all.four?.value, "4");
    await session.customRequest("continue", { threadId: 1 });
    assert.deepEqual(await count, { passed: 1, failed: 0, broken: 0 });
    never.dispose();
  });

  it("pauses and ends a program that never does", async () => {
    await start("spin");
    await until(
      "the program",
      () => left(),
      (all) => /snacc-debug-[^/]+\/app$/m.test(all),
    );
    const session = vscode.debug.activeDebugSession;
    assert.ok(session);
    await session.customRequest("pause", { threadId: 1 });
    await stopped(1);
    assert.deepEqual(stops(), ["pause"]);
    await session.customRequest("continue", { threadId: 1 });
  });

  it("can be stopped while it builds", async () => {
    // `startDebugging` comes back once the program runs, so it is not waited for.
    const started = start("debug");
    await until(
      "the build",
      () => vscode.tasks.taskExecutions.map(({ task }) => task.name),
      (all) => all.includes("debug debug"),
    );
    await vscode.debug.stopDebugging();
    await started;
    await over();
    assert.deepEqual(stops(), []);
  });

  it("starts nothing when the program has a mistake, or gdb is not there", async () => {
    await start("broken");
    await over();
    assert.deepEqual(stops(), []);
    assert.equal(await start("debug", { gdb: "/nowhere/gdb" }), false);
  });
});
