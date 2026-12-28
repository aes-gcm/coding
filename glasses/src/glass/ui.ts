// The glasses: which page shows, and what each gesture does there. One thing at a time, and always the same rules:
// hold and speak; a tap speaks too, or stops what runs; a swipe turns; two taps go back, and on the first page ask to leave.
import { type EvenHubEvent, ImuReportPace, OsEventTypeList } from '@evenrealities/even_hub_sdk';
import type { App } from '../core/app.ts';
import { forTalk, modelName } from '../core/services.ts';
import type { Said } from '../core/chats.ts';
import { toGlasses, writtenOut } from '../tools/images.ts';
import { Board, type Row } from '../silent/board.ts';
import { dictionary } from '../silent/lists.ts';
import { LANGUAGES, language, t } from '../words/index.ts';
import type { Eyes } from './eyes.ts';
import { type Gray, gray, paste } from './gray.ts';
import { type Hand, Hands } from './hands.ts';
import { type Leaf, Leaves, SIDE_SIZE } from './leaves.ts';
import { type Menu, type Page, type Talk, LEFT, LINES, NARROW, WIDE, beside, keySign, keys, list, numberSign, sign, talk, whole } from './page.ts';
import type { Face } from './pixels.ts';
import { needsDrawing } from './plain.ts';
import { clean, fit, fitBytes, wrap } from './type.ts';

interface Item { name: string; run: () => void }
type View =
  | { kind: 'home' }
  | { kind: 'chat'; at: number | null }
  | { kind: 'listen'; back: View; wants?: 'picture'; writing?: boolean }
  | { kind: 'list'; name: string; title: string; items: Item[]; back: View }
  | { kind: 'keys'; board: Board; back: View }
  | { kind: 'say'; text: string; back: View; retry?: () => void };

const DOWN = '\n'.repeat(6);
/** Has the font of the glasses enough of it? Arabic, Hebrew, Hindi or Thai would be an empty row. */
const readable = (s: string): boolean => !needsDrawing(s) && !!clean(s).trim();
const lines = (s: string, w = WIDE, most = LINES): string => wrap(clean(s), w).slice(0, most).join('\n');

export class Glasses {
  #app: App; #eyes: Eyes; #hands: Hands;
  #view: View = { kind: 'home' };
  #leaves = new Leaves(); #lights = new Map<string, Gray | null>(); #written = new Map<string, Gray[]>();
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
    if (e.audioEvent) { this.#app.mic.hear(e.audioEvent.audioPcm); return; }
    if (e.sysEvent?.eventType === OsEventTypeList.IMU_DATA_REPORT || e.sysEvent?.imuData) { this.#lean(e.sysEvent.imuData?.x ?? 0); return; }
    this.#hands.take(e);
  }

  /** Every change of the view goes through here. Whoever leaves "listening" in any way leaves the microphone off. */
  #set(v: View): void {
    const old = this.#view;
    if (v.kind !== 'listen' && ((old.kind === 'listen' && !old.writing) || this.#early)) { this.#early = false; this.#hands.letGo(); this.#app.quiet(); }
    this.#view = v;
  }
  /** The glasses are gone. What was being said is not finished; what is being written down is. */
  lost(): void { this.#hands.letGo(); const v = this.#view; if (v.kind === 'listen' && !v.writing) this.#go(v.back); else if (!(v.kind === 'listen')) { this.#early = false; this.#app.quiet(); } }

  #hand(h: Hand): void {
    const v = this.#view, app = this.#app;
    if (h.kind === 'gone') { this.left = true; void app.leave(); clearInterval(this.#timer); return; }
    if (h.kind === 'over') { if (!h.on) this.draw(); return; }
    if (h.kind === 'menu') { this.#menu()[h.id - 1]?.run(); return; }
    if (h.kind === 'row' && !this.#eyes.isRow(h.index, h.name)) return;
    if (app.question) { if (h.kind === 'row') app.answer(h.index); else if (h.kind === 'double') app.answer(-1); return; }
    if (!app.ready) { if (h.kind === 'double') this.#leave(); return; }
    switch (h.kind) {
      case 'hold': if (v.kind === 'listen') this.#send(); else this.#speak(false); return;
      case 'release': if (v.kind === 'listen' && !v.writing && app.listening && !app.listening.tap) this.#send(); return;
      case 'down': if (this.#tapSpeaks()) this.#begin(true, false); return;
      case 'undo': if (this.#early) { this.#early = false; app.quiet(); } else if (v.kind === 'listen' && !v.writing && app.listening?.tap && performance.now() - this.#tapped < 1700) this.#go(v.back); return;
      case 'tap': return this.#tap();
      case 'double': return this.#back();
      case 'next': case 'previous': return this.#turn(h.kind === 'next' ? 1 : -1);
      case 'row': if (v.kind === 'list') v.items[h.index]?.run(); else if (v.kind === 'keys') this.#key(v, h.index); return;
    }
  }

  #tapSpeaks(): boolean { const v = this.#view; return !this.#app.busy && !this.#app.typed && (v.kind === 'home' || (v.kind === 'chat' && !this.#failed()) || (v.kind === 'say' && !v.retry)); }
  /** The answer at the end broke off with an error: a tap asks again. */
  #failed(): boolean { const e = this.#app.chat.entries[this.#app.chat.entries.length - 1]; return e?.who === 'model' && !!e.error; }

  #tap(): void {
    const v = this.#view, app = this.#app;
    if (v.kind === 'listen') { if (!v.writing) this.#send(); return; }
    if (app.typed) { app.sendTyped(); return; }
    if (app.busy) { app.stop(); return; }
    if (v.kind === 'say' && v.retry) { v.retry(); return; }
    if (v.kind === 'chat' && this.#failed()) { app.again(app.chat.id); return; }
    this.#tapped = performance.now();
    this.#speak(true);
  }
  /** When a tap began the listening: only then can the same tap be taken back. */
  #tapped = -1e9;

  #back(): void {
    const v = this.#view, app = this.#app;
    switch (v.kind) {
      case 'home': return this.#leave();
      case 'listen': this.#hands.letGo(); app.quiet(); return this.#go(v.back);
      case 'chat': app.fresh(); return this.#go({ kind: 'home' });
      default:
        // The photo was for a question that nobody asks now.
        if (v.back.kind !== 'list') app.dropPhotos();
        return this.#go(v.back);
    }
  }
  /** The question of the system whether to leave. Everything goes on until it is answered with yes. */
  #leave(): void { void this.#app.bridge.shutDownPageContainer(1); }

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
      if (words) { this.#go({ kind: 'chat', at: null }); this.#app.say(words, { wants: v.wants }); } else this.#go({ kind: 'say', text: t('heardNothing'), back });
    }, (e: Error) => this.#lost(e, v, back));
    this.draw();
  }

  /** Nobody could write it down. The recording is still there: a tap sends it again. */
  #lost(e: Error, v: View, back: View): void {
    if (this.#view !== v) return;
    const again = this.#app.retry;
    this.#go({ kind: 'say', text: e.message, back, retry: again ? () => { const w: View = { kind: 'listen', back, writing: true }; this.#go(w); void again().then((words) => { if (this.#view !== w) return; if (words) { this.#go({ kind: 'chat', at: null }); this.#app.say(words); } else this.#go({ kind: 'say', text: t('heardNothing'), back }); }, (x: Error) => this.#lost(x, w, back)); } : undefined });
  }

  // ---- turning ------------------------------------------------------------------------------------

  #all(): Leaf[] { return this.#leaves.all(this.#app.chat, this.#app.live.chat === this.#app.chat.id ? this.#app.live.answer : null, (s) => this.#write(s).length || 1); }
  /** `at` null: where the newest answer begins. */
  #where(all: readonly Leaf[], at: number | null): number { if (at !== null) return Math.min(at, all.length - 1); const last = all[all.length - 1]?.entry ?? 0; return Math.max(0, all.findIndex((l) => l.entry === last)); }
  #turn(by: 1 | -1): void {
    const v = this.#view, app = this.#app;
    if (v.kind === 'home') { if (by < 0) return this.#open(t('menu')); const l = app.lines[0]; if (l) void app.open(l.id).then((ok) => ok && this.#go({ kind: 'chat', at: null })); else this.#open(t('menu')); return; }
    if (v.kind === 'say') return this.#go(v.back);
    if (v.kind !== 'chat') return;
    const all = this.#all(), at = this.#where(all, v.at), to = at + by;
    if (to < 0) return;
    if (to >= all.length) { if (!app.busy) this.#next(); return; }
    this.#go({ kind: 'chat', at: to });
  }

  // ---- lists --------------------------------------------------------------------------------------

  #menu(): Item[] {
    return [
      { name: t('newChat'), run: () => { this.#app.fresh(); this.#go({ kind: 'home' }); } }, { name: t('chats'), run: () => this.#chats(0) }, { name: t('writeSilently'), run: () => this.#silent() },
      { name: t('picture'), run: () => this.#pictures() }, { name: t('model'), run: () => this.#models() }, { name: t('language'), run: () => this.#languages() },
    ];
  }
  #open(title: string): void { this.#list('menu', title, this.#menu()); }
  #list(name: string, title: string, items: Item[]): void { const v = this.#view; this.#go({ kind: 'list', name, title, items: items.slice(0, 20), back: v.kind === 'list' && v.name === name ? v.back : v.kind === 'listen' || v.kind === 'say' ? this.#behind() : v }); }
  /** After the last page: what one could ask now, without a word. */
  #next(): void {
    const e = this.#app.chat.entries, last = e[e.length - 1], ideas = last?.who === 'model' ? (last.ideas ?? []) : [];
    this.#list('next', t('nextTitle'), [...ideas.filter((x) => readable(x)).map((x) => ({ name: x, run: () => this.#ask(x) })), { name: t('byVoice'), run: () => this.#speak(true) }, { name: t('writeSilently'), run: () => this.#silent() }, { name: t('newChat'), run: () => { this.#app.fresh(); this.#go({ kind: 'home' }); } }, { name: t('menu'), run: () => this.#open(t('menu')) }]);
  }
  #ask(text: string, o: { hint?: string } = {}): void { this.#go({ kind: 'chat', at: null }); this.#app.say(text, o); }
  #chats(from: number): void {
    const l = this.#app.lines, n = 18;
    if (!l.length) { this.#go({ kind: 'say', text: t('noChats'), back: this.#behind() }); return; }
    this.#list(`chats-${from}`, t('chats'), [...l.slice(from, from + n).map((c) => ({ name: readable(c.title) ? c.title : c.title ? new Date(c.at).toLocaleString(language(), { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }) : t('newChat'), run: () => void this.#app.open(c.id).then((ok) => { if (ok) this.#go({ kind: 'chat', at: null }); }) })), ...(l.length > from + n ? [{ name: t('older'), run: () => this.#chats(from + n) }] : [])]);
  }
  #silent(): void {
    this.#list('silent', t('writeSilently'), [{ name: t('onGlasses'), run: () => void this.#keyboard(language()) }, { name: t('onPhone'), run: () => this.#go({ kind: 'say', text: t('typeOnPhone'), back: this.#behind() }) }, ...this.#app.settings.phrases.slice(0, 17).map((p) => ({ name: p, run: () => this.#ask(p) }))]);
  }
  #pictures(): void {
    const shown = this.#app.chat.entries.flatMap((e) => (e.pictures ?? []).map((p) => p.id)), photo = (from: 'camera' | 'album') => () => { this.#go({ kind: 'say', text: t('lookAtPhone'), back: this.#behind() }); void this.#app.addPhoto(from).then((ok) => { if (ok) this.#photo(); else this.#go({ kind: 'home' }); }); };
    this.#list('pictures', t('picture'), [{ name: t('drawSomething'), run: () => this.#speak(true, 'picture') }, { name: t('takePhoto'), run: photo('camera') }, { name: t('fromAlbum'), run: photo('album') },
      ...(shown.length ? [{ name: t('lastPicture'), run: () => { const all = this.#all(), at = all.findLastIndex((l) => l.kind === 'picture'); if (at >= 0) this.#go({ kind: 'chat', at }); } }] : [])]);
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
    if (!app.ready) return talk({ text: DOWN + lines(t('setUpOnPhone')), art: keySign, menu });
    if (app.typed && v.kind !== 'listen') { const l = wrap(clean(`${app.typed}▁`), WIDE); return talk({ text: l.slice(-LINES).join('\n'), bar: { kind: 'face', face: 'ready' }, right: t('tapToSend'), menu }); }
    switch (v.kind) {
      case 'home': return talk({ text: DOWN + lines(t('holdAndSpeak'), WIDE, 2), status: app.lines[0] ? `↓ ${readable(app.lines[0].title) ? clean(app.lines[0].title) : t('chats')}` : '', art: sign('cursor'), menu });
      case 'listen': {
        const l = app.listening, words = clean(app.live.phase === 'listening' || app.live.phase === 'writing' ? app.live.words : (l?.words ?? '')), text = wrap(words, WIDE).slice(-LINES).join('\n');
        if (v.writing || !l) return talk({ text: text || '', bright: 1, bar: { kind: 'face', face: this.#think() }, status: t('writingDown'), menu });
        const right = t(l.tap ? 'tapToSend' : 'letGo'), levels = l.ear.levels;
        return words ? talk({ text, bar: { kind: 'voice', levels, seconds: l.seconds }, right, menu }) : talk({ text: DOWN + t('speak'), bar: { kind: 'time', seconds: l.seconds }, right, art: sign(levels), menu });
      }
      case 'say': return talk({ text: lines(v.text), bar: { kind: 'face', face: v.retry ? 'wrong' : 'ready' }, right: v.retry ? t('tapAgain') : '', menu });
      case 'list': return list(clean(v.title), v.items.map((i) => clean(i.name)), { menu });
      case 'keys': {
        const n = v.board.now(), sep = n.text && n.open ? ' ' : '', text = wrap(clean(`${n.text}${sep}${n.open}▁`), NARROW).slice(-5), more = [n.other ? t('or', { what: n.other }) : '', n.longer && n.longer !== n.other ? `→ ${n.longer}` : ''].filter(Boolean).map((s) => fit(clean(s), NARROW));
        return keys([...text, ...(more.length ? ['', ...more] : [])].join('\n'), v.board.rows().map((r) => this.#rowName(r, v.board)), menu);
      }
      case 'chat': break;
    }
    const all = this.#all(), at = this.#where(all, v.at), leaf = all[at];
    if (!leaf) return talk({ text: '', bar: { kind: 'face', face: this.#think() }, status: live.status, menu });
    const entry = app.chat.entries[leaf.entry] ?? live.answer, mine = all.filter((l) => l.entry === leaf.entry), n = mine.indexOf(leaf) + 1, running = app.busy && live.chat === app.chat.id, ends = running && leaf.entry >= app.chat.entries.length - 1;
    const right = mine.length > 1 ? `${n}/${mine.length}${n < mine.length ? ' ↓' : ''}` : '', failed = entry?.who === 'model' && !!entry.error && at === all.length - 1;
    const bar: Talk['bar'] = { kind: 'face', face: ends ? (live.phase === 'answering' ? this.#writes() : this.#think()) : failed ? 'wrong' : 'ready' };
    const base = { bar, status: ends ? live.status : '', right: failed ? t('tapAgain') : right, menu };
    switch (leaf.kind) {
      case 'question': { const p = leaf.photo ? this.#light(leaf.photo, SIDE_SIZE.w, SIDE_SIZE.h) : null; return talk({ ...base, text: p ? lines((entry?.text ?? ''), NARROW) : leaf.text, bright: 1, right: '', ...(p ? { art: beside(p) } : {}) }); }
      case 'text': { const p = leaf.side ? this.#light(leaf.side, SIDE_SIZE.w, SIDE_SIZE.h) : null, s = leaf.number ? numberSign(leaf.number) : null; return talk({ ...base, text: '\n'.repeat(leaf.from) + leaf.text, ...(p ? { art: beside(p) } : s ? { art: s } : {}) }); }
      case 'picture': { const p = this.#light(leaf.id, 576, 288, leaf.drawn); return p ? whole(middle(p), menu, right) : talk({ ...base, text: lines(leaf.about) }); }
      case 'written': { const g = this.#write(leaf.text)[leaf.page]; return g ? whole(padded(g), menu, right) : talk(base as Talk); }
    }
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

/** On a page of 576 by 288, in the middle. */
const middle = (p: Gray): Gray => { if (p.w === 576 && p.h === 288) return p; const g = gray(576, 288); paste(g, p, (576 - p.w) >> 1, (288 - p.h) >> 1); return g; };
const padded = (p: Gray): Gray => { const g = gray(576, 288); paste(g, p, LEFT, 16); return g; };
export type { Said };
