import * as vscode from "vscode";
import * as z from "zod/mini";
import type { Server } from "../server";
import type { Tasks } from "../tasks";
import { Build } from "./build";
import { Config } from "./config";
import { Gdb, panicked } from "./gdb";
import { Relay } from "./relay";

/** The debug adapter of one session: the editor on one side, gdb on the other, the relay between. */
export class Adapter implements vscode.DebugAdapter {
  readonly #send = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  readonly onDidSendMessage = this.#send.event;
  readonly #build: Build;
  readonly #relay: Relay;
  readonly #gdb: Gdb;
  readonly #log: (what: string, error: unknown) => void;

  constructor(server: Server, tasks: Tasks, config: Config, top: string) {
    this.#log = (what, error) => server.output.error(what, error);
    this.#build = new Build(server, tasks, top);
    this.#relay = new Relay(
      {
        toGdb: (message) => this.#gdb.send(message),
        toEditor: (message) => this.#send.fire(message),
        prepare: async (args, stop) => {
          const read = Config.safeParse(args);
          if (!read.success) {
            server.output.error(`the debug configuration is not right: ${z.prettifyError(read.error)}`);
            return undefined;
          }
          return this.#build.run(read.data, stop);
        },
        log: (what, error) => server.output.error(what, ...(error === undefined ? [] : [error])),
      },
      {
        library: this.#build.library,
        entry: config.stopOnEntry && !config.test,
        ...(config.panics ? { panic: panicked } : {}),
      },
    );
    this.#gdb = new Gdb(config.gdb, {
      message: (message) => this.#relay.fromGdb(message),
      gone: (why) => this.#relay.end(why),
    });
  }

  handleMessage(message: vscode.DebugProtocolMessage): void {
    this.#relay.fromEditor(message);
  }

  dispose(): void {
    // Nothing is told any more once the editor lets go.
    this.#send.dispose();
    this.#relay.end();
    this.#gdb.dispose();
    this.#build.dispose().catch((error) => this.#log("the directory of the build stayed", error));
  }
}
