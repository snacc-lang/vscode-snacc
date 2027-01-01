import * as z from "zod/mini";
import { Written } from "./panic";
import { Values } from "./values";
import { type Event, Message, type Request, type Response, Variable } from "./wire";

/** What has to be there before gdb can start the program. */
export type Prepared = {
  /** What gdb gets for `launch`. */
  readonly launch: Record<string, unknown>;
  /** Commands of gdb that go in front of it. */
  readonly commands: readonly string[];
};

export type Ends = {
  toGdb(message: Message): void;
  toEditor(message: Message): void;
  /** Builds the program. Gives nothing when it did not build, or when the signal says to stop. */
  prepare(args: Record<string, unknown>, stop: AbortSignal): Promise<Prepared | undefined>;
  /** For what went wrong on the way, which does not end the session. */
  log(what: string, error?: unknown): void;
};

export type Options = {
  /** The number of the breakpoint of gdb in `exit`, which a panic goes through. */
  readonly panic?: number;
  /** Where core and std stand: what is from there is not what somebody wrote. */
  readonly library: string;
  readonly entry: boolean;
  /** How long gdb and the output of the program are waited for, in milliseconds. */
  readonly patience?: number;
  /** How long gdb has to end the program, before the session ends without it. */
  readonly farewell?: number;
};

type Pending =
  | { readonly from: "editor"; readonly seq: number; readonly request: Request }
  | { readonly from: "relay"; done(response: Response): void };

const Count = z.optional(z.number());
const Asked = z.looseObject({
  variablesReference: z.number(),
  filter: z.optional(z.string()),
  start: Count,
  count: Count,
});
const Listed = z.looseObject({ variables: z.array(Variable) });
const Evaluated = z.looseObject({
  result: z.string(),
  type: z.optional(z.string()),
  variablesReference: z._default(z.number(), 0),
  namedVariables: Count,
  indexedVariables: Count,
  memoryReference: z.optional(z.string()),
});
const Scopes = z.looseObject({
  scopes: z.array(z.looseObject({ name: z.string(), variablesReference: z.number() })),
});
const Source = z.looseObject({ path: z.optional(z.string()), name: z.optional(z.string()) });
const Stack = z.looseObject({
  stackFrames: z.array(z.looseObject({ source: z.optional(Source), presentationHint: z.optional(z.string()) })),
});
const Stopped = z.looseObject({ reason: z.string(), hitBreakpointIds: z.optional(z.array(z.number())) });
const Output = z.looseObject({ output: z.string() });
const Callers = z.looseObject({
  stackFrames: z.array(z.looseObject({ name: z.string(), source: z.optional(Source) })),
});

/** Requests after which the program runs, so that nothing that was shown holds any more. */
const running = new Set(["continue", "next", "stepIn", "stepOut", "stepBack", "reverseContinue", "goto"]);

/** Stands between the editor and gdb, and rewrites what goes through. */
export class Relay {
  readonly #ends: Ends;
  readonly #options: Options;
  readonly #values: Values;
  readonly #written = new Written();
  readonly #pending = new Map<number, Pending>();
  readonly #registers = new Set<number>();
  #launching: Request | undefined;
  /** What waits for the program to be built. */
  #held: Request[] | undefined;
  readonly #building = new AbortController();
  #sent = 0;
  #answered = 0;
  #stopped: { message: string; trace: string } | undefined;
  #panicked: (() => void) | undefined;
  #entry: boolean;
  #over = false;
  /** Whether the editor is done with what comes before the program runs. */
  #begun = false;
  /** Whether gdb said itself that the program is gone. */
  #terminated = false;
  /** Whether the editor asked to disconnect, after which gdb may end without a word. */
  #leaving = false;

  constructor(ends: Ends, options: Options) {
    this.#ends = ends;
    this.#options = options;
    this.#entry = options.entry;
    this.#values = new Values({
      children: async (variablesReference, start, count) => {
        const args = { variablesReference, ...(start === undefined ? {} : { start, count }) };
        return Listed.parse(await this.#ask("variables", args)).variables;
      },
      evaluate: async (expression) => {
        const body = Evaluated.parse(await this.#ask("evaluate", { expression, context: "watch" }));
        const { result, ...rest } = body;
        return { ...rest, name: "", value: result };
      },
    });
  }

  fromEditor(raw: unknown): void {
    const read = Message.safeParse(raw);
    if (!read.success || read.data.type !== "request") {
      this.#ends.log(`the editor sent what is no request: ${JSON.stringify(raw)}`);
      return;
    }
    const request = read.data;
    if (this.#held && (request.command === "disconnect" || request.command === "terminate")) {
      this.#reply(request, {});
      this.end();
      return;
    }
    if (this.#over) {
      if (request.command === "disconnect") this.#reply(request, {});
      // The editor asks once more for what is not there any more.
      else if (request.command === "threads") this.#reply(request, { threads: [] });
      else this.#refuse(request, "the session is over", false);
      return;
    }
    if (this.#held) this.#held.push(request);
    else this.#take(request);
  }

  fromGdb(message: Message): void {
    if (this.#over) return;
    if (message.type === "response") this.#response(message);
    else if (message.type === "event") this.#event(message);
    else this.#ends.log(`gdb asks for ${message.command}, which nothing answers`);
  }

  /** gdb is gone, or the session has to end. Nothing that was asked stays without an answer. */
  end(why?: string): void {
    if (this.#over) return;
    this.#over = true;
    this.#building.abort();
    if (why !== undefined && !this.#leaving) this.#say(`${why}\n`);
    // After a disconnect, that gdb ended is no news.
    const reason = this.#leaving || why === undefined ? "the session is over" : why;
    for (const pending of this.#pending.values()) {
      // Without a dialog: what went wrong is in the console.
      if (pending.from === "editor") this.#refuse(pending.request, reason, false);
      else pending.done({ type: "response", seq: 0, request_seq: 0, command: "", success: false });
    }
    this.#pending.clear();
    if (this.#launching) this.#refuse(this.#launching, reason, false);
    for (const request of this.#held ?? []) this.#refuse(request, reason, false);
    this.#launching = undefined;
    this.#held = undefined;
    if (!this.#terminated) this.#send("terminated", {});
  }

  // From the editor.

  #take(request: Request): void {
    const args = request.arguments ?? {};
    if (running.has(request.command)) this.#ran();
    if (request.command === "configurationDone") this.#begun = true;
    if (request.command === "disconnect") this.#leaving = true;
    switch (request.command) {
      case "initialize":
        this.#forward({
          ...request,
          arguments: { ...args, supportsVariableType: true, supportsMemoryReferences: true },
        });
        return;
      case "launch":
        this.#guard(request, this.#launch(request, args));
        return;
      case "variables": {
        const asked = Asked.safeParse(args);
        if (asked.success && !this.#registers.has(asked.data.variablesReference)) {
          this.#guard(request, this.#variables(request, asked.data));
          return;
        }
        break;
      }
      case "evaluate": {
        const { context, expression } = args;
        // What is typed into the console is a value, unless it says that it is for gdb.
        if (context === "repl" && typeof expression === "string") {
          const command = /^(?:`|-exec )(.*)$/s.exec(expression)?.[1];
          // A command of gdb may change what was read.
          if (command !== undefined) this.#values.forget();
          const changed = command === undefined ? { ...args, context: "watch" } : { ...args, expression: command };
          this.#forward({ ...request, arguments: changed });
          return;
        }
        break;
      }
      case "exceptionInfo": {
        const { message = "The program stopped", trace = "" } = this.#stopped ?? {};
        this.#reply(request, {
          exceptionId: "panic",
          description: message,
          breakMode: "always",
          details: { message, stackTrace: trace },
        });
        return;
      }
    }
    this.#forward(request);
  }

  async #launch(request: Request, args: Record<string, unknown>): Promise<void> {
    this.#launching = request;
    this.#held = [];
    const prepared = await this.#ends.prepare(args, this.#building.signal);
    if (this.#over) return;
    // Without a word of its own: the editor would put a dialog over the list of mistakes, which says it.
    if (!prepared) return this.end();
    for (const expression of prepared.commands) {
      await this.#ask("evaluate", { expression, context: "repl" }).catch((error) =>
        this.#ends.log(`gdb did not take "${expression}"`, error),
      );
    }
    const held = this.#held ?? [];
    this.#launching = undefined;
    this.#held = undefined;
    this.#forward({ ...request, arguments: prepared.launch });
    for (const one of held) this.#take(one);
  }

  async #variables(request: Request, asked: z.infer<typeof Asked>): Promise<void> {
    const { variablesReference, filter, start, count } = asked;
    const own = await this.#values.unfold(variablesReference, filter, start, count);
    if (own) {
      this.#reply(request, { variables: own });
      return;
    }
    const body = await this.#ask("variables", asked);
    const variables: Variable[] = [];
    for (const one of Listed.parse(body).variables) variables.push(await this.#values.show(one));
    this.#reply(request, { ...body, variables });
  }

  // From gdb.

  #response(response: Response): void {
    const pending = this.#pending.get(response.request_seq);
    if (!pending) return;
    this.#pending.delete(response.request_seq);
    if (pending.from === "relay") {
      pending.done(response);
      return;
    }
    const { request, seq } = pending;
    const back = { ...response, request_seq: seq, seq: ++this.#answered };
    if (!response.success) {
      this.#ends.toEditor(back);
      return;
    }
    this.#guard(request, this.#rewrite(request, back));
  }

  async #rewrite(request: Request, response: Response): Promise<void> {
    const body = response.body ?? {};
    switch (request.command) {
      case "initialize":
        this.#ends.toEditor({
          ...response,
          body: {
            ...body,
            // Those of gdb are for Ada and C++.
            exceptionBreakpointFilters: [],
            supportsExceptionInfoRequest: true,
            supportsSetVariable: false,
            supportsSetExpression: false,
          },
        });
        return;
      case "stackTrace": {
        const stack = Stack.parse(body);
        const stackFrames = stack.stackFrames.map((frame) => this.#frame(frame));
        this.#ends.toEditor({ ...response, body: { ...stack, stackFrames } });
        return;
      }
      case "scopes": {
        const { scopes } = Scopes.parse(body);
        const registers = (name: string) => name === "Registers";
        for (const one of scopes) if (registers(one.name)) this.#registers.add(one.variablesReference);
        const ordered = scopes.toSorted((a, b) => Number(registers(a.name)) - Number(registers(b.name)));
        this.#ends.toEditor({ ...response, body: { ...body, scopes: ordered } });
        return;
      }
      case "variables": {
        // Only the registers come here, and what is inside of them.
        for (const one of Listed.parse(body).variables) this.#registers.add(one.variablesReference);
        this.#registers.delete(0);
        break;
      }
      case "evaluate": {
        if (request.arguments?.context === "repl") break;
        const { result, ...rest } = Evaluated.parse(body);
        const { name: _, value, ...shown } = await this.#values.show({ ...rest, name: "", value: result });
        this.#ends.toEditor({ ...response, body: { ...shown, result: value } });
        return;
      }
    }
    this.#ends.toEditor(response);
  }

  #frame(frame: z.infer<typeof Stack>["stackFrames"][number]): Record<string, unknown> {
    const file = frame.source?.path;
    const runtime = file?.startsWith(`${this.#options.library}/`) ?? false;
    if (file !== undefined && !runtime) return frame;
    const source = frame.source && { ...frame.source, presentationHint: "deemphasize" };
    return { ...frame, presentationHint: "subtle", ...(source ? { source } : {}) };
  }

  #event(event: Event): void {
    const body = event.body ?? {};
    // The program does not run yet, so these are words of gdb: up to version 16 it says something about each new
    // breakpoint, whatever its logging is set to. About one that is set later it still does.
    if (event.event === "output" && !this.#begun) return;
    if (event.event === "output") {
      const output = Output.safeParse(body);
      if (output.success) {
        this.#written.add(output.data.output);
        // A test says with a zero byte that it passed.
        const clean = output.data.output.replaceAll("\0", "");
        if (clean !== "") this.#send("output", { ...body, output: clean });
        this.#panicked?.();
        return;
      }
    }
    if (event.event === "continued") this.#ran();
    if (event.event === "terminated") this.#terminated = true;
    // A breakpoint that the editor did not ask for, like the one for panics, is not one of its list. It would
    // take it over, and set it again in every session that follows.
    if (event.event === "breakpoint" && body.reason === "new") return;
    if (event.event === "stopped") {
      this.#stop(Stopped.parse(body), body);
      return;
    }
    this.#send(event.event, body);
  }

  #stop(stopped: z.infer<typeof Stopped>, body: Record<string, unknown>): void {
    this.#values.forget();
    this.#registers.clear();
    const panic = this.#options.panic;
    const entry = this.#entry;
    this.#entry = false;
    const hit = stopped.hitBreakpointIds ?? [];
    if (panic !== undefined && hit.length === 1 && hit[0] === panic) {
      this.#atExit(body).catch((error) => {
        this.#ends.log("it is not known why the program stopped", error);
        this.#send("stopped", body);
      });
    } else if (stopped.reason === "signal") {
      const message = "The program got a signal: a stack overflow, or memory that was used wrongly.";
      this.#except(body, "Paused on a signal", { message, trace: "" });
    } else {
      this.#send("stopped", entry ? { ...body, reason: "entry" } : body);
    }
  }

  /**
   * Every end of a program goes through `exit`, and a panic comes from `die`. By then all of its text is written.
   * gdb could tell the two apart itself, but only with a condition of Python, which can make it hang.
   */
  async #atExit(body: Record<string, unknown>): Promise<void> {
    const threadId = body.threadId;
    const [, caller] = Callers.parse(await this.#ask("stackTrace", { threadId, levels: 2 })).stackFrames;
    if (caller?.name !== "die" || !caller.source?.path?.startsWith(`${this.#options.library}/`)) {
      await this.#ask("continue", { threadId });
      return;
    }
    // The text comes from another thread of gdb, and may be behind the stop.
    const tell = () => {
      const said = this.#written.panic();
      if (!said) return false;
      this.#panicked = undefined;
      clearTimeout(late);
      this.#except(body, "Paused on a panic", said);
      return true;
    };
    const late = setTimeout(() => {
      this.#panicked = undefined;
      this.#except(body, "Paused on a panic", { message: "panic", trace: "" });
    }, this.#options.patience ?? 2_000);
    if (!tell()) this.#panicked = tell;
  }

  #except(body: Record<string, unknown>, description: string, said: { message: string; trace: string }): void {
    if (this.#over) return;
    this.#stopped = said;
    this.#send("stopped", { ...body, reason: "exception", description, text: said.message });
  }

  #ran(): void {
    this.#stopped = undefined;
    this.#written.clear();
    this.#values.forget();
    this.#registers.clear();
  }

  // Sending.

  #forward(request: Request): void {
    const seq = ++this.#sent;
    this.#pending.set(seq, { from: "editor", seq: request.seq, request });
    if (request.command === "disconnect" || request.command === "terminate") this.#farewell(seq, request);
    this.#ends.toGdb({ ...request, seq });
  }

  /** gdb can hang, as when it is paused while it starts the program. Stop has to work all the same. */
  #farewell(seq: number, request: Request): void {
    setTimeout(() => {
      if (this.#over || !this.#pending.delete(seq)) return;
      this.#reply(request, {});
      this.end("gdb did not answer, so the session was ended without it.");
    }, this.#options.farewell ?? 5_000).unref();
  }

  /** A request of its own, for what the answer to the editor needs. */
  #ask(command: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.#over) return Promise.reject(new Error("the session is over"));
    const seq = ++this.#sent;
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => {
        this.#pending.delete(seq);
        reject(new Error(`gdb did not answer ${command}`));
      }, this.#options.patience ?? 10_000);
      const done = (response: Response) => {
        clearTimeout(late);
        if (response.success) resolve(response.body ?? {});
        else reject(new Error(response.message ?? `gdb refused ${command}`));
      };
      this.#pending.set(seq, { from: "relay", done });
      this.#ends.toGdb({ type: "request", seq, command, arguments: args });
    });
  }

  /** What fails on the way to an answer still gets one. */
  #guard(request: Request, answering: Promise<void>): void {
    answering.catch((error) => {
      if (this.#over) return;
      this.#ends.log(`no answer for ${request.command}`, error);
      this.#refuse(request, error instanceof Error ? error.message : String(error));
    });
  }

  #reply(request: Request, body: Record<string, unknown>): void {
    const { command, seq: request_seq } = request;
    this.#ends.toEditor({ type: "response", seq: ++this.#answered, request_seq, command, success: true, body });
  }

  #refuse(request: Request, why: string, shown = true): void {
    const { command, seq: request_seq } = request;
    const body = { error: { id: 1, format: why, showUser: shown } };
    const head = { type: "response" as const, seq: ++this.#answered, request_seq, command };
    this.#ends.toEditor({ ...head, success: false, message: why, body });
  }

  #send(event: string, body: Record<string, unknown>): void {
    this.#ends.toEditor({ type: "event", seq: ++this.#answered, event, body });
  }

  #say(output: string): void {
    this.#send("output", { category: "important", output });
  }
}
