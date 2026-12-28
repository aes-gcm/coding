// The program: one chat that the glasses and the phone share, what is said into it, and what comes back.
import { AppLocationAccuracy, type EvenAppBridge } from '@evenrealities/even_hub_sdk';
import type { Page } from '../glass/page.ts';
import type { Host, Live, Question } from '../phone/host.ts';
import { models, tryAddress } from '../providers/ask.ts';
import { smaller } from '../tools/images.ts';
import { server } from '../tools/tools.ts';
import { Listening, Microphone, noMic } from '../voice/listening.ts';
import { meant } from '../voice/meant.ts';
import { checkVoice } from '../voice/scribes.ts';
import { chosenVoice } from '../voice/voices.ts';
import { language, setLanguage, t } from '../words/index.ts';
import { Failure } from './http.ts';
import { type Asked, type Chat, Chats, type Line, type Picture, type Said, newChat, newId } from './chats.ts';
import { known, type Format, isTyped, learn } from './services.ts';
import { type Settings, type VoiceId, fresh, keyOf, load, save } from './settings.ts';
import { Prompter } from './prompter.ts';
import { type Sheet, Sheets } from './sheets.ts';
import { Store } from './store.ts';
import { answer } from './talk.ts';

const IDLE: Live = { phase: 'idle', chat: '', words: '', status: '', answer: null };

export class App implements Host {
  settings: Settings = fresh();
  chat: Chat = newChat();
  live: Live = { ...IDLE };
  question: Question | null = null;
  trial: Host['trial'] = null;
  readonly chats: Chats;
  readonly sheets: Sheets;
  /** While it runs. */
  prompter: Prompter | null = null;
  readonly mic: Microphone;
  readonly bridge: EvenAppBridge;
  screen: { page: Page | null; connected: boolean; trouble: string } = { page: null, connected: false, trouble: '' };
  /** What is typed on the phone right now, and how the phone sends it: into the chat it was typed in, with the photos beside it. */
  typed = '';
  sendTyped: () => void = () => {};
  /** Photos that go with the next question. */
  photos: Picture[] = [];
  #store: Store; #hears = new Set<() => void>(); #run: AbortController | null = null; #listening: Listening | null = null; #reply: ((n: number) => void) | null = null; #since = 0; #tick = 0;

  constructor(bridge: EvenAppBridge, store: Store) {
    [this.bridge, this.#store] = [bridge, store];
    this.chats = new Chats(store);
    this.sheets = new Sheets(store);
    this.mic = new Microphone(bridge);
    this.#tick = setInterval(() => { if (this.live.phase === 'thinking') { this.#say(); this.tell(); } }, 1000) as unknown as number;
  }
  async start(phoneLanguages: readonly string[]): Promise<void> {
    this.#phone = phoneLanguages;
    this.settings = await load(this.#store);
    learn(this.settings.services);
    setLanguage(this.settings.language, phoneLanguages);
    await Promise.all([this.chats.load(), this.sheets.load()]);
    this.tell();
    this.#prepare();
  }
  #phone: readonly string[] = [];
  /** Servers take a moment to say what they can: they are asked before they are needed. */
  #prepare(): void { if (this.settings.tools.on) for (const s of this.settings.servers) if (s.on && s.via === 'page') void server(s).list().catch(() => {}); }

  // ---- telling and keeping ------------------------------------------------------------------------

  listen(f: () => void): () => void { this.#hears.add(f); return () => void this.#hears.delete(f); }
  tell(): void { for (const f of [...this.#hears]) f(); }
  change(f: (s: Settings) => void): void {
    f(this.settings);
    learn(this.settings.services);
    setLanguage(this.settings.language, this.#phone);
    void save(this.#store, this.settings);
    this.#prepare();
    this.tell();
  }
  get lines(): readonly Line[] { return this.chats.list; }
  get ready(): boolean { const c = this.settings.chosen; return !!c && !!keyOf(this.settings, c.service) && !!known(c.service); }
  get busy(): boolean { return this.#run !== null; }
  get listening(): Listening | null { return this.#listening; }

  // ---- chats --------------------------------------------------------------------------------------

  look(id: string): Promise<Chat | null> { return id === this.chat.id ? Promise.resolve(this.chat) : this.chats.open(id); }
  /** This one is on the glasses from now on. */
  async open(id: string): Promise<boolean> {
    if (id === this.chat.id) return true;
    const c = await this.chats.open(id);
    if (!c) return false;
    this.stop();
    this.chat = c;
    this.dropPhotos();
    this.tell();
    return true;
  }
  fresh(): void { this.stop(); this.dropPhotos(); if (this.chat.entries.length) this.chat = newChat(); this.tell(); }
  /** Photos that were taken for a question which nobody asked. */
  dropPhotos(): void { for (const p of this.photos) void this.chats.dropPicture(p.id); this.photos = []; }
  async remove(id: string): Promise<void> { if (id === this.chat.id) { this.stop(); this.chat = newChat(); } await this.chats.remove(id); this.tell(); }
  async removeAll(): Promise<void> { this.stop(); this.photos = []; this.chat = newChat(); await this.chats.removeAll(); this.tell(); }
  picture(id: string): Promise<string | null> { return this.chats.picture(id); }

  // ---- asking -------------------------------------------------------------------------------------

  ask(text: string, photos: string[], chat: string | null): void { void this.#ask(text, photos, chat); }
  async #ask(text: string, photos: string[], chat: string | null): Promise<void> {
    if (chat === null) this.fresh(); else if (!(await this.open(chat))) return;
    for (const p of photos) { const s = await smaller(p).catch(() => null); if (s) this.photos.push(await this.keep(s.data, s.w, s.h, t('picture'), 'taken')); }
    this.say(text);
  }
  /** Into the chat on the glasses. */
  say(text: string, o: { wants?: 'picture'; hint?: string } = {}): void {
    const words = text.trim();
    if (!words && !this.photos.length) return;
    this.stop();
    const e: Asked = { who: 'user', at: Date.now(), text: words, ...(this.photos.length ? { pictures: this.photos } : {}), ...(o.wants ? { wants: o.wants } : {}), ...(o.hint ? { hint: o.hint } : {}) };
    this.photos = [];
    this.typed = '';
    this.chat.entries.push(e);
    void this.#answer();
  }
  /** The last question once more. */
  again(chat: string): void { void this.open(chat).then((ok) => { if (!ok || this.busy) return; const e = this.chat.entries, before: Said[] = []; while (e.length && e[e.length - 1].who === 'model') before.unshift(e.pop() as Said); if (e.length) void this.#answer(before.filter((s) => s.text || s.pictures?.length || s.number)); }); }

  /** `before`: the answer that a new one is to replace. It goes only when there is one. */
  async #answer(before: Said[] = []): Promise<void> {
    const chat = this.chat, run = (this.#run = new AbortController()), asked = chat.entries[chat.entries.length - 1];
    chat.at = Date.now();
    this.#since = Date.now();
    this.live = { ...IDLE, phase: 'thinking', chat: chat.id };
    this.#say();
    void this.chats.save(chat);
    this.tell();
    const said = await answer(chat, {
      settings: this.settings, signal: run.signal, change: (f) => this.change(f), picture: (id) => this.picture(id),
      tell: (s: Said, doing: string) => { if (this.#run !== run) return; this.live.answer = s; const writes = !doing && !!s.text; if (!writes && this.live.phase === 'answering') this.#since = Date.now(); this.live.phase = writes ? 'answering' : 'thinking'; this.#say(doing); this.tell(); },
      ask: (title, about, options) => this.#ask1(title, about, options, run.signal),
      keep: async (d, w, h, about, kind, from) => { const p = await this.keep(d, w, h, about, kind, from, chat.id); if (this.#run === run) { const s = this.live.answer; if (s) { p.after = s.text.length; (s.pictures ??= []).push(p); this.tell(); } } return p; },
      where: () => this.where(),
    });
    // It was stopped before it had said anything: then nothing of it stays.
    // Otherwise it stands behind its own question, even if the next one has been asked meanwhile.
    const at = chat.entries.indexOf(asked);
    if (at >= 0 && !(said.stopped && !said.text && !said.pictures?.length && !said.number)) chat.entries.splice(at + 1, 0, ...(said.error || said.stopped ? before : []), said); else if (at >= 0) chat.entries.splice(at + 1, 0, ...before);
    chat.at = Date.now();
    if (this.#run === run) { this.#run = null; this.live = { ...IDLE }; this.question = null; }
    if (this.chats.list.some((l) => l.id === chat.id)) await this.chats.save(chat);
    this.tell();
  }
  #doing = '';
  #say(doing = this.#doing): void { this.#doing = doing; this.live.status = doing || (this.live.phase === 'thinking' ? t('thinking', { s: Math.max(1, Math.round((Date.now() - this.#since) / 1000)) }) : ''); }

  stop(): void { this.#reply?.(-1); this.#run?.abort(); this.quiet(); }
  #ask1(title: string, about: string, options: string[], signal: AbortSignal): Promise<number> {
    return new Promise((ok) => {
      const end = (n: number) => { if (this.#reply !== end) return; this.#reply = null; this.question = null; signal.removeEventListener('abort', gone); this.tell(); ok(n); }, gone = () => end(-1);
      this.#reply?.(-1);
      this.#reply = end;
      this.question = { title, about: about || undefined, options };
      if (signal.aborted) end(-1); else signal.addEventListener('abort', gone, { once: true });
      this.tell();
    });
  }
  /** Which option; -1: none of them. */
  answer(option: number): void { this.#reply?.(option); }

  async keep(data: string, w: number, h: number, about: string, kind: Picture['kind'], from?: string, chat = this.chat.id): Promise<Picture> {
    const p: Picture = { id: newId(), w, h, about, kind, ...(from ? { from } : {}) };
    await this.chats.keepPicture(chat, p.id, data);
    return p;
  }
  async takePhoto(from: 'camera' | 'album'): Promise<string | null> {
    try {
      const a = from === 'camera' ? await this.bridge.captureImageFromCamera() : await this.bridge.pickImageFromAlbum();
      if (!a?.base64) return null;
      const url = a.base64.startsWith('data:') ? a.base64 : `data:${/^image\//.test(a.mimeType) ? a.mimeType : 'image/jpeg'};base64,${a.base64}`;
      return (await smaller(url)).data;
    } catch { return null; }
  }
  /** Taken for the next question, from the glasses' menu. */
  async addPhoto(from: 'camera' | 'album'): Promise<boolean> { const d = await this.takePhoto(from); if (!d) return false; const s = await smaller(d); this.dropPhotos(); this.photos = [await this.keep(s.data, s.w, s.h, t('picture'), 'taken')]; this.tell(); return true; }
  async where(): Promise<{ lat: number; lon: number } | null> { try { const l = await this.bridge.getAppLocation({ accuracy: AppLocationAccuracy.Medium, timeoutMs: 9000 }); return l ? { lat: l.latitude, lon: l.longitude } : null; } catch { return null; } }
  typing(text: string): void { if (this.typed !== text) { this.typed = text; this.tell(); } }

  // ---- speaking -----------------------------------------------------------------------------------

  /** Throws with words when nobody can write it down. */
  hear(tap: boolean, on: { change(): void; end(why: 'silence' | 'nothing' | 'mic'): void }, sure = true): Listening {
    this.quiet();
    const l = new Listening(this.mic, this.settings, tap, sure);
    [l.onChange, l.onEnd] = [() => { if (this.#listening === l) { this.live.words = l.words; on.change(); this.tell(); } }, on.end];
    this.#listening = l;
    if (!this.busy) this.live = { ...IDLE, phase: 'listening', chat: this.chat.id };
    this.tell();
    return l;
  }
  /** The microphone is off, and what it heard is thrown away. */
  quiet(): void { const l = this.#listening; this.#listening = null; l?.cancel(); if (this.live.phase === 'listening' || this.live.phase === 'writing') this.live = { ...IDLE }; }
  /** The recording that nobody could write down, once more. */
  retry: (() => Promise<string>) | null = null;
  /** `raw`: as it was written down, for trying the voice. */
  async heard(raw = false): Promise<string> {
    const l = this.#listening;
    if (!l) return '';
    if (this.live.phase === 'listening') { this.live.phase = 'writing'; this.live.status = t('writingDown'); this.tell(); }
    this.retry = null;
    const last = this.chat.entries[this.chat.entries.length - 1], expects = last?.who === 'model' && /[?？]/.test(last.text.slice(-120)), sift = (w: string) => (raw || meant(w, l.ear.voiced, expects) ? w : '');
    try { return sift(await l.finish()); } catch (e) { this.retry = () => l.again().then(sift); throw e; } finally { if (this.#listening === l) this.#listening = null; if (this.live.phase === 'writing') this.live = { ...IDLE }; this.tell(); }
  }
  tryVoice(on: boolean): void {
    if (!on && !this.trial?.on) { if (this.trial) { this.trial = null; this.tell(); } return; }
    if (on) {
      this.trial = { on: true, words: '', level: 0, error: '' };
      try { this.hear(true, { change: () => { const l = this.#listening; if (this.trial && l) Object.assign(this.trial, { words: l.words, level: l.ear.levels[l.ear.levels.length - 1] ?? 0 }); }, end: (w) => { if (w === 'mic') { this.quiet(); this.trial = { on: false, words: '', level: 0, error: noMic().message }; this.tell(); } else this.tryVoice(false); } }); }
      catch (e) { this.trial = { on: false, words: '', level: 0, error: (e as Error).message }; this.tell(); }
      return;
    }
    const tr = this.trial!;
    tr.on = false;
    void this.heard(true).then((w) => { tr.words = w || t('heardNothing'); }, (e: Error) => { tr.error = e.message; }).then(() => this.tell());
  }

  // ---- the prompter -------------------------------------------------------------------------------

  /** Null: without any material. Throws with words when nobody can write down speech. */
  startPrompter(sheet: Sheet | null): void {
    if (!chosenVoice(this.settings)) throw new Failure('key', t('noVoiceKey'));
    this.stopPrompter();
    this.fresh();
    this.prompter = new Prompter(this.mic, () => this.settings, sheet ? { ...sheet } : { id: '', name: '', how: '', text: '', auto: true }, () => this.tell());
    this.prompter.start();
    this.tell();
  }
  /** What was heard and shown becomes a chat, to read again and to ask about. */
  stopPrompter(): void {
    const p = this.prompter;
    if (!p) return;
    this.prompter = null;
    p.stop();
    const c = newChat(), who = { me: '– ', them: '— ', '': '' };
    let at = 0;
    const said = (to: number) => { const l = p.heard.slice(at, to); at = Math.max(at, to); return l.map((h) => who[h.who] + h.text).join('\n'); };
    for (const h of p.hints) { c.entries.push({ who: 'user', at: Date.now(), text: said(h.after) || '…' }, { who: 'model', at: Date.now(), model: this.settings.chosen?.model ?? '', text: h.text }); }
    const rest = said(p.heard.length);
    if (rest) c.entries.push({ who: 'user', at: Date.now(), text: rest });
    if (c.entries.length) { c.title = `${p.sheet.name || t('prompter')}, ${new Date().toLocaleString(language(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`; void this.chats.save(c); }
    this.tell();
  }

  // ---- checking -----------------------------------------------------------------------------------

  async check(service: string, key: string): Promise<string[]> { const k = known(service)!; return isTyped(service) ? (await tryAddress(k.address, k.format, key)).models : models(k, key); }
  checkAddress(address: string, format: Format, key: string): Promise<{ address: string; models: string[] }> { return tryAddress(address, format, key); }
  checkVoice(id: string, key: string): Promise<void> { return checkVoice(id as VoiceId, key); }

  /** The program is being left: nothing stays on. */
  async leave(): Promise<void> { clearInterval(this.#tick); this.stopPrompter(); this.stop(); await Promise.allSettled([this.mic.stop(), this.bridge.imuControl(false), this.#store.settled()]); }
}
