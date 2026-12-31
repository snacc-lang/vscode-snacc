import { homedir } from "node:os";
import * as vscode from "vscode";
import {
  CloseAction,
  ErrorAction,
  type ExecuteCommandMiddleware,
  LanguageClient,
  RevealOutputChannelOn,
  State,
} from "vscode-languageclient/node";
import { type Answer, find, oldest } from "./find";

export const installing = vscode.Uri.parse("https://snacc.bar/manual/docs/start");

export type Health =
  | { readonly kind: "starting" }
  | { readonly kind: "running"; readonly path: string; readonly version: string }
  | { readonly kind: "absent"; readonly why: string }
  | { readonly kind: "dead"; readonly why: string };

/** How often it comes back by itself within three minutes. */
const restarts = 4;

/** `snacc lsp`, from finding the binary to starting it again. */
export class Server implements vscode.Disposable {
  readonly output = vscode.window.createOutputChannel("snacc", { log: true });
  readonly #changed = new vscode.EventEmitter<Health>();
  readonly onChange = this.#changed.event;
  readonly #execute: NonNullable<ExecuteCommandMiddleware["executeCommand"]>;
  #health: Health = { kind: "starting" };
  #client: LanguageClient | undefined;
  /** Whether the server ended, and is started again. */
  #returns = false;
  #found: Promise<Answer> | undefined;
  #turn: Promise<void> = Promise.resolve();

  constructor(execute: NonNullable<ExecuteCommandMiddleware["executeCommand"]>) {
    this.#execute = execute;
  }

  get health(): Health {
    return this.#health;
  }

  /** The client, while the server answers. */
  get client(): LanguageClient | undefined {
    return this.#client?.isRunning() ? this.#client : undefined;
  }

  /** The binary for everything that does not go through the server. */
  async binary(): Promise<string | undefined> {
    const answer = await this.#found;
    return answer?.kind === "found" ? answer.path : undefined;
  }

  /** Looks for snacc again and starts it, one call after the other. */
  start(): Promise<void> {
    this.#turn = this.#turn.then(async () => {
      await this.#stop();
      await this.#begin();
    });
    return this.#turn;
  }

  async #begin(): Promise<void> {
    this.#say({ kind: "starting" });
    const setting = vscode.workspace.getConfiguration("snacc").get("path");
    this.#found = find(typeof setting === "string" ? setting.trim() : "", {
      system: process.platform,
      home: homedir(),
      env: process.env,
      folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    });
    const answer = await this.#found;
    if (answer.kind !== "found") {
      const why = reason(answer);
      this.output.error(why);
      this.#say({ kind: "absent", why });
      void this.#help(why);
      return;
    }
    this.output.info(`${answer.path} is snacc ${answer.version}`);
    const client = this.#connect(answer.path);
    this.#client = client;
    this.#returns = false;
    client.onDidChangeState(({ newState }) => {
      if (this.#client !== client) {
        // Somebody restarted while this one was still coming up.
        if (newState === State.Running) void client.stop();
        return;
      }
      if (newState === State.Running) {
        this.#returns = false;
        this.#say({ ...answer, kind: "running" });
      }
      if (newState === State.Starting) this.#say({ kind: "starting" });
      // It also counts as stopped right before it comes back.
      if (newState === State.Stopped && !this.#returns && this.#health.kind !== "dead") this.#died();
    });
    // Not waited for: a server that never answers would keep the next start from its turn.
    client.start().catch((error) => this.output.error("the server did not start", error));
  }

  #connect(command: string): LanguageClient {
    const client: LanguageClient = new LanguageClient(
      "snacc",
      "snacc",
      { command, args: ["lsp"] },
      {
        documentSelector: [{ scheme: "file", language: "snacc" }],
        outputChannel: this.output,
        revealOutputChannelOn: RevealOutputChannelOn.Never,
        // The problem matchers have the same owner, so that a mistake is not listed twice.
        diagnosticCollectionName: "snacc",
        middleware: { executeCommand: this.#execute },
        errorHandler: {
          // A pipe that broke has no count. The end of the server follows, and that is what brings it back.
          error: async (error, message, count) =>
            count === undefined
              ? { action: ErrorAction.Continue, handled: true }
              : { ...(await usual.error(error, message, count)), handled: true },
          closed: async () => {
            if (this.#client !== client) return { action: CloseAction.DoNotRestart, handled: true };
            const result = await usual.closed();
            this.#returns = result.action === CloseAction.Restart;
            if (!this.#returns) this.#died();
            return { ...result, handled: true };
          },
        },
      },
    );
    const usual = client.createDefaultErrorHandler(restarts);
    return client;
  }

  async #stop(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    if (client?.isRunning()) await client.stop();
  }

  #died(): void {
    const why = "The snacc server keeps stopping, so it is not started again.";
    this.#say({ kind: "dead", why });
    void vscode.window.showErrorMessage(why, "Restart", "Show output").then((picked) => {
      if (picked === "Restart") return this.start();
      if (picked === "Show output") this.output.show();
    });
  }

  async #help(why: string): Promise<void> {
    const picked = await vscode.window.showWarningMessage(why, "How to install", "Open setting");
    if (picked === "How to install") await vscode.env.openExternal(installing);
    if (picked === "Open setting") await setting();
  }

  #say(health: Health): void {
    this.#health = health;
    this.#changed.fire(health);
  }

  async dispose(): Promise<void> {
    await this.#stop();
    this.#changed.dispose();
    this.output.dispose();
  }
}

export async function setting(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.openSettings", "snacc.path");
}

function reason(answer: Exclude<Answer, { kind: "found" }>): string {
  switch (answer.kind) {
    case "missing":
      return answer.path === undefined
        ? "snacc is not installed yet, or it is in a place where this extension does not look."
        : `There is no snacc at ${answer.path}, where the setting snacc.path leads.`;
    case "old":
      return `snacc ${answer.version} at ${answer.path} is too old for this extension, which needs ${oldest} or later.`;
    case "broken":
      return `${answer.path} does not answer like snacc: ${answer.why}`;
  }
}
