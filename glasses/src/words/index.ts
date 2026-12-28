// The languages. English is always there; a language is added by a file and a line here.
import { en, type Words } from './en.ts';

export type { Words };
export const LANGUAGES: readonly { id: string; name: string }[] = [
  { id: 'en', name: 'English' }, { id: 'ru', name: 'Русский' }, { id: 'es', name: 'Español' }, { id: 'fr', name: 'Français' }, { id: 'zh', name: '中文' }, { id: 'ja', name: '日本語' }, { id: 'de', name: 'Deutsch' },
  { id: 'it', name: 'Italiano' }, { id: 'pt', name: 'Português' }, { id: 'ko', name: '한국어' }, { id: 'uk', name: 'Українська' }, { id: 'pl', name: 'Polski' }, { id: 'tr', name: 'Türkçe' },
];

const all = new Map<string, Words>([['en', en]]);
export const addLanguage = (id: string, w: Words): void => { all.set(id, w); };

let now: Words = en, id = 'en';
/** The chosen one, or that of the phone, or English. */
export function setLanguage(chosen: string, phone: readonly string[] = []): string {
  id = [chosen, ...phone].map((l) => l.toLowerCase().split(/[-_]/)[0]).find((l) => all.has(l)) ?? 'en';
  now = all.get(id)!;
  return id;
}
export const language = (): string => id;
export const languageName = (l: string): string => LANGUAGES.find((x) => x.id === l)?.name ?? l;

export type Word = keyof Words;
export function t(w: Word, fill?: Record<string, string | number>): string {
  const s = now[w] ?? en[w];
  return fill ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(fill[k] ?? '')) : s;
}
