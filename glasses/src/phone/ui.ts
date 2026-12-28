// The page on the phone: chats, one chat, settings. Every screen is a function that says how it looks now; dom.ts brings what is
// there to that. Screens lie on a stack, and "back" takes the last one away.
import { stamp, gray } from '../glass/gray.ts';
import { MARK } from '../glass/pixels.ts';
import { type Entry, type Line, type Picture, type Said } from '../core/chats.ts';
import { EFFORTS, type Effort, FORMATS, type Format, KNOWN, type Known, allModels, everyone, firstModel, forTalk, hostOf, isTyped, keyTail, known, modelName } from '../core/services.ts';
import { type Kit, type McpServer, type Settings, type VoiceId, keyOf } from '../core/settings.ts';
import { newId } from '../core/chats.ts';
import { PAINTERS, chosenPainter } from '../tools/painters.ts';
import { READY } from '../tools/servers.ts';
import { VOICES, chosenVoice } from '../voice/voices.ts';
import { LANGUAGES, type Word, language, languageName, t } from '../words/index.ts';
import { type Props, h, icon, listen, render } from './dom.ts';
import type { Host } from './host.ts';
import { I } from './icons.ts';
import { drawMirror } from './mirror.ts';
import { written } from './text.ts';
import type { Sheet } from '../core/sheets.ts';
import { textOf } from '../tools/files.ts';

type Draw = () => (Node | null | false)[];
interface Asked { title: string; about?: string; yes: string; bad?: boolean; f: () => void }
interface Screen { name: string; form?: boolean; draw: Draw; left?: () => void }

export const effortWord: Record<Effort, Word> = { off: 'effortOff', low: 'effortLow', medium: 'effortMedium', high: 'effortHigh' };

export class Phone {
  #host: Host; #root: HTMLElement;
  #stack: Screen[] = [];
  #sheet: Screen | null = null;
  #asked: Asked | null = null;
  #toast = ''; #toastTimer = 0;
  #draft = ''; #photos: string[] = [];
  #due = false;
  #seen = new Map<string, string>();
  #whole: string | null = null;

  constructor(host: Host, root: HTMLElement) {
    [this.#host, this.#root] = [host, root];
    listen(root);
    host.listen(() => this.draw());
    this.#stack = [this.#home()];
    if (!this.#ready) this.#push(this.#welcome());
    this.draw(true);
  }
  get #ready(): boolean { return this.#host.settings.services.some((s) => s.key) && !!this.#host.settings.chosen; }

  // ---- drawing -----------------------------------------------------------------------------------

  draw(now = false): void {
    if (!now) { if (this.#due) return; this.#due = true; queueMicrotask(() => { this.#due = false; this.draw(true); }); return; }
    const top = this.#stack[this.#stack.length - 1], q = this.#host.question, sheet = this.#sheet, a = this.#asked;
    render(this.#root,
      h('div', { class: `screen${top.form ? ' form' : ''}`, key: top.name }, ...top.draw()),
      sheet && h('div', { class: 'over', key: `sheet-${sheet.name}`, onclick: () => this.#shut() }, h('div', { class: 'sheet', onclick: () => {} }, ...sheet.draw())),
      q && h('div', { class: 'over', key: 'question' }, h('div', { class: 'ask' }, h('b', null, q.title), q.about && h('p', null, q.about), h('div', { class: q.options.length === 2 ? 'two' : 'one' }, q.options.map((o, i) => h('button', { class: i === 0 && q.options.length === 2 ? 'yes' : '', onclick: () => this.#host.answer(i) }, o))))),
      a && h('div', { class: 'over', key: 'asked', onclick: () => this.#ask(null) }, h('div', { class: 'ask', onclick: () => {} }, h('b', null, a.title), a.about && h('p', null, a.about), h('div', { class: 'two' }, h('button', { onclick: () => this.#ask(null) }, t('cancel')), h('button', { class: a.bad ? 'del' : 'yes', onclick: () => { this.#ask(null); a.f(); } }, a.yes)))),
      this.#whole && h('div', { class: 'over whole', key: 'whole', onclick: () => { this.#whole = null; this.draw(); } }, h('img', { src: this.#whole, alt: '' }), h('button', { class: 'round', 'aria-label': t('close') }, icon(I.close))),
      this.#toast ? h('div', { class: 'toast', role: 'status', key: 'toast' }, this.#toast) : null);
  }
  #push(s: Screen): void { this.#stack.push(s); this.draw(); }
  #back(): void { const s = this.#stack.length > 1 ? this.#stack.pop() : null; s?.left?.(); this.draw(); }
  #open(s: Screen): void { this.#sheet = s; this.draw(); }
  #shut(): void { this.#sheet?.left?.(); this.#sheet = null; this.draw(); }
  #ask(a: Asked | null): void { this.#asked = a; this.draw(); }
  say(s: string): void { this.#toast = s; clearTimeout(this.#toastTimer); this.#toastTimer = setTimeout(() => { this.#toast = ''; this.draw(); }, 3200) as unknown as number; this.draw(); }

  #bar(title: string, o: { small?: string; right?: Node | false; close?: boolean } = {}): HTMLElement {
    return h('header', { class: 'bar' }, this.#stack.length > 1 || o.close ? h('button', { class: 'round', 'aria-label': t(o.close ? 'close' : 'back'), onclick: () => (o.close ? this.#shut() : this.#back()) }, icon(o.close ? I.close : I.back)) : h('span', null), h('h1', null, title, o.small && h('small', null, o.small)), o.right || h('span', null));
  }

  // ---- parts of settings -------------------------------------------------------------------------

  #row(o: { icon?: string; name: string; about?: string; value?: string; go?: () => void; tick?: boolean; on?: boolean; flip?: () => void; bad?: boolean; key?: string }): HTMLElement {
    const inner = [o.icon && icon(o.icon), h('div', { class: o.bad ? 'danger' : '' }, o.name, o.about && h('small', null, o.about)), o.value !== undefined && h('em', null, o.value), o.tick && icon(I.check, 20), o.flip && h('span', { class: `switch${o.on ? ' on' : ''}` })];
    const p: Props = { class: `line${o.icon ? ' pic' : ''}`, key: o.key, onclick: o.flip ?? o.go };
    if (o.flip) { p.role = 'switch'; p['aria-checked'] = String(!!o.on); }
    const e = h('button', p, inner);
    if (o.go && o.tick === undefined && !o.bad) { const g = icon(I.next, 18); g.setAttribute('class', 'go'); e.append(g); }
    return e;
  }
  #area(value: string, hint: string, set: (v: string) => void): HTMLElement { return h('div', { class: 'group' }, h('textarea', { class: 'area', placeholder: hint, value, rows: 6, oninput: (e: Event) => set((e.target as HTMLTextAreaElement).value) })); }

  // ---- first screen ------------------------------------------------------------------------------

  #mirror(): HTMLElement {
    const c = h('canvas', { 'data-own': true, role: 'img', 'aria-label': t('onGlassesNow') }) as HTMLCanvasElement;
    queueMicrotask(() => { const real = this.#root.querySelector<HTMLCanvasElement>('.mirror canvas'); if (real) drawMirror(real, this.#host.screen.page); });
    return h('div', { class: 'mirror' }, c);
  }
  #home(): Screen {
    return { name: 'home', draw: () => {
      const { lines, screen } = this.#host, days: HTMLElement[] = [];
      let day = '';
      for (const l of lines) { const d = dayOf(l.at); if (d !== day) days.push(h('div', { class: 'day', key: `day-${d}` }, (day = d))); days.push(this.#line(l)); }
      return [
        this.#bar('coding', { right: h('button', { class: 'round right', 'aria-label': t('settings'), onclick: () => this.#push(this.#settings()) }, icon(I.gear)) }),
        h('div', { class: 'scroll', key: 'list' }, this.#mirror(), h('div', { class: 'state' }, t(screen.connected ? 'onGlassesNow' : 'glassesOff')), screen.trouble ? h('div', { class: 'note wrong' }, t('noPictures', { why: screen.trouble })) : null,
          h('div', { class: 'group', key: 'prompter', style: 'margin:14px 16px 4px' }, this.#row({ icon: I.lines, name: t('prompter'), about: t(this.#host.prompter ? 'prompterRuns' : 'prompterAbout'), go: () => this.#push(this.#prompter()) })), ...days, lines.length ? h('div', { class: 'foot' }) : h('div', { class: 'empty' }, t('noChatsYet'))),
        this.#composer(null),
      ];
    } };
  }
  #line(l: Line): HTMLElement {
    let held = 0;
    const drop = () => this.#ask({ title: t('deleteChatAsk', { name: l.title }), yes: t('deleteChat'), bad: true, f: () => void this.#host.remove(l.id) });
    return h('button', { class: 'chat', key: `chat-${l.id}`, onclick: () => { if (held > 1) { held = 0; return; } void this.#show(l.id); }, onpointerdown: () => { held = setTimeout(() => { held = 2; drop(); }, 550) as unknown as number; }, onpointerup: () => { if (held > 2) clearTimeout(held); if (held !== 2) held = 0; }, onpointercancel: () => { if (held > 2) clearTimeout(held); held = 0; }, oncontextmenu: (e: Event) => e.preventDefault() }, h('span', null, l.title || t('newChat')), h('time', null, timeOf(l.at)));
  }

  // ---- the message field -------------------------------------------------------------------------

  #composer(chat: string | null): HTMLElement {
    const { live, settings } = this.#host, busy = live.phase === 'thinking' || live.phase === 'answering', c = settings.chosen, can = !!(this.#draft.trim() || this.#photos.length);
    const send = () => {
      if (!this.#draft.trim() && !this.#photos.length) { this.#host.stop(); return; }
      if (!this.#ready) { this.#push(this.#welcome()); return; }
      const [text, photos] = [this.#draft.trim(), this.#photos];
      [this.#draft, this.#photos] = ['', []];
      this.#host.typing('');
      this.#host.ask(text, photos, chat);
      if (chat === null) void this.#show(this.#host.chat.id);
      this.draw();
    };
    // A tap on the glasses does the same.
    this.#host.sendTyped = send;
    return h('div', { class: 'composer', key: 'composer' },
      this.#photos.length ? h('div', { class: 'thumbs' }, this.#photos.map((p, i) => h('button', { 'aria-label': t('erase'), onclick: () => { this.#photos.splice(i, 1); this.draw(); } }, h('img', { src: p, alt: '' }), icon(I.close, 20)))) : null,
      h('textarea', { rows: 1, placeholder: t('message'), 'aria-label': t('message'), value: this.#draft, oninput: (e: Event) => { const f = e.target as HTMLTextAreaElement; this.#draft = f.value; f.style.height = 'auto'; f.style.height = `${Math.min(190, f.scrollHeight)}px`; this.#host.typing(f.value); this.draw(); } }),
      h('div', { class: 'row' },
        h('button', { class: 'plain', 'aria-label': t('fromAlbum'), onclick: () => void this.#photo('album') }, icon(I.photo)),
        h('button', { class: 'plain', 'aria-label': t('takePhoto'), onclick: () => void this.#photo('camera') }, icon(I.camera)),
        h('button', { class: 'chip', onclick: () => this.#open(this.#models()) }, h('b', null, c ? modelName(c.model) : t('noModel')), c && h('i', null, t(effortWord[settings.effort])), icon(I.down, 16)),
        h('span', { class: 'space' }),
        h('button', { class: `send${can || busy ? '' : ' off'}`, 'aria-label': t(busy && !can ? 'stop' : 'send'), onclick: send }, busy && !can ? h('u', null) : icon(I.up, 20))));
  }
  async #photo(from: 'camera' | 'album'): Promise<void> { const p = await this.#host.takePhoto(from); if (p) { this.#photos.push(p); this.draw(); } }

  // ---- one chat ----------------------------------------------------------------------------------

  async #show(id: string): Promise<void> {
    let kept = id === this.#host.chat.id ? null : await this.#host.look(id);
    if (!kept && id !== this.#host.chat.id) return;
    let entries = 0;
    this.#push({ name: `chat-${id}`, draw: () => {
      // As soon as something is asked in it, it is the one on the glasses.
      if (id === this.#host.chat.id) kept = this.#host.chat;
      const chat = kept!, live = this.#host.live, mine = live.chat === id && live.phase !== 'idle', answer = mine ? live.answer : null, count = chat.entries.length + (answer ? answer.text.length : 0);
      if (count !== entries) { const first = !entries; entries = count; queueMicrotask(() => { const s = this.#root.querySelector('.scroll.talking'); if (s && (first || s.scrollHeight - s.scrollTop - s.clientHeight < 260)) s.scrollTop = s.scrollHeight; }); }
      return [
        this.#bar(chat.title || t('newChat'), { small: mine && live.status ? live.status : undefined, right: h('button', { class: 'round right', 'aria-label': t('deleteChat'), onclick: () => this.#ask({ title: t('deleteChatAsk', { name: chat.title }), yes: t('deleteChat'), bad: true, f: () => { this.#back(); void this.#host.remove(id); } }) }, icon(I.trash)) }),
        h('div', { class: 'scroll talking', key: 'talk' }, h('div', { class: 'talk' }, chat.entries.map((e, i) => this.#entry(e, `e${i}`, i === chat.entries.length - 1 ? id : null)), answer && this.#entry(answer, 'live', null), mine && live.phase === 'thinking' && !answer?.text ? h('div', { class: 'quiet', key: 'status' }, h('span', { class: 'moving' }, live.status)) : null, mine && live.phase === 'listening' ? h('div', { class: 'mine', key: 'heard' }, h('div', { class: 'bubble' }, live.words || '…')) : null)),
        this.#composer(id),
      ];
    } });
  }
  #image(p: Picture): HTMLElement {
    const src = this.#seen.get(p.id);
    if (src === undefined) { this.#seen.set(p.id, ''); void this.#host.picture(p.id).then((d) => { if (d) { this.#seen.set(p.id, d); this.draw(); } }); }
    return h('img', { class: `made${p.kind === 'drawn' ? ' dark' : ''}`, key: `picture-${p.id}`, src: src || 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', alt: p.about, style: `aspect-ratio:${p.w}/${p.h}`, onclick: () => { if (src) { this.#whole = src; this.draw(); } } });
  }
  #entry(e: Entry, key: string, last: string | null): HTMLElement {
    if (e.who === 'user') return h('div', { class: 'mine', key }, (e.pictures ?? []).map((p) => { const i = this.#image(p); i.className = ''; return i; }), e.text && h('div', { class: 'bubble' }, e.text));
    const open = this.#thoughts.has(e.at);
    return h('div', { class: 'said', key },
      e.thoughts ? h('button', { class: 'quiet', onclick: () => { if (open) this.#thoughts.delete(e.at); else this.#thoughts.add(e.at); this.draw(); } }, e.thought ? t('thoughtFor', { s: e.thought }) : t('thought')) : null,
      e.thoughts && open ? h('div', { class: 'thoughts' }, e.thoughts) : null,
      steps(e).map((s) => h('div', { class: 'quiet' }, s)),
      (e.pictures ?? []).map((p) => this.#image(p)),
      e.number ? h('div', null, h('div', { class: 'number' }, e.number.value), h('div', { class: 'quiet' }, e.number.about)) : null,
      written(e.text),
      e.sources?.length ? h('div', { class: 'quiet' }, `${t('sources')}: `, e.sources.slice(0, 6).map((s, i) => [i ? ', ' : '', h('span', { class: 'link' }, s.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, ''))])) : null,
      e.error ? h('div', { class: 'wrong' }, e.error) : null, e.stopped ? h('div', { class: 'quiet' }, t('stopped')) : null,
      key === 'live' ? null : h('div', { class: 'under' }, e.text ? h('button', { onclick: () => void this.#copy(e.text) }, t('copy')) : null, last ? h('button', { onclick: () => this.#host.again(last) }, icon(I.again, 18), t('tryAgain')) : null));
  }
  #thoughts = new Set<number>();
  /** The page may not write to the clipboard by itself; a chosen text may be copied. */
  #copy(s: string): void {
    const a = document.createElement('textarea');
    a.value = s; a.readOnly = true; a.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
    document.body.append(a);
    a.focus(); a.setSelectionRange(0, s.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* then not */ }
    a.remove();
    if (ok) this.say(t('copied'));
  }

  // ---- model and effort --------------------------------------------------------------------------

  #models(): Screen {
    let find = '';
    return { name: 'models', draw: () => {
      const s = this.#host.settings, groups: (HTMLElement | null)[] = [], f = find.trim().toLowerCase();
      const pick = (service: string, model: string) => { this.#host.change((x) => { x.chosen = { service, model }; }); this.#shut(); };
      for (const x of s.services.filter((y) => y.key)) {
        const l = [...x.own, ...forTalk(x.models).filter((m) => !x.own.includes(m))].filter((m) => !f || m.toLowerCase().includes(f) || modelName(m).toLowerCase().includes(f)).slice(0, 60);
        if (l.length) groups.push(h('div', { class: 'head', key: `h-${x.id}` }, known(x.id)?.name ?? x.id), h('div', { class: 'group', key: `g-${x.id}` }, l.map((m) => this.#row({ key: m, name: modelName(m), about: modelName(m).toLowerCase() === m.toLowerCase() ? undefined : m, tick: s.chosen?.service === x.id && s.chosen.model === m, go: () => pick(x.id, m) }))));
        if (f && !allModels(x).some((m) => m.toLowerCase() === f)) groups.push(h('div', { class: 'group', key: `own-${x.id}`, style: 'margin-top:8px' }, this.#row({ name: t('use', { name: find.trim() }), about: known(x.id)?.name, go: () => { const m = find.trim(); this.#host.change((y) => { const z = y.services.find((q) => q.id === x.id)!; if (!z.own.includes(m)) z.own.unshift(m); }); pick(x.id, m); } })));
      }
      return [this.#bar(t('model'), { close: true }), h('div', { class: 'scroll' },
        h('div', { class: 'head', style: 'padding-top:4px' }, t('effort')), h('div', { class: 'group' }, EFFORTS.map((e) => this.#row({ name: t(effortWord[e]), tick: s.effort === e, go: () => this.#host.change((x) => { x.effort = e; }) }))),
        h('div', { class: 'group', style: 'margin-top:20px' }, h('div', { class: 'line' }, h('input', { class: 'field', placeholder: t('search'), autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', oninput: (e: Event) => { find = (e.target as HTMLInputElement).value; this.draw(); } }))),
        ...groups, h('div', { class: 'foot' }))];
    } };
  }

  // ---- the first minute --------------------------------------------------------------------------

  #does(k: Known): string { return t(k.hears && k.draws ? 'doesAll' : k.hears ? 'doesHear' : k.draws ? 'doesDraw' : 'doesAnswer'); }
  #welcome(): Screen {
    return { name: 'welcome', form: true, draw: () => [
      this.#bar('coding'),
      h('div', { class: 'scroll' }, h('div', { class: 'hello' }, bigMark(6), h('h2', null, t('welcome')), h('p', null, t('welcomeAbout'))),
        h('div', { class: 'head' }, t('chooseService')), h('div', { class: 'group' }, KNOWN.map((k) => this.#row({ name: k.name, about: this.#does(k), go: () => this.#push(this.#service(k, true)) })), this.#row({ name: t('ownAddress'), about: t('ownAddressAbout'), go: () => this.#push(this.#ownAddress(true)) })),
        h('div', { class: 'note' }, t('oneKeyIsEnough')), h('div', { class: 'foot' }))] };
  }
  /** One service: its key, checked as soon as it is there, and its models. */
  #service(k: Known, first = false, just = false): Screen {
    const now = () => this.#host.settings.services.find((s) => s.id === k.id);
    let typed = now()?.key ? null : '', state: 'empty' | 'checking' | 'good' | 'bad' = now()?.key ? 'good' : 'empty', words = '', turn = 0, fresh = just;
    const check = async (key: string) => {
      const mine = ++turn;
      if (key.length < (isTyped(k.id) ? 1 : 8)) { state = 'empty'; this.draw(); return; }
      state = 'checking'; this.draw();
      try {
        const models = await this.#host.check(k.id, key);
        if (mine !== turn) return;
        this.#host.change((s) => {
          const old = s.services.find((x) => x.id === k.id);
          if (old) Object.assign(old, { key, models }); else s.services.push({ id: k.id, key, models, own: [] });
          const m = firstModel(k, models);
          if (m && (!s.chosen || !s.services.some((x) => x.id === s.chosen!.service && x.key))) s.chosen = { service: k.id, model: m };
        });
        [state, typed, fresh] = ['good', null, true];
      } catch (e) { if (mine !== turn) return; [state, words] = ['bad', (e as Error).message]; }
      this.draw();
    };
    return { name: `service-${k.id}`, form: true, draw: () => {
      const s = now(), voice = chosenVoice(this.#host.settings), usable = s ? forTalk(allModels(s)) : [], hello = first && state === 'good' && fresh && !!this.#host.settings.chosen;
      return [this.#bar(k.name), h('div', { class: 'scroll' },
        h('div', { class: 'head' }, t('key')),
        h('div', { class: 'group' }, typed === null
          ? h('div', { class: 'line' }, h('div', null, keyTail(s?.key ?? '')), h('button', { onclick: () => { typed = ''; state = 'empty'; this.draw(); } }, t('changeKey')))
          : h('div', { class: 'line' }, h('input', { class: 'field', type: 'text', placeholder: t('pasteKey'), autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false', key: 'key', oninput: (e: Event) => { typed = (e.target as HTMLInputElement).value.trim(); const v = typed; setTimeout(() => { if (typed === v) void check(v); }, 350); } }))),
        state === 'good' && s ? (usable.length ? h('div', { class: 'note right' }, t('keyWorks', { n: usable.length })) : h('div', { class: 'note' }, t('noList'))) : state === 'bad' ? h('div', { class: 'note wrong' }, words) : h('div', { class: 'note' }, state === 'checking' ? h('span', { class: 'moving' }, t('checking')) : isTyped(k.id) ? '' : t('whereKeys', { where: whereKeys(k.id) })),
        h('div', { class: 'note' }, t('keySafety')),
        isTyped(k.id) && !hello ? h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('serverAddress'), value: hostOf(k.address), go: () => this.#push(this.#ownAddress(first, k.id)) })) : null,
        hello ? h('div', { class: 'hello' }, bigMark(5), h('h2', null, t('ready')), h('p', null, voice ? t('readyAbout') : t('needVoice', { name: k.name })), !voice && h('button', { class: 'big', onclick: () => this.#push(this.#voice()) }, t('addVoice')), h('button', { class: `big${voice ? '' : ' quiet'}`, onclick: () => { this.#stack.length = 1; this.draw(); } }, t(voice ? 'done' : 'later'))) : null,
        s?.key && !hello ? [h('div', { class: 'head' }, t('models')), h('div', { class: 'group' },
          h('div', { class: 'line' }, h('input', { class: 'field', placeholder: t('addModel'), autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', onchange: (e: Event) => { const f = e.target as HTMLInputElement, m = f.value.trim(); f.value = ''; if (m) this.#host.change((x) => { const y = x.services.find((z) => z.id === k.id)!; if (!y.own.includes(m)) y.own.unshift(m); x.chosen = { service: k.id, model: m }; }); } })),
          usable.slice(0, 200).map((m) => this.#row({ key: m, name: modelName(m), about: m, tick: this.#host.settings.chosen?.service === k.id && this.#host.settings.chosen.model === m, go: () => this.#host.change((x) => { x.chosen = { service: k.id, model: m }; }) }))),
          h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('refresh'), tick: false, go: () => void check(s.key) }), this.#row({ name: t('deleteKey'), bad: true, go: () => this.#ask({ title: t('deleteKeyAsk', { name: k.name }), yes: t('deleteKey'), bad: true, f: () => { this.#host.change((x) => { delete x.keys[k.id]; x.services = x.services.filter((y) => y.id !== k.id); if (x.chosen?.service === k.id) { const o = x.services.find((y) => y.key && known(y.id) && allModels(y).length), ok = o && known(o.id); x.chosen = o && ok ? { service: o.id, model: firstModel(ok, allModels(o)) } : null; } }); this.#back(); } }) }))] : null,
        h('div', { class: 'foot' }))];
    } };
  }

  /** A service at an address that the user types in: checked before it is kept. `id`: one that is there already. */
  #ownAddress(first: boolean, id = ''): Screen {
    const old = this.#host.settings.services.find((s) => s.id === id);
    let [name, address, key, format]: [string, string, string, Format] = [old?.name ?? '', old?.address ?? '', old?.key ?? '', old?.format ?? 'chat'], state: 'empty' | 'checking' | 'bad' = 'empty', words = '', turn = 0;
    const calm = () => { turn++; [state, words] = ['empty', '']; this.draw(); };
    const field = (hint: Word, value: string, f: (v: string) => void) => h('div', { class: 'line', key: hint }, h('input', { class: 'field', placeholder: t(hint), value, key: hint, autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false', oninput: (e: Event) => { f((e.target as HTMLInputElement).value.trim()); calm(); } }));
    const check = async () => {
      const mine = ++turn;
      [state, words] = ['checking', '']; this.draw();
      try {
        const got = await this.#host.checkAddress(address, format, key);
        if (mine !== turn || !this.#stack.includes(me)) return;
        const its = id || `mine-${newId()}`, m = firstModel({ id: its, name, address, format }, got.models);
        this.#host.change((s) => {
          const x = { id: its, key, models: got.models, own: old?.own ?? [], name, address: got.address, format }, i = s.services.findIndex((y) => y.id === its);
          if (i < 0) s.services.push(x); else s.services[i] = x;
          if (m && (!s.chosen || !s.services.some((y) => y.id === s.chosen!.service && y.key))) s.chosen = { service: its, model: m };
        });
        this.#stack = this.#stack.filter((x) => x !== me && x.name !== `service-${its}`);
        this.#push(this.#service(known(its)!, first, true));
      } catch (e) { if (mine !== turn) return; [state, words] = ['bad', (e as Error).message]; this.draw(); }
    };
    const me: Screen = { name: `address-${id}`, form: true, draw: () => [this.#bar(t('ownAddress')), h('div', { class: 'scroll' },
      h('div', { class: 'group' }, field('serverAddress', address, (v) => { address = v; }), old ? null : field('key', key, (v) => { key = v; }), field('serverName', name, (v) => { name = v; })),
      h('div', { class: 'note' }, t('ownAddressNote')),
      h('div', { class: 'head' }, t('talksLike')), h('div', { class: 'group' }, FORMATS.map((f) => this.#row({ key: f.id, name: f.name, tick: format === f.id, go: () => { format = f.id; calm(); } }))),
      h('div', { class: `note${state === 'bad' ? ' wrong' : ''}` }, state === 'checking' ? h('span', { class: 'moving' }, t('checking')) : words),
      h('div', { class: 'hello', style: 'padding-top:0' }, h('button', { class: 'big', disabled: !address || !key || state === 'checking', onclick: () => void check() }, t('checkIt'))),
      h('div', { class: 'note' }, t('keySafety')), h('div', { class: 'foot' }))] };
    return me;
  }

  // ---- the prompter -------------------------------------------------------------------------------

  #begin(s: Sheet | null): void { if (!this.#ready) { this.#push(this.#welcome()); return; } try { this.#host.startPrompter(s); this.#stack.length = 1; this.draw(); } catch (e) { this.say((e as Error).message); this.#push(this.#voice()); } }
  #prompter(): Screen {
    return { name: 'prompter', form: true, draw: () => {
      const l = this.#host.sheets.list, runs = this.#host.prompter;
      return [this.#bar(t('prompter')), h('div', { class: 'scroll' }, h('div', { class: 'note', style: 'padding-top:0' }, t('prompterNote')),
        runs ? h('div', { class: 'hello', style: 'padding-top:0' }, h('p', null, runs.trouble || t('prompterRuns')), h('p', null, t('prompterSent', { time: `${Math.floor(runs.sent / 60)}:${String(Math.floor(runs.sent % 60)).padStart(2, '0')}` })), h('button', { class: 'big', onclick: () => this.#host.stopPrompter() }, t('stop'))) : null,
        h('div', { class: 'head' }, t('material')), h('div', { class: 'group' }, l.map((s) => this.#row({ key: s.id, name: s.name || t('material'), about: s.text ? `${s.text.slice(0, 60).replace(/\s+/g, ' ')}…` : undefined, go: () => this.#push(this.#sheetPage(s)) })), this.#row({ name: t('add'), go: () => { const s = this.#host.sheets.add(); this.#push(this.#sheetPage(s)); } })),
        runs ? null : h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('withoutMaterial'), go: () => this.#begin(null) })),
        h('div', { class: 'note' }, t('prompterLaw')), h('div', { class: 'foot' }))];
    } };
  }
  #sheetPage(s: Sheet): Screen {
    let timer = 0;
    const keep = () => { clearTimeout(timer); timer = setTimeout(() => this.#host.sheets.save(s), 400) as unknown as number; };
    const load = async (e: Event) => {
      const f = e.target as HTMLInputElement, file = f.files?.[0];
      if (!file) return;
      const x = await textOf(file.name, new Uint8Array(await file.arrayBuffer())).catch(() => null);
      f.value = '';
      if (!x) { this.say(t('badFile')); return; }
      s.text = s.text.trim() ? `${s.text.trim()}\n\n${x}` : x;
      s.name ||= file.name.replace(/\.\w+$/, '');
      keep();
      this.draw();
    };
    return { name: `sheet-${s.id}`, form: true, left: () => { clearTimeout(timer); if (!s.name.trim() && !s.how.trim() && !s.text.trim()) this.#host.sheets.remove(s.id); else this.#host.sheets.save(s); }, draw: () => [this.#bar(s.name || t('material')), h('div', { class: 'scroll' },
      h('div', { class: 'group' }, h('div', { class: 'line' }, h('input', { class: 'field', placeholder: t('sheetName'), value: s.name, oninput: (e: Event) => { s.name = (e.target as HTMLInputElement).value; keep(); } }))),
      h('div', { class: 'head' }, t('sheetHow')), h('div', { class: 'group' }, h('textarea', { class: 'area', rows: 3, placeholder: t('sheetHowHint'), value: s.how, oninput: (e: Event) => { s.how = (e.target as HTMLTextAreaElement).value; keep(); } })),
      h('div', { class: 'head' }, t('sheetText')), h('div', { class: 'group' }, h('textarea', { class: 'area', rows: 9, placeholder: t('sheetTextHint'), value: s.text, oninput: (e: Event) => { s.text = (e.target as HTMLTextAreaElement).value; keep(); } })),
      h('div', { class: 'group', style: 'margin-top:12px' }, h('label', { class: 'line' }, h('div', null, t('loadFile')), h('input', { type: 'file', accept: '.txt,.md,.csv,.json,.html,.docx,text/*', style: 'display:none', onchange: (e: Event) => void load(e) }))),
      h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('autoHints'), about: t('autoHintsAbout'), on: s.auto, flip: () => { s.auto = !s.auto; keep(); this.draw(); } })),
      h('div', { class: 'hello', style: 'padding-top:0' }, h('button', { class: 'big', onclick: () => { this.#host.sheets.save(s); this.#begin(s); } }, t('startOnGlasses'))),
      h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('deleteSheet'), bad: true, go: () => { clearTimeout(timer); [s.name, s.how, s.text] = ['', '', '']; this.#back(); } })), h('div', { class: 'foot' }))] };
  }

  // ---- settings ----------------------------------------------------------------------------------

  #settings(): Screen {
    return { name: 'settings', form: true, draw: () => {
      const s = this.#host.settings, c = s.chosen, go = (f: () => Screen) => () => this.#push(f()), v = chosenVoice(s), p = chosenPainter(s), names = s.services.filter((x) => x.key).map((x) => known(x.id)?.name ?? x.id);
      return [this.#bar(t('settings')), h('div', { class: 'scroll' },
        h('div', { class: 'group' },
          this.#row({ icon: I.key, name: t('services'), value: names.length ? names.join(', ') : t('noKeys'), go: go(() => this.#services()) }),
          this.#row({ icon: I.bubble, name: t('model'), value: c ? modelName(c.model) : t('noModel'), go: () => this.#open(this.#models()) }),
          this.#row({ icon: I.mic, name: t('voice'), value: v?.name ?? t('noKeys'), go: go(() => this.#voice()) }),
          this.#row({ icon: I.brush, name: t('pictures'), value: p?.name ?? t('noKeys'), go: go(() => this.#painter()) }),
          this.#row({ icon: I.tools, name: t('tools'), value: s.tools.on ? '' : t('off'), go: go(() => this.#tools()) }),
          this.#row({ icon: I.plug, name: t('servers'), value: s.servers.filter((x) => x.on).map((x) => x.name).join(', '), go: go(() => this.#servers()) })),
        h('div', { class: 'group', style: 'margin-top:28px' },
          this.#row({ icon: I.globe, name: t('language'), value: s.language ? languageName(s.language) : t('likePhone'), go: go(() => this.#language()) }),
          this.#row({ icon: I.hand, name: t('gestures'), go: go(() => this.#gestures()) }),
          this.#row({ icon: I.quote, name: t('instructions'), value: s.instructions.trim() || t('instructionsNone'), go: go(() => this.#instructions()) }),
          this.#row({ icon: I.lines, name: t('phrases'), value: s.phrases.length ? String(s.phrases.length) : t('instructionsNone'), go: go(() => this.#phrases()) }),
          this.#row({ icon: I.memory, name: t('memory'), value: s.memory.length ? String(s.memory.length) : '', go: go(() => this.#memory()) })),
        h('div', { class: 'group', style: 'margin-top:28px' }, this.#row({ icon: I.bubble, name: t('ideas'), about: t('ideasAbout'), on: s.ideas, flip: () => this.#host.change((x) => { x.ideas = !x.ideas; }) })),
        h('div', { class: 'head' }, t('privacy')), h('div', { class: 'note', style: 'padding-top:0' }, t('privacyAbout')),
        this.#host.lines.length ? h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('deleteAll'), bad: true, go: () => this.#ask({ title: t('deleteAllAsk', { n: this.#host.lines.length }), yes: t('deleteAll'), bad: true, f: () => void this.#host.removeAll() }) })) : null,
        h('div', { class: 'group', style: 'margin-top:20px' }, h('div', { class: 'line' }, h('div', null, t('version')), h('em', null, __VERSION__))), h('div', { class: 'foot' }))];
    } };
  }
  #services(): Screen {
    return { name: 'services', form: true, draw: () => {
      const has = (k: Known) => this.#host.settings.services.find((s) => s.id === k.id && s.key), mine = everyone().filter(has), other = KNOWN.filter((k) => !has(k));
      return [this.#bar(t('services')), h('div', { class: 'scroll' },
        mine.length ? h('div', { class: 'group' }, mine.map((k) => this.#row({ name: k.name, about: this.#does(k), value: keyTail(has(k)!.key), go: () => this.#push(this.#service(k)) }))) : null,
        other.length ? [h('div', { class: 'head' }, t('add')), h('div', { class: 'group' }, other.map((k) => this.#row({ name: k.name, about: this.#does(k), go: () => this.#push(this.#service(k)) })))] : null,
        h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('ownAddress'), about: t('ownAddressAbout'), go: () => this.#push(this.#ownAddress(false)) })),
        h('div', { class: 'note' }, t('servicesAbout')), h('div', { class: 'note' }, t('keySafety')), h('div', { class: 'foot' }))];
    } };
  }
  /** A key for something that does not answer: speech, search, pictures. */
  #keyField(id: string, name: string, where: string, check?: (key: string) => Promise<void>): (HTMLElement | null)[] {
    const s = this.#host.settings, has = keyOf(s, id), st = this.#keyState.get(id);
    const put = (v: string) => {
      this.#keyState.set(id, { state: v && check ? 'checking' : 'good', words: '' });
      // A service that answers has its key in one place only.
      this.#host.change((x) => { const own = x.services.find((y) => y.id === id && y.key); if (own && v) { own.key = v; delete x.keys[id]; } else if (v) x.keys[id] = v; else delete x.keys[id]; });
      if (v && check) void check(v).then(() => this.#keyState.set(id, { state: 'good', words: '' }), (e: Error) => this.#keyState.set(id, { state: 'bad', words: e.message })).then(() => this.draw());
    };
    return [h('div', { class: 'head', key: `kh-${id}` }, t('keyFor', { name })),
      h('div', { class: 'group', key: `kg-${id}` }, has && !this.#typing.has(id) ? h('div', { class: 'line' }, h('div', null, keyTail(has)), h('button', { onclick: () => { this.#typing.add(id); this.draw(); } }, t('changeKey')))
        : h('div', { class: 'line' }, h('input', { class: 'field', placeholder: t('pasteKey'), autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false', key: `kf-${id}`, oninput: (e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); setTimeout(() => { if ((e.target as HTMLInputElement).value.trim() === v && (v.length > 7 || !v)) { this.#typing.delete(id); put(v); } }, 400); } }))),
      h('div', { class: `note${st?.state === 'bad' ? ' wrong' : ''}`, key: `kn-${id}` }, st?.state === 'bad' ? st.words : st?.state === 'checking' ? t('checking') : has ? '' : t('whereKeys', { where }))];
  }
  #typing = new Set<string>();
  #keyState = new Map<string, { state: 'checking' | 'good' | 'bad'; words: string }>();

  #voice(): Screen {
    return { name: 'voice', form: true, left: () => this.#host.tryVoice(false), draw: () => {
      const s = this.#host.settings, now = chosenVoice(s), set = (id: 'auto' | VoiceId) => this.#host.change((x) => { x.voice.with = id; }), trial = this.#host.trial, wanted = s.voice.with === 'auto' ? null : VOICES.find((v) => v.id === s.voice.with)!;
      return [this.#bar(t('voice')), h('div', { class: 'scroll' },
        h('div', { class: 'head' }, t('whoWrites')),
        h('div', { class: 'group' }, this.#row({ name: t('automatic'), about: now && !wanted ? t('autoVoice', { name: now.name }) : t(VOICES.some((v) => keyOf(s, v.id)) ? 'autoVoice' : 'autoVoiceNone', { name: VOICES.find((v) => keyOf(s, v.id))?.name ?? '' }), tick: !wanted, go: () => set('auto') }), VOICES.map((v) => this.#row({ name: v.name, about: t(v.live ? 'live' : 'atTheEnd'), value: keyTail(keyOf(s, v.id)), tick: wanted?.id === v.id, go: () => set(v.id) }))),
        wanted ? this.#keyField(wanted.id, wanted.name, wanted.keys, (k) => this.#host.checkVoice(wanted.id, k)) : null,
        now ? [h('div', { class: 'head' }, t('tryIt')), h('div', { class: 'group' }, h('button', { class: 'line', onclick: () => this.#host.tryVoice(!trial?.on) }, icon(I.mic), h('div', null, trial?.words || (trial?.on ? t('speak') : t('tryAbout'))), trial?.on ? h('em', null, t('stop')) : null), trial?.on ? h('div', { class: 'meter' }, h('i', { style: `width:${Math.round(trial.level * 100)}%` })) : null), trial?.error ? h('div', { class: 'note wrong' }, trial.error) : null] : null,
        h('div', { class: 'head' }, t('microphone')), h('div', { class: 'group' }, (['glasses', 'phone'] as const).map((m) => this.#row({ name: t(m === 'glasses' ? 'micGlasses' : 'micPhone'), tick: s.voice.mic === m, go: () => this.#host.change((x) => { x.voice.mic = m; }) }))),
        h('div', { class: 'head' }, t('pause')), h('div', { class: 'group' }, [1.5, 2, 3, 5].map((n) => this.#row({ name: t('seconds', { s: n.toLocaleString(language()) }), tick: s.voice.pause === n, go: () => this.#host.change((x) => { x.voice.pause = n; }) }))),
        h('div', { class: 'group', style: 'margin-top:28px' }, this.#row({ name: t('spokenLanguage'), value: s.voice.language ? spoken(s.voice.language) : t('automatic'), go: () => this.#push(this.#spokenLanguage()) })),
        h('div', { class: 'head' }, t('wordsToKnow')), this.#area(s.voice.words.join('\n'), '', (v) => this.#host.change((x) => { x.voice.words = v.split('\n').map((w) => w.trim()).filter(Boolean); })), h('div', { class: 'note' }, t('wordsAbout')), h('div', { class: 'foot' }))];
    } };
  }
  #spokenLanguage(): Screen {
    return { name: 'spoken', form: true, draw: () => [this.#bar(t('spokenLanguage')), h('div', { class: 'scroll' }, h('div', { class: 'group' }, this.#row({ name: t('anyLanguage'), tick: !this.#host.settings.voice.language, go: () => { this.#host.change((x) => { x.voice.language = ''; }); this.#back(); } }), SPOKEN.map((l) => this.#row({ key: l, name: spoken(l), tick: this.#host.settings.voice.language === l, go: () => { this.#host.change((x) => { x.voice.language = l; }); this.#back(); } }))), h('div', { class: 'foot' }))] };
  }

  #tools(): Screen {
    const kits: [Kit, string, Word, Word][] = [['web', I.globe, 'web', 'webAbout'], ['wiki', I.book, 'wiki', 'wikiAbout'], ['weather', I.cloud, 'weather', 'weatherAbout'], ['pictures', I.brush, 'pictures', 'picturesAbout'], ['memory', I.memory, 'memory', 'memoryAbout'], ['place', I.place, 'place', 'placeAbout']];
    return { name: 'tools', form: true, draw: () => {
      const s = this.#host.settings, x = s.tools, set = (f: (s: Settings) => void) => () => this.#host.change(f), find = x.search !== 'auto' && x.search !== 'model' ? SEARCHES.find((q) => q.id === x.search) : null;
      return [this.#bar(t('tools')), h('div', { class: 'scroll' },
        h('div', { class: 'group' }, this.#row({ name: t('useTools'), on: x.on, flip: set((y) => { y.tools.on = !y.tools.on; }) })), h('div', { class: 'note' }, t('toolsAbout')),
        x.on ? [h('div', { class: 'group', style: 'margin-top:20px' }, kits.map(([id, i, name, about]) => this.#row({ icon: i, name: t(name), about: t(about), on: !x.off.includes(id), flip: set((y) => { y.tools.off = y.tools.off.includes(id) ? y.tools.off.filter((k) => k !== id) : [...y.tools.off, id]; }) }))),
          h('div', { class: 'head' }, t('searchWith')), h('div', { class: 'group' }, this.#row({ name: t('automatic'), about: t('searchAuto'), tick: x.search === 'auto', go: set((y) => { y.tools.search = 'auto'; }) }), this.#row({ name: t('searchModel'), tick: x.search === 'model', go: set((y) => { y.tools.search = 'model'; }) }), SEARCHES.map((q) => this.#row({ name: q.name, value: keyTail(keyOf(s, q.id)), tick: x.search === q.id, go: set((y) => { y.tools.search = q.id; }) }))),
          find ? this.#keyField(find.id, find.name, find.keys) : null,
          h('div', { class: 'group', style: 'margin-top:28px' }, this.#row({ name: t('askFirst'), about: t('askFirstAbout'), on: x.ask, flip: set((y) => { y.tools.ask = !y.tools.ask; }) }))] : null,
        h('div', { class: 'foot' }))];
    } };
  }
  #painter(): Screen {
    return { name: 'painter', form: true, draw: () => {
      const s = this.#host.settings, now = chosenPainter(s), wanted = s.tools.painter === 'auto' ? null : PAINTERS.find((p) => p.id === s.tools.painter)!, auto = PAINTERS.find((p) => keyOf(s, p.id));
      return [this.#bar(t('pictures')), h('div', { class: 'scroll' },
        h('div', { class: 'head' }, t('painter')), h('div', { class: 'group' }, this.#row({ name: t('automatic'), about: auto ? t('painterAuto', { name: auto.name }) : t('painterNone'), tick: !wanted, go: () => this.#host.change((x) => { x.tools.painter = 'auto'; x.tools.painterModel = ''; }) }), PAINTERS.map((p) => this.#row({ name: p.name, value: keyTail(keyOf(s, p.id)), tick: wanted?.id === p.id, go: () => this.#host.change((x) => { x.tools.painter = p.id; x.tools.painterModel = ''; }) }))),
        wanted ? this.#keyField(wanted.id, wanted.name, wanted.keys) : null,
        now ? [h('div', { class: 'head' }, t('painterModel')), h('div', { class: 'group' }, now.models.map((m) => this.#row({ name: modelName(m), about: m, tick: (s.tools.painterModel || now.models[0]) === m, go: () => this.#host.change((x) => { x.tools.painterModel = m; }) })), h('div', { class: 'line' }, h('input', { class: 'field', placeholder: t('addModel'), autocapitalize: 'off', spellcheck: 'false', value: now.models.includes(s.tools.painterModel) ? '' : s.tools.painterModel, onchange: (e: Event) => { const m = (e.target as HTMLInputElement).value.trim(); this.#host.change((x) => { x.tools.painterModel = m; }); } })))] : null,
        h('div', { class: 'foot' }))];
    } };
  }

  #servers(): Screen {
    return { name: 'servers', form: true, draw: () => {
      const s = this.#host.settings, c = s.chosen && known(s.chosen.service), via = c?.id === 'anthropic' || c?.id === 'openai' || c?.id === 'xai', own = s.servers.filter((x) => !READY.some((r) => r.id === x.id));
      return [this.#bar(t('servers')), h('div', { class: 'scroll' }, h('div', { class: 'note', style: 'padding-top:0' }, t('serversAbout')),
        h('div', { class: 'head' }, t('readyServers')), h('div', { class: 'group' }, READY.map((r) => { const x = s.servers.find((y) => y.id === r.id); return this.#row({ name: r.name, about: t(r.about), on: !!x?.on, flip: () => this.#host.change((y) => { const z = y.servers.find((q) => q.id === r.id); if (z) z.on = !z.on; else y.servers.push({ id: r.id, name: r.name, address: r.address, key: '', on: true, via: 'page' }); }) }); })),
        h('div', { class: 'head' }, t('ownServer')), h('div', { class: 'group' }, own.map((x) => this.#row({ name: x.name || x.address, about: x.address.replace(/^https:\/\//, ''), value: x.on ? '' : t('off'), go: () => this.#push(this.#server(x.id)) })), this.#row({ name: t('add'), go: () => { const id = newId(); this.#host.change((y) => { y.servers.push({ id, name: '', address: '', key: '', on: true, via: 'model' }); }); this.#push(this.#server(id)); } })),
        h('div', { class: 'note' }, t('viaModel')), h('div', { class: `note${via ? ' right' : ''}` }, via ? t('viaModelNow', { name: c!.name }) : t('viaModelNot')), h('div', { class: 'foot' }))];
    } };
  }
  #server(id: string): Screen {
    const at = () => this.#host.settings.servers.find((x) => x.id === id), put = (f: (x: McpServer) => void) => this.#host.change((s) => { const x = s.servers.find((y) => y.id === id); if (x) f(x); });
    const field = (name: Word, v: string, f: (x: McpServer, v: string) => void, type = 'text') => h('div', { class: 'line' }, h('input', { class: 'field', type, placeholder: t(name), value: v, key: name, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', oninput: (e: Event) => put((x) => f(x, (e.target as HTMLInputElement).value.trim())) }));
    let asks = !at()?.key;
    return { name: `server-${id}`, form: true, left: () => { if (!at()?.address) this.#host.change((s) => { s.servers = s.servers.filter((x) => x.id !== id); }); }, draw: () => {
      const x = at();
      if (!x) return [this.#bar(t('ownServer'))];
      return [this.#bar(x.name || t('ownServer')), h('div', { class: 'scroll' }, h('div', { class: 'group' }, field('serverName', x.name, (y, v) => { y.name = v; }), field('serverAddress', x.address, (y, v) => { y.address = v; }), x.key && !asks ? h('div', { class: 'line', key: 'has' }, h('div', null, keyTail(x.key)), h('button', { onclick: () => { asks = true; this.draw(); } }, t('changeKey'))) : h('div', { class: 'line', key: 'serverKey' }, h('input', { class: 'field', placeholder: t('serverKey'), autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false', oninput: (e: Event) => { asks = true; const v = (e.target as HTMLInputElement).value.trim(); put((y) => { y.key = v; }); } }))), h('div', { class: 'note' }, t('viaModel')),
        h('div', { class: 'group', style: 'margin-top:20px' }, this.#row({ name: t('useTools'), on: x.on, flip: () => put((y) => { y.on = !y.on; }) }), this.#row({ name: t('deleteServer'), bad: true, go: () => { this.#host.change((s) => { s.servers = s.servers.filter((y) => y.id !== id); }); this.#back(); } })), h('div', { class: 'foot' }))];
    } };
  }

  #language(): Screen {
    const pick = (id: string) => { this.#host.change((s) => { s.language = id; }); this.#back(); };
    return { name: 'language', form: true, draw: () => [this.#bar(t('language')), h('div', { class: 'scroll' }, h('div', { class: 'group' }, this.#row({ name: t('likePhone'), about: this.#host.settings.language ? undefined : languageName(language()), tick: !this.#host.settings.language, go: () => pick('') }), LANGUAGES.map((l) => this.#row({ key: l.id, name: l.name, tick: this.#host.settings.language === l.id, go: () => pick(l.id) }))), h('div', { class: 'note' }, t('languageAbout')), h('div', { class: 'foot' }))] };
  }
  #gestures(): Screen {
    const all: [Word, Word][] = [['gestureHold', 'gestureHoldDoes'], ['gestureTap', 'gestureTapDoes'], ['gestureSwipe', 'gestureSwipeDoes'], ['gestureDouble', 'gestureDoubleDoes'], ['gestureMenu', 'gestureMenuDoes']];
    return { name: 'gestures', form: true, draw: () => [this.#bar(t('gestures')), h('div', { class: 'scroll' }, h('div', { class: 'group' }, all.map(([a, b]) => h('div', { class: 'line' }, h('div', null, t(a), h('small', null, t(b)))))), h('div', { class: 'note' }, t('gesturesAbout')), h('div', { class: 'group', style: 'margin-top:28px' }, this.#row({ name: t('tapSpeaks'), about: t('tapSpeaksAbout'), on: this.#host.settings.tapSpeaks, flip: () => this.#host.change((s) => { s.tapSpeaks = !s.tapSpeaks; }) }), this.#row({ name: t('tilt'), about: t('tiltAbout'), on: this.#host.settings.tilt, flip: () => this.#host.change((s) => { s.tilt = !s.tilt; }) })), h('div', { class: 'foot' }))] };
  }
  #instructions(): Screen { return { name: 'instructions', form: true, draw: () => [this.#bar(t('instructions')), h('div', { class: 'scroll' }, this.#area(this.#host.settings.instructions, '', (v) => this.#host.change((s) => { s.instructions = v; })), h('div', { class: 'note' }, t('instructionsAbout')))] }; }
  #phrases(): Screen { return { name: 'phrases', form: true, draw: () => [this.#bar(t('phrases')), h('div', { class: 'scroll' }, this.#area(this.#host.settings.phrases.join('\n'), '', (v) => this.#host.change((s) => { s.phrases = v.split('\n').map((x) => x.trim()).filter(Boolean); })), h('div', { class: 'note' }, t('phrasesAbout')))] }; }
  #memory(): Screen { return { name: 'memory', form: true, draw: () => { const m = this.#host.settings.memory; return [this.#bar(t('memory')), h('div', { class: 'scroll' }, m.length ? h('div', { class: 'group' }, m.map((f) => h('div', { class: 'line', key: f.id }, h('div', null, f.text), h('button', { class: 'danger', onclick: () => this.#host.change((s) => { s.memory = s.memory.filter((x) => x.id !== f.id); }) }, t('forget'))))) : h('div', { class: 'empty' }, t('nothingRemembered')), h('div', { class: 'foot' }))]; } }; }

  /** For the pictures of design and shop. */
  goto(name: string): void {
    const s: Record<string, () => Screen> = { settings: () => this.#settings(), services: () => this.#services(), voice: () => this.#voice(), tools: () => this.#tools(), servers: () => this.#servers(), painter: () => this.#painter(), language: () => this.#language(), gestures: () => this.#gestures(), phrases: () => this.#phrases(), memory: () => this.#memory(), instructions: () => this.#instructions(), welcome: () => this.#welcome() };
    this.#sheet = null;
    this.#stack.length = 1;
    if (name === 'models') this.#open(this.#models()); else if (name.startsWith('chat:')) void this.#show(name.slice(5)); else if (name.startsWith('service:')) this.#push(this.#service(known(name.slice(8))!)); else if (s[name]) this.#push(s[name]()); else this.draw();
  }
}

// ---- small things ----------------------------------------------------------------------------------

export const SEARCHES = [{ id: 'serper', name: 'Serper', keys: 'serper.dev' }, { id: 'tavily', name: 'Tavily', keys: 'tavily.com' }, { id: 'exa', name: 'Exa', keys: 'exa.ai' }] as const;
const SPOKEN = ['en', 'ru', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ja', 'ko', 'uk', 'pl', 'tr', 'nl', 'sv', 'no', 'da', 'fi', 'cs', 'sk', 'hu', 'ro', 'bg', 'el', 'hr', 'sr', 'sl', 'lt', 'lv', 'et', 'ca', 'he', 'ar', 'fa', 'hi', 'bn', 'ur', 'ta', 'te', 'th', 'vi', 'id', 'ms', 'tl', 'ka', 'hy', 'az', 'kk', 'sw'];
function spoken(l: string): string { try { const n = new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l; return n.charAt(0).toUpperCase() + n.slice(1); } catch { return l; } }
const whereKeys = (id: string): string => ({ openai: 'platform.openai.com', google: 'aistudio.google.com', groq: 'console.groq.com', anthropic: 'platform.claude.com', openrouter: 'openrouter.ai', mistral: 'console.mistral.ai', xai: 'console.x.ai', deepseek: 'platform.deepseek.com', together: 'api.together.ai' })[id] ?? '…';

function steps(e: Said): string[] {
  const n = (e.rounds ?? []).flatMap((r) => r.calls);
  if (!n.length) return [];
  const names = [...new Set(n.map((c) => stepName(c.name)))].filter(Boolean);
  return names.length ? [names.join(', ')] : [];
}
const stepName = (name: string): string => { const w: Record<string, Word> = { web_search: 'web', wikipedia: 'wiki', weather: 'weather', where_am_i: 'place', remember: 'memory', forget: 'memory', draw: 'pictures', show_photo: 'pictures', make_picture: 'pictures' }; return w[name] ? t(w[name]) : name === 'show_number' || name === 'ask_user' ? '' : name.replace(/^[^_]+__/, '').replace(/_/g, ' '); };

const midnight = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export function dayOf(at: number, now = Date.now()): string {
  const days = Math.round((midnight(new Date(now)) - midnight(new Date(at))) / 86_400_000);
  if (days <= 0) return t('today');
  if (days === 1) return t('yesterday');
  if (days < 8) return t('lastWeek');
  const d = new Date(at), s = d.toLocaleDateString(language(), { month: 'long', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const timeOf = (at: number): string => { const d = new Date(at); return midnight(d) === midnight(new Date()) ? d.toLocaleTimeString(language(), { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString(language(), { day: 'numeric', month: 'short' }); };

function bigMark(cell: number): SVGSVGElement {
  const g = gray(12, 8);
  stamp(g, MARK, 0, 0, 1, 1);
  let d = '';
  g.px.forEach((v, i) => { if (v) d += `M${i % 12} ${Math.floor(i / 12)}h1v1h-1z`; });
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', '0 0 12 8'); s.setAttribute('width', String(12 * cell)); s.setAttribute('height', String(8 * cell)); s.setAttribute('shape-rendering', 'crispEdges');
  p.setAttribute('d', d); p.setAttribute('fill', 'currentColor');
  s.append(p);
  return s;
}
