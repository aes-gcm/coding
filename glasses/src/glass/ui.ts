// The glasses: which page shows, and what each gesture does there. One thing at a time, and always the same rules:
// hold and speak, let go and it is sent; a tap stops what runs, or shows what else one can do; a swipe moves over the chat; two
// taps go back to the list of chats, and from there ask to leave.
import { type EvenHubEvent, ImuReportPace, OsEventTypeList } from '@evenrealities/even_hub_sdk';
import type { App } from '../core/app.ts';
import { forTalk, modelName } from '../core/services.ts';
import type { Said } from '../core/chats.ts';
import type { Sheet } from '../core/sheets.ts';
import { toGlasses, writtenOut } from '../tools/images.ts';
import { Board, type Row } from '../silent/board.ts';
import { dictionary } from '../silent/lists.ts';
import { LANGUAGES, language, t } from '../words/index.ts';
import type { Eyes } from './eyes.ts';
import { type Gray, gray, paste } from './gray.ts';
import { type Hand, Hands } from './hands.ts';
import { type Feed, Feeds, SIDE_SIZE, type Spot, asked, follow, next, previous } from './feed.ts';
import { type Menu, type Page, LEFT, LINES, NARROW, UNDER, WIDE, beside, keySign, keys, list, numberSign, sign, talk, whole } from './page.ts';
import type { Face } from './pixels.ts';
import { needsDrawing } from './plain.ts';
import type { Prompter } from '../core/prompter.ts';
import { clean, fit, fitBytes, width, wrap } from './type.ts';

interface Item { name: string; run: () => void }
type View =
  | { kind: 'home' } // the chats, or the empty page when there are none
  | { kind: 'new' }
  | { kind: 'chat'; /** null: where it goes on by itself; `top` is how far that has come */ at: Spot | null; top?: number }
  | { kind: 'listen'; back: View; wants?: 'picture'; writing?: boolean }
  | { kind: 'list'; name: string; title: string; items: Item[]; back: View }
  | { kind: 'keys'; board: Board; back: View }
  | { kind: 'prompter'; /** An earlier hint; null: the newest */ at: number | null; held?: number }
  | { kind: 'say'; text: string; back: View; retry?: () => void };

const DOWN = '\n'.repeat(6);
/** Has the font of the glasses enough of it? Arabic, Hebrew, Hindi or Thai would be an empty row. */
const readable = (s: string): boolean => !needsDrawing(s) && !!clean(s).trim();
const lines = (s: string, w = WIDE, most = LINES - 1): string => wrap(clean(s), w).slice(0, most).join('\n');

export class Glasses {
  #app: App; #eyes: Eyes; #hands: Hands;
  #view: View = { kind: 'home' };
  #feeds = new Feeds(); #lights = new Map<string, Gray | null>(); #written = new Map<string, Gray[]>();
  #frame = 0; #timer = 0; #was = { busy: false, chat: '', entries: 0, typed: '' };
  #asked: unknown = null; #boards = 0;
  /** The program was left. */
  left = false;

  constructor(app: App, eyes: Eyes) {
    [this.#app, this.#eyes] = [app, eyes];
    this.#hands = new Hands((h) => this.#hand(h));
    app.listen(() => { this.#follow(); this.draw(); });
    // The mark moves only while something runs.
    this.#timer = setInterval(() => { if (app.live.phase === 'thinking' || app.live.phase === 'answering' || app.live.phase === 'writing') { this.#frame++; this.draw(); } }, 650) as unknown as number;
  }

  // ---- what comes in ------------------------------------------------------------------------------

  event(e: EvenHubEvent): void {
    if (e.audioEvent) { this.#app.mic.hear(e.audioEvent.audioPcm, e.audioEvent.speakerRole); return; }
    if (e.sysEvent?.eventType === OsEventTypeList.IMU_DATA_REPORT || e.sysEvent?.imuData) { this.#lean(e.sysEvent.imuData?.x ?? 0); return; }
    this.#hands.take(e);
  }

  /** Every change of the view goes through here. Whoever leaves "listening" in any way leaves the microphone off. */
  #set(v: View): void {
    const old = this.#view;
    if (v.kind !== 'listen' && ((old.kind === 'listen' && !old.writing) || this.#early)) { this.#early = false; this.#hands.letGo(); this.#app.quiet(); }
    this.#view = v;
    // Whatever leads away from the prompter ends it: nobody is listened to without seeing that.
    if (old.kind === 'prompter' && v.kind !== 'prompter') this.#app.stopPrompter();
  }
  /** The glasses are gone. What was being said is not finished; what is being written down is. */
  lost(): void { this.#hands.letGo(); const v = this.#view; if (v.kind === 'listen' && !v.writing) this.#go(v.back); else if (!(v.kind === 'listen')) { this.#early = false; this.#app.quiet(); } }

  #hand(h: Hand): void {
    const v = this.#view, app = this.#app;
    if (h.kind === 'gone') { this.left = true; void app.leave(); clearInterval(this.#timer); return; }
    if (h.kind === 'over') {
      if (h.on) return;
      // After their question whether to leave the glasses may have lost the page.
      if (this.#leaving) { this.#leaving = false; this.#eyes.forget(); }
      this.draw();
      return;
    }
    if (h.kind === 'menu') { this.#menu()[h.id - 1]?.run(); return; }
    if (h.kind === 'row' && (!this.#eyes.isRow(h.index, h.name) || (h.index === 0 && this.#eyes.young))) return;
    if (app.question) { if (h.kind === 'row') app.answer(h.index); else if (h.kind === 'double') app.answer(-1); return; }
    if (v.kind === 'prompter') return this.#prompted(v, h);
    if (!app.ready) { if (h.kind === 'double') this.#leave(); return; }
    switch (h.kind) {
      case 'hold': if (v.kind === 'listen') this.#send(); else this.#speak(false); return;
      case 'release': if (v.kind === 'listen' && !v.writing && app.listening && !app.listening.tap) this.#send(); return;
      case 'down': if (this.#tapSpeaks()) this.#begin(true, false); return;
      case 'undo': if (this.#early) { this.#early = false; app.quiet(); } else if (v.kind === 'listen' && !v.writing && app.listening?.tap && performance.now() - this.#tapped < 1700) this.#go(v.back); return;
      case 'tap': return this.#tap();
      case 'double': return this.#back();
      case 'next': case 'previous': return this.#turn(h.kind === 'next' ? 1 : -1);
      case 'row': if (v.kind === 'home') this.#front()[h.index]?.run(); else if (v.kind === 'list') v.items[h.index]?.run(); else if (v.kind === 'keys') this.#key(v, h.index); return;
    }
  }

  /** The first page is the list of chats, as soon as there is one. */
  #atList(): boolean { return this.#view.kind === 'home' && this.#app.lines.length > 0; }
  #lost2 = 0;
  /** Holding or a tap asks for a hint now; swipes go through the earlier ones; two taps end it. */
  #prompted(v: View & { kind: 'prompter' }, h: Hand): void {
    const p = this.#app.prompter;
    if (!p) return;
    switch (h.kind) {
      case 'hold':
        v.at = null;
        if (!p.lazy) { v.held = p.heard.length; p.force(); return; }
        // As everywhere: hold while it is said, let go, and it is sent. What was said before goes along.
        v.held = 0;
        clearTimeout(this.#lost2);
        this.#lost2 = setTimeout(() => { if (this.#view === v && v.held !== undefined) { this.#hands.letGo(); this.#prompted(v, { kind: 'release' }); } }, 30_000) as unknown as number;
        this.draw();
        return;
      // Held while the other one was still speaking: now it is known what about.
      case 'release': clearTimeout(this.#lost2); if (v.held !== undefined && (p.lazy || p.heard.length > v.held || p.words)) p.force(); v.held = undefined; this.draw(); return;
      case 'tap': v.at = null; p.force(); return;
      case 'double': return this.#go({ kind: 'home' });
      case 'previous': case 'next': { const n = p.hints.length, at = (v.at ?? n - 1) + (h.kind === 'next' ? 1 : -1); if (at >= 0) { v.at = at >= n - 1 ? null : at; this.draw(); } return; }
    }
  }
  #tapSpeaks(): boolean { const v = this.#view; return this.#app.settings.tapSpeaks && !this.#app.busy && !this.#app.typed && ((v.kind === 'home' && !this.#atList()) || v.kind === 'new' || (v.kind === 'chat' && !this.#failed()) || (v.kind === 'say' && !v.retry)); }
  /** The answer at the end broke off with an error: a tap asks again. */
  #failed(): boolean { const e = this.#app.chat.entries[this.#app.chat.entries.length - 1]; return e?.who === 'model' && !!e.error; }

  #tap(): void {
    const v = this.#view, app = this.#app;
    if (v.kind === 'listen') { if (!v.writing) this.#send(); return; }
    if (app.typed) { app.sendTyped(); return; }
    if (app.busy) { app.stop(); return; }
    if (v.kind === 'say' && v.retry) { v.retry(); return; }
    if (v.kind === 'chat' && this.#failed()) { app.again(app.chat.id); return; }
    if (v.kind === 'say') { this.#go(v.back); return; }
    if (!this.#app.settings.tapSpeaks) { if (v.kind === 'chat') this.#next(); else if (v.kind === 'new' || (v.kind === 'home' && !this.#atList())) this.#open(t('menu')); return; }
    this.#tapped = performance.now();
    this.#speak(true);
  }
  /** When a tap began the listening: only then can the same tap be taken back. */
  #tapped = -1e9;

  #back(): void {
    const v = this.#view, app = this.#app;
    switch (v.kind) {
      case 'home': return this.#leave();
      case 'new': if (!app.lines.length) return this.#leave(); return this.#go({ kind: 'home' });
      case 'prompter': return this.#go({ kind: 'home' });
      case 'listen': this.#hands.letGo(); app.quiet(); return this.#go(v.back);
      case 'chat': app.fresh(); return this.#go({ kind: 'home' });
      default:
        // The photo was for a question that nobody asks now.
        if (v.back.kind !== 'list') app.dropPhotos();
        return this.#go(v.back);
    }
  }
  /** The question of the system whether to leave. Everything goes on until it is answered with yes. */
  #leaving = false;
  #leave(): void { this.#leaving = true; void this.#app.bridge.shutDownPageContainer(1); }

  // ---- speaking -----------------------------------------------------------------------------------

  #early = false;
  /** The microphone is on before the page says so: the first word is not lost while a tap makes up its mind. */
  #begin(tap: boolean, sure = true): boolean {
    try {
      this.#app.hear(tap, { change: () => {}, end: (why) => { if (why === 'mic') { this.#app.quiet(); this.#go({ kind: 'say', text: t('noMic'), back: this.#behind() }); } else if (why === 'nothing') { this.#app.quiet(); this.#hands.letGo(); this.#go(this.#behind()); } else { this.#hands.letGo(); this.#send(); } } }, sure);
      this.#early = !sure;
      return true;
    } catch (e) { this.#go({ kind: 'say', text: (e as Error).message, back: this.#behind() }); return false; }
  }
  #behind(): View { const v = this.#view; return v.kind === 'listen' || v.kind === 'say' ? (v.back.kind === 'list' ? { kind: this.#app.chat.entries.length ? 'chat' : 'home', at: null } as View : v.back) : v; }
  #speak(tap: boolean, wants?: 'picture'): void {
    const back = this.#behind();
    if (this.#app.busy) this.#app.stop();
    if (!this.#early && !this.#begin(tap)) return;
    this.#early = false;
    this.#app.listening?.sure();
    this.#go({ kind: 'listen', back, wants });
  }
  #send(): void {
    const v = this.#view;
    if (v.kind !== 'listen' || v.writing) return;
    v.writing = true;
    const back = v.back;
    void this.#app.heard().then((words) => {
      if (this.#view !== v) return;
      if (words) { this.#go({ kind: 'chat', at: null }); this.#app.say(words, { wants: v.wants }); } else this.#nothing(back);
    }, (e: Error) => this.#lost(e, v, back));
    this.draw();
  }

  /** Said, and gone again by itself: nothing has to be turned away. */
  #nothing(back: View): void { const v: View = { kind: 'say', text: t('heardNothing'), back }; this.#go(v); setTimeout(() => { if (this.#view === v) this.#go(back); }, 2200); }

  /** Nobody could write it down. The recording is still there: a tap sends it again. */
  #lost(e: Error, v: View, back: View): void {
    if (this.#view !== v) return;
    const again = this.#app.retry;
    this.#go({ kind: 'say', text: e.message, back, retry: again ? () => { const w: View = { kind: 'listen', back, writing: true }; this.#go(w); void again().then((words) => { if (this.#view !== w) return; if (words) { this.#go({ kind: 'chat', at: null }); this.#app.say(words); } else this.#nothing(back); }, (x: Error) => this.#lost(x, w, back)); } : undefined });
  }

  // ---- turning ------------------------------------------------------------------------------------

  #feed(): Feed { const app = this.#app; return this.#feeds.of(app.chat, app.live.chat === app.chat.id ? app.live.answer : null, (s) => this.#write(s).length || 1); }
  #runs(): boolean { return this.#app.busy && this.#app.live.chat === this.#app.chat.id; }
  /** The last line is the status, when there is one. */
  #see(): number { return this.#runs() || this.#failed() ? LINES - 1 : LINES; }
  #spot(f: Feed, v: View & { kind: 'chat' }): Spot {
    if (v.at) return { block: Math.min(v.at.block, Math.max(0, f.blocks.length - 1)), top: v.at.top };
    const s = follow(f, this.#app.chat.entries.findLastIndex((e) => e.who === 'user'), this.#see(), this.#runs(), v.top);
    v.top = s.top;
    return s;
  }
  #turn(by: 1 | -1): void {
    const v = this.#view;
    if (v.kind === 'say') return this.#go(v.back);
    if (v.kind === 'new' || (v.kind === 'home' && !this.#atList())) return this.#open(t('menu'));
    if (v.kind !== 'chat') return;
    const f = this.#feed(), to = (by > 0 ? next : previous)(f, this.#spot(f, v), this.#see());
    if (to) this.#go({ kind: 'chat', at: to }); else if (by > 0 && !this.#app.busy) this.#next();
  }

  // ---- lists --------------------------------------------------------------------------------------

  #new(): void { this.#app.fresh(); this.#go({ kind: 'new' }); }
  #chatRow(c: { id: string; title: string; at: number }): Item { return { name: readable(c.title) ? c.title : c.title ? new Date(c.at).toLocaleString(language(), { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }) : t('newChat'), run: () => void this.#app.open(c.id).then((ok) => { if (ok) this.#go({ kind: 'chat', at: null }); }) }; }
  /** The first page: a new chat, the last ones, and the rest. */
  #front(): Item[] { const l = this.#app.lines, n = 16; return [{ name: t('newChat'), run: () => this.#new() }, { name: t('prompter'), run: () => this.#prompters() }, ...l.slice(0, n).map((c) => this.#chatRow(c)), ...(l.length > n ? [{ name: t('older'), run: () => this.#chats(n) }] : []), { name: t('menu'), run: () => this.#open(t('menu')) }]; }
  #prompters(): void {
    const go = (s: Sheet | null) => () => { try { this.#app.startPrompter(s); this.#go({ kind: 'prompter', at: null }); } catch (e) { this.#go({ kind: 'say', text: (e as Error).message, back: { kind: 'home' } }); } }, l = this.#app.sheets.list;
    this.#list('prompters', t('prompter'), [...l.slice(0, 18).map((s) => ({ name: readable(s.name) ? s.name : `${t('material')} ${l.indexOf(s) + 1}`, run: go(s) })), { name: t('withoutMaterial'), run: go(null) }]);
  }
  #menu(): Item[] {
    return [
      { name: t('newChat'), run: () => this.#new() }, { name: t('chats'), run: () => this.#chats(0) }, { name: t('writeSilently'), run: () => this.#silent() },
      { name: t('picture'), run: () => this.#pictures() }, { name: t('model'), run: () => this.#models() }, { name: t('language'), run: () => this.#languages() }, { name: t('prompter'), run: () => this.#prompters() },
    ];
  }
  #open(title: string): void { this.#list('menu', title, this.#menu()); }
  #list(name: string, title: string, items: Item[]): void { const v = this.#view; this.#go({ kind: 'list', name, title, items: items.slice(0, 20), back: v.kind === 'list' && v.name === name ? v.back : v.kind === 'listen' || v.kind === 'say' ? this.#behind() : v.kind === 'prompter' ? { kind: 'home' } : v }); }
  /** After the last page: what one could ask now, without a word. */
  #next(): void {
    const e = this.#app.chat.entries, last = e[e.length - 1], ideas = last?.who === 'model' ? (last.ideas ?? []) : [];
    this.#list('next', t('nextTitle'), [...ideas.filter((x) => readable(x)).map((x) => ({ name: x, run: () => this.#ask(x) })), { name: t('newChat'), run: () => this.#new() }, { name: t('chats'), run: () => this.#chats(0) }, { name: t('writeSilently'), run: () => this.#silent() }, { name: t('byVoice'), run: () => this.#speak(true) }, { name: t('menu'), run: () => this.#open(t('menu')) }]);
  }
  #ask(text: string, o: { hint?: string } = {}): void { this.#go({ kind: 'chat', at: null }); this.#app.say(text, o); }
  #chats(from: number): void {
    const l = this.#app.lines, n = 18;
    if (!l.length) { this.#go({ kind: 'say', text: t('noChats'), back: this.#behind() }); return; }
    this.#list(`chats-${from}`, t('chats'), [...l.slice(from, from + n).map((c) => this.#chatRow(c)), ...(l.length > from + n ? [{ name: t('older'), run: () => this.#chats(from + n) }] : [])]);
  }
  #silent(): void {
    this.#list('silent', t('writeSilently'), [{ name: t('onGlasses'), run: () => void this.#keyboard(language()) }, { name: t('onPhone'), run: () => this.#go({ kind: 'say', text: t('typeOnPhone'), back: this.#behind() }) }, ...this.#app.settings.phrases.slice(0, 17).map((p) => ({ name: p, run: () => this.#ask(p) }))]);
  }
  #pictures(): void {
    const shown = this.#app.chat.entries.flatMap((e) => (e.pictures ?? []).map((p) => p.id)), photo = (from: 'camera' | 'album') => () => { this.#go({ kind: 'say', text: t('lookAtPhone'), back: this.#behind() }); void this.#app.addPhoto(from).then((ok) => { if (ok) this.#photo(); else this.#go({ kind: 'home' }); }); };
    this.#list('pictures', t('picture'), [{ name: t('drawSomething'), run: () => this.#speak(true, 'picture') }, { name: t('takePhoto'), run: photo('camera') }, { name: t('fromAlbum'), run: photo('album') },
      ...(shown.length ? [{ name: t('lastPicture'), run: () => { const block = this.#feed().blocks.findLastIndex((b) => b.kind === 'picture'); if (block >= 0) this.#go({ kind: 'chat', at: { block, top: 0 } }); } }] : [])]);
  }
  /** A photo is there: what about it? */
  #photo(): void { this.#set({ kind: this.#app.chat.entries.length ? 'chat' : 'home', at: null } as View); this.#list('photo', t('picture'), [{ name: t('whatIsThis'), run: () => this.#ask(t('whatIsThis')) }, { name: t('byVoice'), run: () => this.#speak(true) }, { name: t('writeSilently'), run: () => this.#silent() }]); }
  #models(): void {
    const s = this.#app.settings, c = s.chosen, all: { service: string; model: string }[] = [];
    if (c) all.push(c);
    for (const x of [...s.services].sort((a, b) => Number(b.id === c?.service) - Number(a.id === c?.service))) if (x.key) for (const m of [...x.own, ...forTalk(x.models)].slice(0, 12)) if (!all.some((y) => y.service === x.id && y.model === m)) all.push({ service: x.id, model: m });
    const back = this.#behind();
    this.#list('models', t('model'), all.slice(0, 20).map((m) => ({ name: modelName(m.model), run: () => { this.#app.change((y) => { y.chosen = m; }); this.#go(back.kind === 'list' ? back.back : back); } })));
  }
  #languages(): void { const back = this.#behind(), set = (id: string) => () => { this.#app.change((s) => { s.language = id; }); this.#go(back.kind === 'list' ? back.back : back); }; this.#list('languages', t('language'), [{ name: t('automatic'), run: set('') }, ...LANGUAGES.map((l) => ({ name: l.name, run: set(l.id) }))]); }

  // ---- the keyboard -------------------------------------------------------------------------------

  async #keyboard(l: string, back = this.#behind()): Promise<void> { const board = new Board(await dictionary(l)); this.#boards++; this.#go({ kind: 'keys', board, back: back.kind === 'list' ? back.back : back }); }
  #key(v: View & { kind: 'keys' }, index: number): void {
    const r = v.board.rows()[index];
    if (!r) return;
    if (r.kind === 'english') { void dictionary(v.board.language === 'en' ? language() : 'en').then((d) => { v.board.use(d); this.#boards++; this.draw(); }); return; }
    if (r.kind === 'send') { const d = v.board.done(); if (d.text) this.#ask(d.text, { hint: d.hint }); return; }
    if (v.board.tap(r)) this.#boards++;
    this.draw();
  }
  #rowName(r: Row, b: Board): string {
    switch (r.kind) {
      case 'letters': return [...r.letters].join(' '); case 'sign': return r.sign; case 'other': return t('otherWord'); case 'finish': return t('finishWord'); case 'space': return t('space'); case 'erase': return t('erase'); case 'send': return t('send');
      case 'digits': return t('digits'); case 'spell': return t('spell'); case 'words': return t('letters'); case 'english': return b.language === 'en' && language() !== 'en' ? (LANGUAGES.find((l) => l.id === language())?.name ?? '') : 'English';
    }
  }

  // ---- drawing ------------------------------------------------------------------------------------

  #go(v: View): void { this.#set(v); this.draw(); }

  /** What the phone or an answer has changed. */
  #follow(): void {
    const app = this.#app, w = this.#was, v = this.#view;
    // It can also be begun and ended on the phone.
    if (app.prompter && v.kind !== 'prompter') this.#set({ kind: 'prompter', at: null }); else if (!app.prompter && v.kind === 'prompter') this.#view = { kind: 'home' };
    if (app.prompter) { this.#was = { busy: app.busy, chat: app.chat.id, entries: app.chat.entries.length, typed: app.typed }; return; }
    if (app.chat.id !== w.chat || (app.busy && !w.busy)) { if (v.kind !== 'keys' && v.kind !== 'listen' || app.busy) this.#set(app.chat.entries.length ? { kind: 'chat', at: null } : v.kind === 'chat' ? { kind: 'home' } : v); }
    // The answer has begun: from the question to its first page. Whoever turns meanwhile is left where they are.
    this.#was = { busy: app.busy, chat: app.chat.id, entries: app.chat.entries.length, typed: app.typed };
  }

  draw(): void { const p = this.#page(), again = this.#boards !== this.#drawn; this.#drawn = this.#boards; this.#eyes.show(p, again); this.#tilt(); }
  #drawn = 0;
  #system(): Menu { return this.#app.ready ? this.#menu().map((m, i) => ({ id: i + 1, name: fitBytes(m.name, 32) })) : []; }

  #page(): Page {
    const app = this.#app, v = this.#view, menu = this.#system(), live = app.live;
    if (app.question) { const q = app.question; if (this.#asked !== q) { this.#asked = q; this.#boards++; } const head = wrap(clean(q.title), WIDE).slice(0, 3), about = q.about ? wrap(clean(q.about), WIDE).slice(0, Math.max(0, 5 - Math.min(5, q.options.length)) + 1).map((l) => fit(l, WIDE)) : []; return list([...(readable(q.title) ? head : [t('lookAtPhone')]), ...about].join('\n'), q.options.map((o, i) => (readable(o) ? clean(o) : String(i + 1))), { bright: 4, lines: 5, menu }); }
    if (v.kind === 'prompter' && app.prompter) return this.#prompt(v, app.prompter, menu);
    if (!app.ready) return talk({ text: DOWN + lines(t('setUpOnPhone')), art: keySign, menu });
    if (app.typed && v.kind !== 'listen') return talk({ text: this.#under(asked(`${app.typed}▁`)), bar: { kind: 'face', face: 'ready' }, right: t('tapToSend'), menu });
    switch (v.kind) {
      case 'home': case 'new': return this.#atList() ? list(clean(t('holdAndSpeak')), this.#front().map((i) => clean(i.name)), { menu }) : talk({ text: DOWN + lines(t('holdAndSpeak'), WIDE, 2), art: sign('cursor'), menu });
      case 'listen': {
        const l = app.listening, words = clean(app.live.phase === 'listening' || app.live.phase === 'writing' ? app.live.words : (l?.words ?? '')), chat = app.chat.entries.length > 0;
        if (v.writing || !l) return talk({ text: this.#under(asked(words || '…')), bar: { kind: 'face', face: this.#think() }, status: t('writingDown'), menu });
        const right = t(l.tap ? 'tapToSend' : 'letGo'), levels = l.ear.levels;
        return words || chat ? talk({ text: this.#under(asked(`${words}▁`)), bar: { kind: 'voice', levels, seconds: l.seconds }, right, menu }) : talk({ text: DOWN + t('speak'), bar: { kind: 'time', seconds: l.seconds }, right, art: sign(levels), menu });
      }
      case 'say': return talk({ text: lines(v.text), bar: { kind: 'face', face: v.retry ? 'wrong' : 'ready' }, right: v.retry ? t('tapAgain') : '', menu });
      case 'list': return list(clean(v.title), v.items.map((i) => clean(i.name)), { menu });
      case 'keys': {
        const n = v.board.now(), sep = n.text && n.open ? ' ' : '', text = wrap(clean(`${n.text}${sep}${n.open}▁`), NARROW).slice(-5), more = [n.other ? t('or', { what: n.other }) : '', n.longer && n.longer !== n.other ? `→ ${n.longer}` : ''].filter(Boolean).map((s) => fit(clean(s), NARROW));
        return keys([...text, ...(more.length ? ['', ...more] : [])].join('\n'), v.board.rows().map((r) => this.#rowName(r, v.board)), menu);
      }
      case 'prompter': return talk({ text: '', menu });
      case 'chat': break;
    }
    const f = this.#feed(), at = this.#spot(f, v), see = this.#see(), b = f.blocks[at.block], runs = this.#runs(), up = !!previous(f, at, see), down = !!next(f, at, see), failed = this.#failed();
    const face: Face = runs ? (live.phase === 'answering' ? this.#writes() : this.#think()) : failed ? 'wrong' : 'ready';
    const base = { menu, up, down, ...(runs || failed ? { bar: { kind: 'face' as const, face }, status: runs ? live.status : t('tapAgain') } : {}) };
    switch (b?.kind) {
      case undefined: return talk({ ...base, text: '' });
      case 'lines': return talk({ ...base, text: b.lines.slice(at.top, at.top + see).join('\n') });
      case 'beside': { const p = this.#light(b.photo, SIDE_SIZE.w, SIDE_SIZE.h); return talk({ ...base, text: b.text, ...(p ? { art: beside(p) } : {}) }); }
      case 'number': return talk({ ...base, text: '\n'.repeat(UNDER) + b.text, art: numberSign(b.value) ?? undefined });
      case 'picture': { const p = this.#eyes.blind ? null : this.#light(b.id, 576, 288, b.drawn); return p ? whole(middle(p), menu, down ? '↓' : '') : talk({ ...base, text: lines([b.about, this.#eyes.blind ? t('pictureOnPhone') : ''].filter(Boolean).join('\n')) }); }
      case 'written': { const g = this.#write(b.text)[b.page]; return g ? whole(padded(g), menu, down ? '↓' : '') : talk({ ...base, text: '' }); }
    }
  }
  /** What is being said or typed, under the end of the chat. */
  #under(l: string[]): string { const f = this.#feed(), b = f.blocks[f.blocks.length - 1]; return [...(b?.kind === 'lines' ? b.lines : []), ...l].slice(-(LINES - 1)).join('\n'); }
  /** The hint, and in the last line what it hears: so one sees that it does. */
  #prompt(v: View & { kind: 'prompter' }, p: Prompter, menu: Menu): Page {
    const n = p.hints.length, at = v.at ?? n - 1, text = v.at === null && p.writing ? p.writing : (p.hints[at]?.text ?? ''), wait = p.sheet.auto ? 'prompterListens' : 'prompterHold';
    return talk({ text: text ? lines(needsDrawing(text) ? t('lookAtPhone') : text) : lines(t(wait)), bright: text ? 4 : 2, up: at > 0, down: v.at !== null, status: p.trouble || (p.tail ? ending(clean(p.tail), WIDE - (v.held !== undefined && p.lazy ? width(t('letGo')) + 30 : 60)) : ''), right: v.held !== undefined && p.lazy ? t('letGo') : p.thinking && !p.writing ? '…' : p.lazy && p.waits >= 3 ? t('seconds', { s: Math.round(p.waits / 5) * 5 }) : '', menu });
  }
  #think(): Face { return (['think0', 'think1', 'think2', 'think1'] as const)[this.#frame % 4]; }
  #writes(): Face { return (['write0', 'write1', 'write2'] as const)[this.#frame % 3]; }

  /** A picture as light, made once for each size. Null: it is on its way. */
  #light(id: string, w: number, h: number, drawn = false): Gray | null {
    const k = `${id} ${w}`, had = this.#lights.get(k);
    if (had !== undefined) return had;
    this.#lights.set(k, null);
    if (this.#lights.size > 24) this.#lights.delete(this.#lights.keys().next().value!);
    void this.#app.picture(id).then((d) => (d ? toGlasses(d, w, h, drawn ? 'drawing' : undefined) : null)).then((g) => { if (g) { this.#lights.set(k, g); this.draw(); } }, () => {});
    return null;
  }
  #write(s: string): Gray[] { let g = this.#written.get(s); if (!g) { if (this.#written.size > 8) this.#written.clear(); this.#written.set(s, (g = writtenOut(s, 9, WIDE))); } return g; }

  // ---- the head instead of a swipe: an experiment, off ----------------------------------------------

  #tilting = false; #level: number | null = null; #leaning = 0;
  #tilt(): void {
    const want = this.#app.settings.tilt && this.#view.kind === 'chat';
    if (want === this.#tilting) return;
    this.#tilting = want;
    [this.#level, this.#leaning] = [null, 0];
    void this.#app.bridge.imuControl(want, ImuReportPace.P200).catch(() => {});
  }
  /** x is how far one looks up, in g. Where the head usually is, moves along slowly; a nod of about 10 degrees for half a second turns. */
  #lean(x: number): void {
    if (!this.#tilting) return;
    this.#level ??= x;
    const by = x - this.#level;
    this.#level += by * 0.02;
    if (Math.abs(by) < 0.17) { this.#leaning = 0; return; }
    this.#leaning += Math.sign(by);
    if (Math.abs(this.#leaning) === 3) this.#turn(by < 0 ? 1 : -1);
  }
}

/** The end of a line, as much of it as fits. */
const ending = (s: string, w: number): string => { if (width(s) <= w) return s; const l = s.split(' '); while (l.length > 1 && width(`…${l.join(' ')}`) > w) l.shift(); return `…${l.join(' ')}`; };
/** On a page of 576 by 288, in the middle. */
const middle = (p: Gray): Gray => { if (p.w === 576 && p.h === 288) return p; const g = gray(576, 288); paste(g, p, (576 - p.w) >> 1, (288 - p.h) >> 1); return g; };
const padded = (p: Gray): Gray => { const g = gray(576, 288); paste(g, p, LEFT, 16); return g; };
export type { Said };
