// Speech becomes text. Whoever can do it live gets the sound while one speaks, and the words show at once; the whole recording is
// kept as well, and goes out in one request when the live way broke, or for those that have none.
//
// A page cannot send headers with a WebSocket, so each service has its own way in: the key as a subprotocol, a token that lives
// for a minute, or the key in the address (docs of 28 December 2026).
import { A } from '../core/addresses.ts';
import { Failure, json, reason } from '../core/http.ts';
import { known } from '../core/services.ts';
import { type Settings, type VoiceId, keyOf } from '../core/settings.ts';
import { base64 } from '../glass/png.ts';
import { models } from '../providers/ask.ts';
import { t } from '../words/index.ts';
import { to24k, wav } from './ear.ts';
import { chosenVoice, voice } from './voices.ts';

type Json = Record<string, any>;
interface How { key: string; /** Two letters, or empty: found out. */ language: string; words: string[]; signal: AbortSignal }

// ---- the words to know -------------------------------------------------------------------------

/** What fits: services refuse the whole request because of one term that is too long. */
export function fitWords(words: readonly string[], most = 100, letters = 1000): string[] {
  const out: string[] = [], had = new Set<string>();
  let n = 0;
  for (const raw of words) {
    const w = raw.replace(/[<>{}[\]\\\u0000-\u001f\u007f,]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!w || w.length > 50 || w.split(' ').length > 5 || had.has(w.toLowerCase()) || n + w.length > letters) continue;
    had.add(w.toLowerCase());
    n += w.length;
    if (out.push(w) === most) break;
  }
  return out;
}

// ---- the whole recording at once ---------------------------------------------------------------

const form = (fields: [string, string | Blob, string?][]): FormData => { const f = new FormData(); for (const [k, v, name] of fields) if (typeof v === 'string') f.append(k, v); else f.append(k, v, name); return f; };
const file = (pcm: Uint8Array): Blob => new Blob([wav(pcm) as BlobPart], { type: 'audio/wav' });

const WHOLE: Record<VoiceId, (pcm: Uint8Array, h: How) => Promise<string>> = {
  async elevenlabs(pcm, h) {
    const j = await json({ name: 'ElevenLabs', url: `${A.elevenlabs}/v1/speech-to-text`, headers: { 'xi-api-key': h.key }, signal: h.signal, wait: 90_000, body: form([['model_id', 'scribe_v3'], ['tag_audio_events', 'false'], ['no_verbatim', 'true'], ...h.words.map((w): [string, string] => ['keyterms', w]), ...(h.language ? [['language_code', h.language] as [string, string]] : []), ['file', file(pcm), 'audio.wav']]) });
    return String(j.text ?? '');
  },
  openai: (pcm, h) => openai('openai', ['gpt-transcribe', 'gpt-4o-mini-transcribe'], pcm, h),
  groq: (pcm, h) => openai('groq', ['whisper-large-v3-turbo', 'whisper-large-v3'], pcm, h),
  mistral: (pcm, h) => openai('mistral', ['voxtral-small-transcribe-3-1', 'voxtral-mini-latest'], pcm, h),
  async deepgram(pcm, h) {
    const q = new URLSearchParams({ model: 'nova-3', language: h.language || 'multi', smart_format: 'true' });
    for (const w of h.words) q.append('keyterm', w);
    const j = await json({ name: 'Deepgram', url: `${A.deepgram}/v1/listen?${q}`, headers: { authorization: `Token ${h.key}`, 'content-type': 'audio/wav' }, body: file(pcm), signal: h.signal, wait: 90_000 });
    return String(j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '');
  },
  async soniox(pcm, h) {
    const base = { name: 'Soniox', headers: { authorization: `Bearer ${h.key}` }, signal: h.signal, wait: 60_000 }, f = await json({ ...base, url: `${A.soniox}/v1/files`, body: form([['file', file(pcm), 'audio.wav']]) });
    let id = '';
    try {
      const x = await json({ ...base, url: `${A.soniox}/v1/transcriptions`, json: { model: 'stt-async-v6', file_id: f.id, ...(h.language ? { language_hints: [h.language] } : {}), ...(h.words.length ? { context: { terms: h.words } } : {}) } });
      id = x.id;
      for (let i = 0; i < 120; i++) {
        const s = await json({ ...base, url: `${A.soniox}/v1/transcriptions/${id}` });
        if (s.status === 'completed') return String((await json({ ...base, url: `${A.soniox}/v1/transcriptions/${id}/transcript` })).text ?? '');
        if (s.status === 'error') throw new Failure('refused', `Soniox: ${s.error_message ?? ''}`);
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Failure('network', `Soniox: ${t('tooLong')}`);
    } finally {
      // Nothing of it stays there.
      for (const p of [id && `transcriptions/${id}`, f.id && `files/${f.id}`]) if (p) void fetch(`${A.soniox}/v1/${p}`, { method: 'DELETE', headers: base.headers }).catch(() => {});
    }
  },
  async assemblyai(pcm, h) {
    const config = { sample_rate: 16000, channels: 1, ...(h.language ? { language_codes: [h.language] } : {}), ...(h.words.length ? { keyterms_prompt: h.words } : {}) };
    const j = await json({ name: 'AssemblyAI', url: `${A.assemblyaiSync}/v1/transcribe`, headers: { authorization: h.key, 'x-aai-model': 'universal-3-6-pro' }, body: form([['config', new Blob([JSON.stringify(config)], { type: 'application/json' }), 'config.json'], ['audio', file(pcm), 'audio.wav']]), signal: h.signal, wait: 60_000 });
    return String(j.text ?? '');
  },
  async google(pcm, h) {
    const j = await json({ name: 'Google Gemini', url: `${known('google')!.address}/models/gemini-transcribe-1:generateContent`, headers: { 'x-goog-api-key': h.key }, signal: h.signal, wait: 90_000, json: { contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: base64(wav(pcm)) } }] }], generationConfig: { audioTranscriptionConfig: { languageCodes: h.language ? [h.language] : [], customVocabulary: h.words, mode: 'VERBATIM' } } } });
    return ((j.candidates?.[0]?.content?.parts ?? []) as Json[]).map((p) => p.audioTranscription?.text ?? p.text ?? '').join(' ');
  },
};
async function openai(id: 'openai' | 'groq' | 'mistral', models: string[], pcm: Uint8Array, h: How): Promise<string> {
  const k = known(id)!;
  for (let i = 0; ; i++) {
    const f: [string, string | Blob, string?][] = [['model', models[i]], ['file', file(pcm), 'audio.wav']], fresh = models[i] === 'gpt-transcribe';
    if (id !== 'mistral') f.push(['response_format', 'json']);
    if (h.language) f.push([fresh ? 'languages[]' : 'language', h.language]);
    if (h.words.length) { if (fresh) f.push(...h.words.map((w): [string, string] => ['keywords[]', w])); else if (id === 'mistral') f.push(...h.words.map((w): [string, string] => ['context_bias', w])); else f.push(['prompt', h.words.slice(0, 40).join(', ')]); }
    try { return String((await json({ name: k.name, url: `${k.address}/audio/transcriptions`, headers: { authorization: `Bearer ${h.key}` }, body: form(f), signal: h.signal, wait: 90_000 })).text ?? ''); }
    catch (e) { if (i < models.length - 1 && e instanceof Failure && [400, 404, 422].includes(e.code) && /model/i.test(e.said)) continue; throw e; }
  }
}

// ---- live --------------------------------------------------------------------------------------

interface Heard { /** Replaces what is not sure yet. */ now?: string; /** Sure, and comes after what was sure before. */ sure?: string; /** Everything, sure or not. */ all?: string; ready?: boolean; done?: boolean; error?: string }
interface Live { open(h: How): Promise<WebSocket>; /** After it is open, before any sound. */ hello?(h: How): string; sound(pcm: Uint8Array): string | Uint8Array; end(): (string | Uint8Array)[]; read(j: Json): Heard; /** It waits for a word before it takes sound. */ waits?: boolean; bye?: string; /** Between two pieces of a text. */ glue: string }

const q = (o: Record<string, string>, more: [string, string][] = []): string => { const p = new URLSearchParams(o); for (const [k, v] of more) p.append(k, v); return p.toString(); };
const LIVE: Partial<Record<VoiceId, (h: How) => Live>> = {
  elevenlabs: () => ({
    glue: ' ',
    async open(h) {
      const { token } = await json({ name: 'ElevenLabs', url: `${A.elevenlabs}/v1/single-use-token/realtime_scribe`, method: 'POST', headers: { 'xi-api-key': h.key }, signal: h.signal, wait: 15_000 });
      return new WebSocket(`${A.elevenlabsLive}/v1/speech-to-text/realtime?${q({ model_id: 'scribe_v3_live', audio_format: 'pcm_16000', commit_strategy: 'manual', no_verbatim: 'true', ...(h.language ? { language_code: h.language } : { multilang_mode: 'true' }), token }, h.words.map((w) => ['keyterms', w]))}`);
    },
    sound: (pcm) => JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: base64(pcm), commit: false, sample_rate: 16000 }),
    end: () => [JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: 16000 })],
    read(j) {
      switch (j.message_type) {
        case 'partial_transcript': return { now: j.text ?? '' };
        case 'committed_transcript': return { sure: j.text ?? '', now: '', done: true };
        case 'insufficient_audio_activity': case 'commit_throttled': return { done: true };
        case 'session_started': case 'committed_transcript_with_timestamps': return {};
        default: return j.error || /error|exceeded|limited|unaccepted|invalid/.test(j.message_type ?? '') ? { error: String(j.error ?? j.message_type) } : {};
      }
    },
  }),
  deepgram: () => ({
    glue: ' ',
    open: async (h) => new WebSocket(`${A.deepgramLive}/v1/listen?${q({ model: 'nova-3', language: h.language || 'multi', encoding: 'linear16', sample_rate: '16000', channels: '1', interim_results: 'true', smart_format: 'true', endpointing: '300' }, h.words.map((w) => ['keyterm', w]))}`, ['token', h.key]),
    sound: (pcm) => pcm, end: () => [JSON.stringify({ type: 'CloseStream' })],
    read(j) { if (j.type === 'Results') { const s = j.channel?.alternatives?.[0]?.transcript ?? ''; return j.is_final ? { sure: s, now: '' } : { now: s }; } return j.type === 'Metadata' ? { done: true } : j.type === 'Error' ? { error: String(j.description ?? j.message ?? '') } : {}; },
  }),
  soniox: () => ({
    glue: '',
    open: async (h) => new WebSocket(`${A.sonioxLive}/transcribe-websocket`, ['soniox-api-key', h.key]),
    hello: (h) => JSON.stringify({ model: 'stt-rt-v6', audio_format: 'pcm_s16le', sample_rate: 16000, num_channels: 1, ...(h.language ? { language_hints: [h.language] } : {}), ...(h.words.length ? { context: { terms: h.words } } : {}) }),
    sound: (pcm) => pcm, end: () => [''],
    read(j) {
      if (j.error_code) return { error: String(j.error_message ?? j.error_code) };
      const all = ((j.tokens ?? []) as Json[]).filter((x) => !/^<\w+>$/.test(x.text));
      return { sure: all.filter((x) => x.is_final).map((x) => x.text).join(''), now: all.filter((x) => !x.is_final).map((x) => x.text).join(''), done: j.finished === true };
    },
  }),
  assemblyai: () => {
    const turns = new Map<number, string>();
    return {
      glue: ' ', waits: true, bye: JSON.stringify({ type: 'Terminate' }),
      async open(h) {
        const { token } = await json({ name: 'AssemblyAI', url: `${A.assemblyaiToken}/v1/token`, headers: { authorization: h.key }, json: { product: 'streaming', expires_in_seconds: 60 }, signal: h.signal, wait: 15_000 });
        return new WebSocket(`${A.assemblyaiLive}/v3/ws?${q({ sample_rate: '16000', speech_model: 'assemblyai-stt-3-7-realtime-agent', mode: 'manual', ...(h.language ? { language_codes: JSON.stringify([h.language]) } : {}), ...(h.words.length ? { keyterms_prompt: JSON.stringify(h.words) } : {}), token })}`);
      },
      sound: (pcm) => pcm, end: () => [JSON.stringify({ type: 'ForceEndpoint' }), JSON.stringify({ type: 'Terminate' })],
      read(j) {
        if (j.type === 'Begin') return { ready: true };
        if (j.type === 'Turn') { turns.set(j.turn_order ?? 0, j.transcript ?? ''); return { all: [...turns.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter(Boolean).join(' ') }; }
        return j.type === 'Termination' ? { done: true } : j.type === 'Error' || j.error ? { error: String(j.error ?? '') } : {};
      },
    };
  },
  google: () => ({
    glue: ' ', waits: true,
    open: async (h) => new WebSocket(`${A.googleLive}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?${q({ key: h.key })}`),
    hello: (h) => JSON.stringify({ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, realtimeInputConfig: { automaticActivityDetection: { disabled: true } }, inputAudioTranscription: { languageCodes: h.language ? [h.language] : [], customVocabulary: h.words } } }),
    sound: (pcm) => JSON.stringify({ realtimeInput: { audio: { data: base64(pcm), mimeType: 'audio/pcm;rate=16000' } } }),
    end: () => [JSON.stringify({ realtimeInput: { activityEnd: {} } })],
    read(j) {
      if (j.setupComplete) return { ready: true };
      const c = j.serverContent ?? {}, sure = c.inputTranscription?.text;
      return { ...(c.interimInputTranscription?.text !== undefined ? { now: c.interimInputTranscription.text } : {}), ...(sure !== undefined ? { sure, now: '' } : {}), done: c.turnComplete === true, ...(j.error ? { error: reason(j) } : {}) };
    },
  }),
  openai: () => {
    const items: string[] = [], text = new Map<string, string>(), sure = new Set<string>();
    let sent = 0;
    const all = () => items.map((i) => text.get(i) ?? '').filter(Boolean).join(' '), at = (i: string) => { if (!items.includes(i)) items.push(i); return i; };
    return {
      glue: ' ',
      async open(h) {
        const s = await json({ name: 'OpenAI', url: `${known('openai')!.address}/realtime/client_secrets`, headers: { authorization: `Bearer ${h.key}` }, signal: h.signal, wait: 15_000, json: { expires_after: { anchor: 'created_at', seconds: 600 }, session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-live-transcribe', ...(h.language ? { languages: [h.language] } : {}), ...(h.words.length ? { keywords: h.words } : {}) }, turn_detection: null } } } } });
        return new WebSocket(`${A.openaiLive}/v1/realtime?intent=transcription`, ['realtime', `openai-insecure-api-key.${s.value}`]);
      },
      sound: (pcm) => { sent += pcm.length; return JSON.stringify({ type: 'input_audio_buffer.append', audio: base64(to24k(pcm)) }); },
      end: () => (sent ? [JSON.stringify({ type: 'input_audio_buffer.commit' })] : []),
      read(j) {
        switch (j.type) {
          case 'conversation.item.input_audio_transcription.delta': { const i = at(j.item_id); text.set(i, (text.get(i) ?? '') + (j.delta ?? '')); return { all: all() }; }
          case 'conversation.item.input_audio_transcription.completed': { const i = at(j.item_id); text.set(i, j.transcript ?? ''); sure.add(i); return { all: all(), done: items.every((x) => sure.has(x)) }; }
          case 'conversation.item.input_audio_transcription.failed': case 'error': return { error: reason(j) || 'error' };
          default: return {};
        }
      },
    };
  },
};

// ---- one recording -----------------------------------------------------------------------------

export interface Scribe { readonly name: string; readonly live: boolean; /** Makes the connection. What was heard before is not lost. */ begin(): void; take(pcm: Uint8Array): void; /** `all`: the whole recording, for when the live way broke. */ finish(all: Uint8Array): Promise<string>; whole(all: Uint8Array): Promise<string>; cancel(): void }

/** Sound goes out in pieces of 100 ms; the last one is filled up with silence. */
const PIECE = 3200, tidy = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function scribe(s: Settings, onText: (words: string) => void): Scribe {
  const v = chosenVoice(s);
  if (!v) throw new Failure('key', t('noVoiceKey'));
  const stop = new AbortController(), h: How = { key: keyOf(s, v.id), language: s.voice.language.slice(0, 2), words: fitWords(s.voice.words, v.id === 'groq' ? 40 : 100), signal: stop.signal };
  const live = LIVE[v.id]?.(h);
  const whole = async (all: Uint8Array) => tidy(await WHOLE[v.id](all, { ...h, signal: new AbortController().signal }));
  if (!live) return { name: v.name, live: false, begin() {}, take() {}, finish: async (all) => tidy(await WHOLE[v.id](all, h)), whole, cancel: () => stop.abort() };

  let dropped = false, ws: WebSocket | null = null, open = false, broken = false, ending = false, done = false, sure = '', now = '', held: Uint8Array[] = [], size = 0;
  let wake: () => void = () => {};
  const text = () => tidy(sure && now ? sure + live.glue + now : sure + now);
  const flush = (all = false) => {
    if (!open || !ws || ws.readyState !== 1) return;
    let b = new Uint8Array(size), at = 0;
    for (const p of held) { b.set(p, at); at += p.length; }
    while (b.length >= PIECE) { ws.send(live.sound(b.slice(0, PIECE)) as string); b = b.slice(PIECE); }
    if (all && b.length) { const last = new Uint8Array(PIECE); last.set(b); ws.send(live.sound(last) as string); b = new Uint8Array(0); }
    [held, size] = [b.length ? [b] : [], b.length];
  };
  const start = () => { open = true; if (v.id === 'google') ws!.send(JSON.stringify({ realtimeInput: { activityStart: {} } })); flush(); wake(); };
  let begun = false;
  const begin = () => { if (begun) return; begun = true; void live.open(h).then((s) => {
    if (stop.signal.aborted) { s.close(); return; }
    ws = s;
    s.binaryType = 'arraybuffer';
    s.onopen = () => { if (live.hello) s.send(live.hello(h)); if (!live.waits) start(); };
    s.onmessage = async (e) => {
      let j: Json;
      try { j = JSON.parse(typeof e.data === 'string' ? e.data : e.data instanceof Blob ? await e.data.text() : new TextDecoder().decode(e.data as ArrayBuffer)); } catch { return; }
      const r = live.read(j);
      if (r.ready && !open) start();
      if (r.all !== undefined) [sure, now] = [r.all, ''];
      if (r.sure) sure = sure ? sure + live.glue + r.sure : r.sure;
      if (r.now !== undefined) now = r.now;
      if (r.error) broken = true;
      if (r.done && ending) done = true;
      if (!stop.signal.aborted && (r.all !== undefined || r.sure || r.now !== undefined)) onText(text());
      if (r.error || r.done) wake();
    };
    s.onclose = () => { if (!done) broken = true; wake(); };
    s.onerror = () => { broken = true; wake(); };
  }, () => { broken = true; wake(); }); };

  const close = () => {
    stop.abort();
    try { if (live.bye && ws?.readyState === 1 && !ending) ws.send(live.bye); ws?.close(); } catch { /* it is gone already */ }
  };

  return {
    name: v.name, live: true, whole, begin,
    take(pcm) { held.push(pcm); size += pcm.length; if (!broken) flush(); else [held, size] = [[], 0]; },
    async finish(all) {
      ending = true;
      begin();
      const until = (f: () => boolean, ms: number) => new Promise<void>((ok) => { const timer = setTimeout(ok, ms); wake = () => { if (dropped || f()) { clearTimeout(timer); ok(); } }; wake(); });
      // A connection that is still being made gets a moment.
      await until(() => open || broken, 2500);
      if (open && !broken) {
        flush(true);
        try { for (const m of live.end()) ws!.send(m as string); } catch { broken = true; }
        await until(() => done || broken, 4500);
      }
      if (dropped) return '';
      const said = text(), good = done || (!broken && !!said && !now);
      close();
      if (good) return said;
      try { return await whole(all); } catch (e) { if (said && !(e instanceof Failure && e.kind === 'key')) return said; throw e; }
    },
    cancel() { dropped = true; close(); wake(); },
  };
}

/** Is the key right? Costs nothing: a silence of a tenth of a second, or less. */
export async function checkVoice(id: VoiceId, key: string): Promise<void> {
  const h: How = { key, language: 'en', words: [], signal: AbortSignal.timeout(20_000) }, k = known(id);
  try { if (id === 'elevenlabs') await json({ name: 'ElevenLabs', url: `${A.elevenlabs}/v1/single-use-token/realtime_scribe`, method: 'POST', headers: { 'xi-api-key': key }, signal: h.signal }); else if (k) await models(k, key, h.signal); else await WHOLE[id](new Uint8Array(6400), h); }
  catch (e) { if (e instanceof Failure && (e.kind === 'key' || e.kind === 'blocked' || e.kind === 'network')) throw e.kind === 'blocked' ? new Failure('blocked', t('blocked', { name: voice(id)!.name })) : e; }
}
