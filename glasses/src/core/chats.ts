// The conversations. Each is a text of its own, and so is each picture; the list of them is a third. Losing one loses no other.
import type { Store } from './store.ts';

/** A picture, as it came: in colour and in its full size. `id` is the name it is kept under. */
export interface Picture { id: string; w: number; h: number; /** What it shows, for the model and for reading aloud. */ about: string; kind: 'drawn' | 'found' | 'made' | 'taken'; from?: string; /** How much of the answer stood there when it came: it does not push away what is being read. */ after?: number }

/** Something a model wanted done. `input` is JSON as it wrote it. */
export interface Call { id: string; name: string; input: string; output: string; failed?: boolean }
/** One go of an answer that ended with calls instead of an end. */
export interface Round { text: string; calls: Call[] }

export interface Asked { who: 'user'; at: number; text: string; pictures?: Picture[]; /** Asked for from the menu. */ wants?: 'picture'; /** What the model should know about how it was written. */ hint?: string }
export interface Said {
  who: 'model'; at: number; text: string; model: string; thoughts?: string; thought?: number;
  rounds?: Round[]; pictures?: Picture[];
  /** A number to be read at a glance, with a line under it. */
  number?: { value: string; about: string };
  ideas?: string[]; error?: string; stopped?: boolean; cut?: boolean; sources?: { title: string; url: string }[];
}
export type Entry = Asked | Said;
export interface Chat { id: string; title: string; at: number; entries: Entry[] }
export interface Line { id: string; title: string; at: number }

let last = 0;
/** Sorts by time. */
export const newId = (): string => { last = Math.max(last + 1, Date.now()); return last.toString(36) + Math.random().toString(36).slice(2, 6); };
export const newChat = (): Chat => ({ id: newId(), title: '', at: Date.now(), entries: [] });

/** The first words of the first question. */
export function titleOf(c: Chat): string {
  const first = c.entries.find((e): e is Asked => e.who === 'user'), t = (first?.text || first?.pictures?.[0]?.about || '').replace(/\s+/g, ' ').trim();
  if (t.length <= 48) return t.charAt(0).toUpperCase() + t.slice(1);
  const cut = t.slice(0, 48), at = cut.lastIndexOf(' ');
  return `${(at > 20 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, '')}…`.replace(/^./, (x) => x.toUpperCase());
}

/** Pictures are large: the oldest go first, and the conversation stays. */
const MOST_PICTURES = 80, MOST_LETTERS = 24_000_000;
interface Kept { id: string; chat: string; size: number }

export class Chats {
  #store: Store;
  list: Line[] = [];
  #pictures: Kept[] = [];
  #seen = new Map<string, string>();
  constructor(store: Store) { this.#store = store; }

  async load(): Promise<void> {
    const l = (await this.#store.read<Line[]>('chats')) ?? (await this.#store.read<Line[]>('chats.copy'));
    this.list = (Array.isArray(l) ? l : []).filter((x) => x && typeof x.id === 'string').map((x) => ({ id: x.id, title: String(x.title ?? ''), at: Number(x.at) || 0 })).sort((a, b) => b.at - a.at);
    const p = await this.#store.read<Kept[]>('pictures');
    this.#pictures = Array.isArray(p) ? p.filter((x) => x && typeof x.id === 'string') : [];
  }
  async open(id: string): Promise<Chat | null> {
    const c = await this.#store.read<Chat>(`chat.${id}`);
    if (!c || !Array.isArray(c.entries)) return null;
    return { id, title: String(c.title ?? ''), at: Number(c.at) || 0, entries: c.entries.filter((e) => e && (e.who === 'user' || e.who === 'model')).map((e) => ({ ...e, text: String(e.text ?? '') })) };
  }
  async save(c: Chat): Promise<void> {
    c.title ||= titleOf(c);
    this.list = [{ id: c.id, title: c.title, at: c.at }, ...this.list.filter((x) => x.id !== c.id)].sort((a, b) => b.at - a.at);
    await this.#store.write(`chat.${c.id}`, c);
    await this.#saveList();
  }
  async remove(id: string): Promise<void> {
    this.list = this.list.filter((x) => x.id !== id);
    await this.#saveList();
    await this.#store.remove(`chat.${id}`);
    for (const p of this.#pictures.filter((x) => x.chat === id)) await this.#store.remove(`picture.${p.id}`);
    this.#pictures = this.#pictures.filter((x) => x.chat !== id);
    await this.#store.write('pictures', this.#pictures);
  }
  async removeAll(): Promise<void> { for (const c of [...this.list]) await this.remove(c.id); for (const p of [...this.#pictures]) await this.dropPicture(p.id); }
  /** Two copies: without the list nobody finds the chats again. */
  async #saveList(): Promise<void> { await this.#store.write('chats', this.list); await this.#store.write('chats.copy', this.list); }
  async dropPicture(id: string): Promise<void> { this.#seen.delete(id); this.#pictures = this.#pictures.filter((x) => x.id !== id); await this.#store.remove(`picture.${id}`); await this.#store.write('pictures', this.#pictures); }

  /** `data` as "data:image/…;base64,…". */
  async keepPicture(chat: string, id: string, data: string): Promise<void> {
    this.#seen.set(id, data);
    this.#pictures.push({ id, chat, size: data.length });
    let size = this.#pictures.reduce((n, p) => n + p.size, 0);
    while (this.#pictures.length > 1 && (this.#pictures.length > MOST_PICTURES || size > MOST_LETTERS)) { const old = this.#pictures.shift()!; size -= old.size; this.#seen.delete(old.id); await this.#store.remove(`picture.${old.id}`); }
    await this.#store.write(`picture.${id}`, data);
    await this.#store.write('pictures', this.#pictures);
  }
  async picture(id: string): Promise<string | null> {
    const had = this.#seen.get(id);
    if (had) return had;
    const d = await this.#store.read<string>(`picture.${id}`);
    if (typeof d !== 'string' || !d.startsWith('data:image/')) return null;
    if (this.#seen.size > 12) this.#seen.delete(this.#seen.keys().next().value!);
    this.#seen.set(id, d);
    return d;
  }
}
