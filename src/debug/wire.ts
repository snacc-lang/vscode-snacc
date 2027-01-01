import * as z from "zod/mini";

/** A message of the debug protocol, as far as the envelope goes. The bodies are read where they are used. */
export const Message = z.discriminatedUnion("type", [
  z.looseObject({
    type: z.literal("request"),
    seq: z.number(),
    command: z.string(),
    arguments: z.optional(z.record(z.string(), z.unknown())),
  }),
  z.looseObject({
    type: z.literal("response"),
    seq: z._default(z.number(), 0),
    request_seq: z.number(),
    command: z.string(),
    success: z.boolean(),
    message: z.optional(z.string()),
    body: z.optional(z.record(z.string(), z.unknown())),
  }),
  z.looseObject({
    type: z.literal("event"),
    seq: z._default(z.number(), 0),
    event: z.string(),
    body: z.optional(z.record(z.string(), z.unknown())),
  }),
]);
export type Message = z.infer<typeof Message>;
export type Request = Extract<Message, { type: "request" }>;
export type Response = Extract<Message, { type: "response" }>;
export type Event = Extract<Message, { type: "event" }>;

/** A variable as gdb gives it. */
export const Variable = z.looseObject({
  name: z._default(z.string(), ""),
  value: z._default(z.string(), ""),
  type: z.optional(z.string()),
  variablesReference: z._default(z.number(), 0),
  namedVariables: z.optional(z.number()),
  indexedVariables: z.optional(z.number()),
  memoryReference: z.optional(z.string()),
});
export type Variable = z.infer<typeof Variable>;

export function encode(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message));
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
}

/** Cuts the bytes that come from gdb into messages. */
export class Frames {
  #held = Buffer.alloc(0);

  /** Gives the messages that are whole now, and throws when the bytes are no protocol. */
  take(bytes: Buffer): Message[] {
    this.#held = Buffer.concat([this.#held, bytes]);
    const out: Message[] = [];
    for (;;) {
      const head = this.#held.indexOf("\r\n\r\n");
      if (head < 0) return out;
      const length = /^Content-Length: (\d+)$/m.exec(this.#held.subarray(0, head).toString())?.[1];
      if (length === undefined) throw new Error("a message without a length");
      const end = head + 4 + Number(length);
      if (this.#held.length < end) return out;
      const body = this.#held.subarray(head + 4, end).toString();
      this.#held = this.#held.subarray(end);
      out.push(Message.parse(JSON.parse(body)));
    }
  }
}
