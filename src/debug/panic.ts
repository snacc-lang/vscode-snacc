/** What a program wrote since it ran on, for the text of a panic. The end is enough. */
export class Written {
  #text = "";

  add(text: string): void {
    this.#text = (this.#text + text).slice(-65_536);
  }

  clear(): void {
    this.#text = "";
  }

  /** The panic, once its first line is whole. */
  panic(): { message: string; trace: string } | undefined {
    const at = this.#text.lastIndexOf("panic: ");
    const end = this.#text.indexOf("\n", at);
    if (at < 0 || end < 0) return undefined;
    return { message: this.#text.slice(at, end), trace: this.#text.slice(at).trimEnd() };
  }
}
