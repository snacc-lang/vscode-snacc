import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { environment } from "../../src/debug/config";
import { Gdb, major, unfit } from "../../src/debug/gdb";
import { type Options, type Prepared, Relay } from "../../src/debug/relay";
import { encode, Frames, type Message } from "../../src/debug/wire";

const ready: Prepared = { launch: { program: "/tmp/app" }, commands: ['file "/tmp/app"'] };

function session(options: Partial<Options> = {}, prepare: () => Promise<Prepared | undefined> = async () => ready) {
  const toGdb: Message[] = [];
  const toEditor: Message[] = [];
  let stopped: AbortSignal | undefined;
  const relay = new Relay(
    {
      toGdb: (message) => toGdb.push(message),
      toEditor: (message) => toEditor.push(message),
      prepare: (_, stop) => {
        stopped = stop;
        return prepare();
      },
      log: () => {},
    },
    { library: "/tmp/top/lib", entry: false, panic: 1, ...options },
  );
  let seq = 100;
  const ask = (command: string, args: Record<string, unknown> = {}) => {
    relay.fromEditor({ type: "request", seq: ++seq, command, arguments: args });
    return seq;
  };
  const sent = (command: string) => toGdb.filter((one) => one.type === "request" && one.command === command);
  /** gdb answers the last request of a kind. */
  const answer = (command: string, body: Record<string, unknown> = {}, success = true) => {
    const request_seq = sent(command).at(-1)?.seq ?? 0;
    relay.fromGdb({ type: "response", seq: 0, request_seq, command, success, body });
  };
  const event = (name: string, body: Record<string, unknown> = {}) =>
    relay.fromGdb({ type: "event", seq: 0, event: name, body });
  const responses = () => toEditor.flatMap((one) => (one.type === "response" ? [one] : []));
  const events = () => toEditor.flatMap((one) => (one.type === "event" ? [one] : []));
  return { relay, ask, answer, event, sent, responses, events, stopped: () => stopped };
}

/** One whose program runs. */
function running(options: Partial<Options> = {}) {
  const it = session(options);
  it.ask("configurationDone");
  return it;
}

const turn = () => new Promise((next) => setImmediate(next));

afterEach(() => vi.useRealTimers());

test("what comes behind launch waits until the program is built", async () => {
  let built: (prepared: Prepared) => void = () => {};
  const building = new Promise<Prepared>((done) => {
    built = done;
  });
  const it = session({}, () => building);
  it.ask("launch", { program: "p" });
  it.ask("configurationDone");
  expect(it.sent("launch")).toEqual([]);
  expect(it.sent("configurationDone")).toEqual([]);
  built(ready);
  await turn();
  it.answer("evaluate");
  await turn();
  expect(it.sent("launch").at(0)).toMatchObject({ arguments: { program: "/tmp/app" } });
  expect(it.sent("configurationDone")).toHaveLength(1);
});

test("what gdb says before the program runs is not of the program", () => {
  const it = session();
  const said = (output: string) => it.event("output", { category: "stdout", output });
  said("Breakpoint 2 at 0x118e: file main.sn, line 5.\n");
  it.ask("configurationDone");
  said("one\n");
  expect(it.events().map(({ body }) => body?.output)).toEqual(["one\n"]);
});

test("a program that does not build ends the session, and shows no dialog", async () => {
  const it = session({}, async () => undefined);
  const launch = it.ask("launch");
  await turn();
  expect(it.responses()).toMatchObject([{ request_seq: launch, success: false }]);
  expect(it.responses()[0]?.body).toMatchObject({ error: { showUser: false } });
  expect(it.events().map(({ event }) => event)).toEqual(["terminated"]);
});

test("stop while it builds: the build is told, and everything is answered once", () => {
  const it = session({}, () => new Promise(() => {}));
  const launch = it.ask("launch");
  const breakpoints = it.ask("setBreakpoints");
  const disconnect = it.ask("disconnect");
  expect(it.stopped()?.aborted).toBe(true);
  expect(it.responses().map((one) => [one.request_seq, one.success])).toEqual([
    [disconnect, true],
    [launch, false],
    [breakpoints, false],
  ]);
  expect(it.events().map(({ event }) => event)).toEqual(["terminated"]);
});

test("a gdb that dies leaves nothing unanswered", () => {
  const it = session();
  const asked = it.ask("threads");
  it.relay.end("gdb ended with SIGKILL.");
  it.relay.end("and again");
  expect(it.responses()).toMatchObject([{ request_seq: asked, success: false, message: "gdb ended with SIGKILL." }]);
  expect(it.events().map(({ event }) => event)).toEqual(["output", "terminated"]);
  const late = it.ask("stackTrace");
  expect(it.responses().at(-1)).toMatchObject({ request_seq: late, success: false });
});

test("a gdb that answers something else is said, and one that never answers is not waited for", async () => {
  vi.useFakeTimers();
  const it = session({ patience: 50 });
  it.ask("stackTrace");
  it.answer("stackTrace", { stackFrames: "no list" });
  await vi.advanceTimersByTimeAsync(0);
  expect(it.responses()).toMatchObject([{ command: "stackTrace", success: false }]);
  it.ask("variables", { variablesReference: 4 });
  await vi.advanceTimersByTimeAsync(60);
  expect(it.responses().at(-1)).toMatchObject({ command: "variables", success: false });
});

type Session = ReturnType<typeof session>;

/** The program stops in `exit`, and gdb says who called it. */
async function atExit(it: Session, caller: string, file = "/tmp/top/lib/core/stop.sn") {
  it.event("stopped", { reason: "breakpoint", hitBreakpointIds: [1], threadId: 1 });
  it.answer("stackTrace", { stackFrames: [{ name: "exit" }, { name: caller, source: { path: file } }] });
  await turn();
}

test("a panic stops as an exception, also when its text is behind the stop", async () => {
  const it = running();
  it.event("output", { category: "stdout", output: "before\n" });
  await atExit(it, "die");
  expect(it.events().map(({ event }) => event)).toEqual(["output"]);
  it.event("output", { category: "stdout", output: "panic: no more\n" });
  it.event("output", { category: "stdout", output: "  main.sn:1:1 in main\n" });
  const stop = it.events().find(({ event }) => event === "stopped");
  expect(stop?.body).toMatchObject({ reason: "exception", text: "panic: no more", threadId: 1 });
  const asked = it.ask("exceptionInfo", { threadId: 1 });
  expect(it.responses().at(-1)).toMatchObject({ request_seq: asked, body: { description: "panic: no more" } });
});

test("a program that ends otherwise runs on, and the editor hears nothing of it", async () => {
  const it = session();
  await atExit(it, "main");
  await atExit(it, "die", "/work/main.sn");
  expect(it.sent("continue")).toHaveLength(2);
  expect(it.events()).toEqual([]);
});

test("a panic without a text still stops", async () => {
  vi.useFakeTimers({ toNotFake: ["setImmediate"] });
  const it = session({ patience: 50 });
  await atExit(it, "die");
  await vi.advanceTimersByTimeAsync(60);
  expect(it.events().at(-1)?.body).toMatchObject({ reason: "exception", text: "panic" });
});

test("a gdb that hangs does not keep the session", async () => {
  vi.useFakeTimers();
  const it = session({ farewell: 50 });
  const terminate = it.ask("terminate");
  await vi.advanceTimersByTimeAsync(60);
  expect(it.responses()).toMatchObject([{ request_seq: terminate, success: true }]);
  expect(it.events().map(({ event }) => event)).toEqual(["output", "terminated"]);
});

test("a breakpoint that the editor did not set is not put into its list", () => {
  const it = session();
  it.event("breakpoint", { reason: "new", breakpoint: { id: 1 } });
  it.event("breakpoint", { reason: "changed", breakpoint: { id: 2 } });
  expect(it.events().map(({ body }) => body?.reason)).toEqual(["changed"]);
});

test("the zero byte of a passed test is not shown", () => {
  const it = running();
  it.event("output", { output: "\0" });
  it.event("output", { output: "a\0" });
  expect(it.events().map(({ body }) => body?.output)).toEqual(["a"]);
});

test("frames of the runtime are subtle, those of the program are not", async () => {
  const it = session();
  it.ask("stackTrace");
  const frame = (file?: string) => ({ id: 0, ...(file ? { source: { path: file } } : {}) });
  it.answer("stackTrace", { stackFrames: [frame("/tmp/top/lib/core/stop.sn"), frame("/work/main.sn"), frame()] });
  await turn();
  const subtle = { presentationHint: "subtle" };
  expect(it.responses()[0]?.body?.stackFrames).toEqual([
    { ...frame(), ...subtle, source: { path: "/tmp/top/lib/core/stop.sn", presentationHint: "deemphasize" } },
    frame("/work/main.sn"),
    { ...frame(), ...subtle },
  ]);
});

test("a value that cannot be read says why, and the others stay", async () => {
  const it = session();
  it.ask("variables", { variablesReference: 2 });
  await turn();
  const text = { name: "s", value: "", type: "struct str", variablesReference: 5 };
  it.answer("variables", { variables: [text, { name: "n", value: "3", type: "int" }] });
  await turn();
  it.answer("variables", {}, false);
  await turn();
  await turn();
  expect(it.responses().at(-1)?.body?.variables).toMatchObject([
    { name: "s", value: "<gdb refused variables>", variablesReference: 0 },
    { name: "n", value: "3" },
  ]);
});

test("the registers come last, and stay as they are", async () => {
  const it = session();
  it.ask("scopes", { frameId: 0 });
  it.answer("scopes", {
    scopes: [
      { name: "Registers", variablesReference: 1 },
      { name: "Locals", variablesReference: 2 },
    ],
  });
  await turn();
  expect(it.responses()[0]?.body?.scopes).toMatchObject([{ name: "Locals" }, { name: "Registers" }]);
  it.ask("variables", { variablesReference: 1 });
  const odd = { name: "xmm0", value: "", type: "union vec128", variablesReference: 9 };
  it.answer("variables", { variables: [odd] });
  await turn();
  expect(it.responses().at(-1)?.body?.variables).toEqual([odd]);
  expect(it.sent("variables")).toHaveLength(1);
});

test("the console takes values, and commands of gdb behind a backtick", () => {
  const it = session();
  it.ask("evaluate", { context: "repl", expression: "xs" });
  it.ask("evaluate", { context: "repl", expression: "`info frame" });
  expect(it.sent("evaluate").map((one) => (one.type === "request" ? one.arguments : undefined))).toEqual([
    { context: "watch", expression: "xs" },
    { context: "repl", expression: "info frame" },
  ]);
});

test("messages that come in pieces, and bytes that are no messages", () => {
  const frames = new Frames();
  const bytes = encode({ type: "event", seq: 1, event: "é" });
  expect(frames.take(bytes.subarray(0, 10))).toEqual([]);
  expect(frames.take(Buffer.concat([bytes.subarray(10), bytes]))).toHaveLength(2);
  expect(() => frames.take(Buffer.from("nonsense\r\n\r\n"))).toThrow("length");
  expect(() => new Frames().take(encode({ no: "message" }))).toThrow();
});

test("the version of gdb, and one that is not there", async () => {
  expect(major("GNU gdb (Fedora Linux) 18.1-1.fc44\nCopyright")).toBe(18);
  expect(major("GNU gdb (Ubuntu 15.0.50.20240403-0ubuntu1) 15.0.50.20240403-git")).toBe(15);
  expect(major("GNU gdb (Debian 13.1-3) 13.1")).toBe(13);
  expect(major("lldb version 20")).toBeUndefined();
  expect(await unfit("/nowhere/gdb")).toContain("install gdb 14 or newer");
});

test("a gdb that is too old or says nonsense", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gdb-"));
  const fake = async (name: string, script: string) => {
    const file = path.join(dir, name);
    await writeFile(file, `#!/bin/sh\n${script}\n`);
    await chmod(file, 0o755);
    return file;
  };
  const old = await fake("old", 'echo "GNU gdb (Debian 13.1-3) 13.1"');
  expect(await unfit(old)).toContain("gdb 13 is too old");
  const gone = (file: string) =>
    new Promise<string>((done) => {
      const gdb = new Gdb(file, { message: () => {}, gone: done });
      gdb.send({ type: "request", seq: 1, command: "initialize" });
    });
  expect(await gone(await fake("broken", "echo 'no python' >&2; exit 1"))).toBe("gdb ended with code 1. no python");
  expect(await gone(await fake("noisy", "printf 'hello\\r\\n\\r\\n'; exec cat >/dev/null"))).toContain(
    "cannot be read",
  );
  expect(await gone(path.join(dir, "none"))).toContain("did not start");
  await rm(dir, { recursive: true });
});

test("what gdb started is gone with it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gdb-"));
  const file = path.join(dir, "starts");
  // Says the number of its child in the protocol, and stays.
  const script = String.raw`#!/bin/sh
sleep 600 &
body="{\"type\":\"event\",\"event\":\"$!\"}"
printf "Content-Length: %s\r\n\r\n%s" $(printf %s "$body" | wc -c) "$body"
wait
`;
  await writeFile(file, script);
  await chmod(file, 0o755);
  const { gdb, child } = await new Promise<{ gdb: Gdb; child: number }>((done) => {
    const gdb: Gdb = new Gdb(file, {
      message: (message) => done({ gdb, child: Number(message.type === "event" ? message.event : 0) }),
      gone: () => {},
    });
  });
  expect(child).toBeGreaterThan(1);
  gdb.dispose();
  await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow("ESRCH"));
  await rm(dir, { recursive: true });
});

test("the environment of the program", () => {
  expect(environment({ A: "1", B: "2", C: undefined }, { B: null, D: "4" })).toEqual({ A: "1", D: "4" });
});
