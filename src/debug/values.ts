import { bare, cast, type Spelled, spelled } from "./spelled";
import { bytes, quote } from "./text";
import type { Variable } from "./wire";

/** What is asked of gdb to show a value. */
export type Source = {
  children(ref: number, start?: number, count?: number): Promise<Variable[]>;
  evaluate(expression: string): Promise<Variable>;
};

/** How long a summary gets, and a string in it. */
const most = { line: 120, string: 200, depth: 6 };
const more = "...";

type Variant = { readonly name: string; readonly fields: Variable[] };

/** Stands where something cannot be read, and says why. */
function unread(why: string): Variable {
  return { name: "...", value: why, variablesReference: 0 };
}

/** Asks only once for each thing, until the program runs on. */
class Asked implements Source {
  readonly #source: Source;
  readonly #children = new Map<string, Promise<Variable[]>>();
  readonly #values = new Map<string, Promise<Variable>>();

  constructor(source: Source) {
    this.#source = source;
  }

  children(ref: number, start?: number, count?: number): Promise<Variable[]> {
    const key = `${ref} ${start} ${count}`;
    const known = this.#children.get(key) ?? this.#source.children(ref, start, count);
    this.#children.set(key, known);
    return known;
  }

  evaluate(expression: string): Promise<Variable> {
    const known = this.#values.get(expression) ?? this.#source.evaluate(expression);
    this.#values.set(expression, known);
    return known;
  }

  forget(): void {
    this.#children.clear();
    this.#values.clear();
  }
}

/** Shows values of gdb the way snacc prints them. */
export class Values {
  readonly #source: Asked;
  /** What a reference stands for, when its children are not those of gdb. */
  readonly #seen = new Map<number, Variable>();

  constructor(source: Source) {
    this.#source = new Asked(source);
  }

  forget(): void {
    this.#seen.clear();
    this.#source.forget();
  }

  /** The variable as the editor should get it. One that cannot be read says why, and the others stay. */
  async show(variable: Variable): Promise<Variable> {
    try {
      return await this.#shown(variable);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { ...variable, value: `<${why}>`, variablesReference: 0 };
    }
  }

  async #shown(variable: Variable): Promise<Variable> {
    const value = await this.#text(variable, most.line, 0);
    const { memoryReference, namedVariables, indexedVariables, ...rest } = variable;
    const out: Variable = { ...rest, value };
    const at = await this.#through(variable);
    // What is behind a reference is what somebody wrote down.
    if (at.type !== undefined) out.type = bare(at.type);
    const kind = spelled(at.type ?? "").kind;
    const leaf = kind === "str" || (kind === "record" && (await this.#variant(at))?.fields.length === 0);
    if (leaf) return { ...out, variablesReference: 0 };
    if (variable.variablesReference === 0) {
      return memoryReference === undefined ? out : { ...out, memoryReference };
    }
    this.#seen.set(variable.variablesReference, at);
    if (kind === "list" || kind === "set") {
      const list = kind === "set" ? await this.#items(at) : at;
      return { ...out, indexedVariables: list === undefined ? 0 : await this.#length(list) };
    }
    if (kind === "array" && indexedVariables !== undefined) return { ...out, indexedVariables };
    return namedVariables === undefined ? out : { ...out, namedVariables };
  }

  /** What unfolds under a reference that `show` gave. Nothing is said when it is one of gdb. */
  async unfold(ref: number, filter?: string, start = 0, count = 0): Promise<Variable[] | undefined> {
    const variable = this.#seen.get(ref);
    if (variable === undefined) return undefined;
    const kind = spelled(variable.type ?? "").kind;
    // The editor asks for both, and what has places has no names.
    if (filter === "named" && (kind === "array" || kind === "list" || kind === "set")) return [];
    if (kind === "array") return this.#each(await this.#source.children(variable.variablesReference, start, count));
    if (kind === "list") return this.#each(await this.#range(variable, start, count));
    if (kind === "set") {
      const items = await this.#items(variable);
      if (items) return this.#each(await this.#range(items, start, count));
    }
    if (kind === "map") {
      // Enough for what somebody unfolds by hand.
      const entries = await this.#entries(variable, 0, 1000);
      if (entries) {
        const out: Variable[] = [];
        for (const [key, value] of entries) {
          out.push({ ...(await this.show(value)), name: await this.#text(key, most.line, 1) });
        }
        return out;
      }
    }
    if (kind === "record") {
      const variant = await this.#variant(variable);
      if (variant) return this.#each(variant.fields);
    }
    return this.#each(await this.#source.children(variable.variablesReference));
  }

  async #each(all: Variable[]): Promise<Variable[]> {
    const out: Variable[] = [];
    for (const one of all) out.push(await this.show(one));
    return out;
  }

  /** A reference or a boxed value stands for what it leads to. */
  async #through(variable: Variable): Promise<Variable> {
    const type = variable.type ?? "";
    if (!/^(struct|enum) .* \*+$/.test(type) || variable.variablesReference === 0) return variable;
    const [target] = await this.#source.children(variable.variablesReference);
    return target === undefined ? variable : this.#through({ ...target, name: variable.name });
  }

  async #text(variable: Variable, room: number, depth: number): Promise<string> {
    const at = await this.#through(variable);
    const type = at.type ?? "";
    const kind: Spelled = spelled(type);
    switch (kind.kind) {
      case "byte":
        return /^-?\d+/.exec(at.value)?.[0] ?? at.value;
      case "float":
        return /^-?\d+$/.test(at.value) ? `${at.value}.0` : at.value;
      case "plain":
      case "pointer":
        return at.value;
      case "str":
        return this.#string(at);
    }
    if (depth >= most.depth || room <= 0) return more;
    if (kind.kind === "array") {
      const length = at.indexedVariables ?? 0;
      return this.#join("[", "]", length, room, depth, (i) => this.#at(at.variablesReference, i));
    }
    if (kind.kind === "list") return this.#list("[", "]", at, room, depth);
    if (kind.kind === "set") {
      const items = await this.#items(at);
      if (items) return this.#list("Set([", "])", items, room, depth);
    }
    if (kind.kind === "map") {
      const order = await this.#field(at, "order");
      if (order) {
        const length = await this.#length(order);
        return this.#join("Map(", ")", length, room, depth, async (i) => (await this.#entries(at, i, 1))?.[0]);
      }
    }
    if (kind.kind === "record") {
      const variant = await this.#variant(at);
      if (variant) {
        return variant.fields.length === 0 ? variant.name : this.#fields(variant.name, variant.fields, room, depth);
      }
    }
    const name = kind.kind === "record" ? kind.name : "";
    return this.#fields(name, await this.#source.children(at.variablesReference), room, depth);
  }

  async #string(variable: Variable): Promise<string> {
    const fields = await this.#source.children(variable.variablesReference);
    const length = Number(fields.find(({ name }) => name === "len")?.value);
    const content = fields.find(({ name }) => name === "bytes");
    if (length === 0) return '""';
    const read = content && bytes(content.value);
    // A string that moved away or is not there yet holds anything.
    if (!read || !(length > 0)) return content?.value ?? variable.value;
    const shown = read.bytes.slice(0, Math.min(length, most.string));
    // gdb leaves out a zero at the end.
    while (!read.cut && shown.length < Math.min(length, most.string)) shown.push(0);
    return shown.length < length ? `${quote(shown)}${more}` : quote(shown);
  }

  async #fields(name: string, fields: Variable[], room: number, depth: number): Promise<string> {
    let out = `${name}(`;
    for (const [i, field] of fields.entries()) {
      if (i > 0) out += ", ";
      if (out.length >= room) return `${out}${more})`;
      // Fields without a name are numbered.
      if (!/^\d+$/.test(field.name)) out += `${field.name} = `;
      out += await this.#text(field, room - out.length, depth + 1);
    }
    return `${out})`;
  }

  async #join(
    open: string,
    close: string,
    length: number,
    room: number,
    depth: number,
    item: (i: number) => Promise<Variable | readonly Variable[] | undefined>,
  ): Promise<string> {
    let out = open;
    for (let i = 0; i < length; i++) {
      if (i > 0) out += ", ";
      if (out.length >= room) return `${out}${more}${close}`;
      const got = await item(i);
      // What is not read has no type.
      if (got === undefined || ("value" in got && got.type === undefined)) return `${out}${more}${close}`;
      if ("value" in got) out += await this.#text(got, room - out.length, depth + 1);
      else {
        const pair: string[] = [];
        for (const one of got) pair.push(await this.#text(one, room - out.length, depth + 1));
        out += `(${pair.join(", ")})`;
      }
    }
    return out + close;
  }

  async #list(open: string, close: string, list: Variable, room: number, depth: number): Promise<string> {
    const length = await this.#length(list);
    return this.#join(open, close, length, room, depth, async (i) => (await this.#range(list, i, 1))[0]);
  }

  async #at(ref: number, i: number): Promise<Variable | undefined> {
    return (await this.#source.children(ref, i, 1))[0];
  }

  async #field(variable: Variable, name: string): Promise<Variable | undefined> {
    return (await this.#source.children(variable.variablesReference)).find((one) => one.name === name);
  }

  async #length(list: Variable): Promise<number> {
    const length = Number((await this.#field(list, "len"))?.value);
    return Number.isSafeInteger(length) && length > 0 ? length : 0;
  }

  /** Some items of a list. */
  async #range(list: Variable, start: number, count: number): Promise<Variable[]> {
    const length = await this.#length(list);
    const end = Math.min(length, count === 0 ? length : start + count);
    const items = await this.#field(list, "items");
    if (!items || start >= end) return [];
    const type = items.type ?? "";
    if (spelled(type).kind !== "pointer") {
      return this.#source.children(items.variablesReference, start, end - start);
    }
    // gdb cannot step through items that have a length of their own, so each is asked for by its address.
    const to = cast(type);
    const address = items.memoryReference ?? /^0x[0-9a-f]+/.exec(items.value)?.[0];
    if (to === undefined || address === undefined) return [unread(`items of ${bare(type)} are not shown`)];
    if (!(await this.#sameType(items, to, address))) {
      return [unread(`two types are named ${bare(type).replace(/ \*+$/, "")}, which gdb cannot tell apart`)];
    }
    const out: Variable[] = [];
    for (let i = start; i < end; i++) {
      out.push({ ...(await this.#source.evaluate(`((${to} *) ${address})[${i}]`)), name: String(i) });
    }
    return out;
  }

  /** Two types of one name in two modules are one to a cast. Then nothing is better than something wrong. */
  async #sameType(items: Variable, to: string, address: string): Promise<boolean> {
    const [first] = await this.#source.children(items.variablesReference);
    if (!first || first.variablesReference === 0) return true;
    const other = await this.#source.evaluate(`((${to} *) ${address})[0]`);
    const shape = async ({ variablesReference }: Variable) =>
      (await this.#source.children(variablesReference)).map(({ name, type }) => `${name}: ${type}`).join();
    // The fields of a variant depend on which one it is, and that is the same for both.
    return (await shape(first)) === (await shape(other));
  }

  async #items(set: Variable): Promise<Variable | undefined> {
    const map = await this.#field(set, "map");
    return map && (await this.#field(map, "order"));
  }

  /** Keys of a map, each with its value. */
  async #entries(map: Variable, start: number, count: number): Promise<[Variable, Variable][] | undefined> {
    const order = await this.#field(map, "order");
    const stored = await this.#field(map, "stored");
    if (!order || !stored) return undefined;
    const keys = await this.#range(order, start, count);
    const values = await this.#range(stored, start, count);
    return keys.flatMap((key, i): [Variable, Variable][] => {
      const value = values[i];
      return value ? [[key, value]] : [];
    });
  }

  /** The variant that a value is, when its type is one of variants: its tag has the name of the type. */
  async #variant(variable: Variable): Promise<Variant | undefined> {
    const fields = await this.#source.children(variable.variablesReference);
    const [tag] = fields;
    if (tag?.name !== "tag" || tag.type !== `enum ${bare(variable.type ?? "")}`) return undefined;
    const held = fields.find(({ name }) => name === tag.value);
    return { name: tag.value, fields: held ? await this.#source.children(held.variablesReference) : [] };
  }
}
