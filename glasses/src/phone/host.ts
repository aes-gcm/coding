// What the page of the phone may ask of the program, and what it is told. The program is src/core/app.ts.
import type { Page } from '../glass/page.ts';
import type { Chat, Line, Said } from '../core/chats.ts';
import type { Format } from '../core/services.ts';
import type { Settings } from '../core/settings.ts';
import type { Prompter } from '../core/prompter.ts';
import type { Sheet, Sheets } from '../core/sheets.ts';

export interface Live {
  phase: 'idle' | 'listening' | 'writing' | 'thinking' | 'answering';
  /** The chat it happens in. */
  chat: string;
  /** What is heard so far. */
  words: string;
  /** "Thinking 3 s", "Searching: trains to Rome". */
  status: string;
  answer: Said | null;
}
/** Something is asked, on the glasses and here. */
export interface Question { title: string; about?: string; options: string[] }

export interface Host {
  readonly settings: Settings;
  change(f: (s: Settings) => void): void;
  readonly lines: readonly Line[];
  /** The one on the glasses. */
  readonly chat: Chat;
  readonly live: Live;
  readonly question: Question | null;
  answer(option: number): void;
  look(id: string): Promise<Chat | null>;
  remove(id: string): Promise<void>;
  removeAll(): Promise<void>;
  /** In this chat, or in a new one. */
  ask(text: string, photos: string[], chat: string | null): void;
  again(chat: string): void;
  stop(): void;
  typing(text: string): void;
  /** Set by the page: sends what is typed, as its button does. */
  sendTyped: () => void;
  picture(id: string): Promise<string | null>;
  takePhoto(from: 'camera' | 'album'): Promise<string | null>;
  /** Asks a service for its models with this key; throws with words. */
  check(service: string, key: string): Promise<string[]>;
  /** The same for an address that was typed in; says also where exactly it answers. No models: it does not list them. */
  checkAddress(address: string, format: Format, key: string): Promise<{ address: string; models: string[] }>;
  checkVoice(service: string, key: string): Promise<void>;
  readonly sheets: Sheets;
  readonly prompter: Prompter | null;
  startPrompter(sheet: Sheet | null): void;
  stopPrompter(): void;
  tryVoice(on: boolean): void;
  readonly trial: { on: boolean; words: string; level: number; error: string } | null;
  readonly screen: { page: Page | null; connected: boolean; /** Why the glasses take no pictures; empty when they do. */ trouble: string };
  listen(f: () => void): () => void;
}
