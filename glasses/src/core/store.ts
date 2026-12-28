// What is kept. The Even app keeps texts by name for every program, and that is the only place that outlives it: the page's own
// localStorage is emptied. It is no safe: whoever can open this phone's files could read the keys, and the settings say so.
//
// Everything is JSON, written whole. What cannot be read is left out, and never stops the start.

export interface Shelf { get(name: string): Promise<string>; set(name: string, value: string): Promise<boolean> }

/** For a browser without glasses: only to try things. */
export const pageShelf: Shelf = {
  async get(n) { return globalThis.localStorage?.getItem(n) ?? ''; },
  async set(n, v) { try { if (v) globalThis.localStorage.setItem(n, v); else globalThis.localStorage.removeItem(n); return true; } catch { return false; } },
};

const PREFIX = 'coding.';

export class Store {
  #shelf: Shelf;
  /** Writes go one after another, and only the last of several to the same name. */
  #waiting = new Map<string, string>();
  #busy: Promise<void> | null = null;
  /** Called when the phone did not keep something. */
  onLost: (name: string) => void = () => {};
  constructor(shelf: Shelf) { this.#shelf = shelf; }

  async read<T>(name: string): Promise<T | null> {
    const waiting = this.#waiting.get(name);
    let s = '';
    try { s = waiting ?? (await this.#shelf.get(PREFIX + name)); } catch { return null; }
    if (!s) return null;
    try { return JSON.parse(s) as T; } catch { return null; }
  }
  write(name: string, value: unknown): Promise<void> {
    this.#waiting.set(name, value === null ? '' : JSON.stringify(value));
    return (this.#busy ??= this.#flush());
  }
  remove(name: string): Promise<void> { return this.write(name, null); }
  /** Until everything is written. */
  async settled(): Promise<void> { while (this.#busy) await this.#busy; }

  async #flush(): Promise<void> {
    await Promise.resolve();
    try {
      for (let next = this.#waiting.entries().next(); !next.done; next = this.#waiting.entries().next()) {
        const [name, value] = next.value;
        let ok = false;
        for (let i = 0; i < 2 && !ok; i++) try { ok = await this.#shelf.set(PREFIX + name, value); } catch { ok = false; }
        if (this.#waiting.get(name) === value) this.#waiting.delete(name);
        if (!ok) this.onLost(name);
      }
    } finally { this.#busy = null; }
  }
}
