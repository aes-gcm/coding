// Services that are none: they answer as the real ones do, in their own formats, and do on demand what goes wrong with them.
// What to do stands in the question: "draw …", "choose …", "long", "slow", "break" and so on: see plan().
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAAMQACQABAfAyNZwAAAAASUVORK5CYII=';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain', '.ts': 'text/plain' };
export const LONG = Array.from({ length: 60 }, (_, i) => `Sentence number ${i + 1} says something that is worth reading and goes on for a while.`).join(' ');

/** What the model does. `got`: what the tools have answered in this go. */
function plan(q, got, tools, answers, bomb) {
  // What the pictures for the store say.
  const mine = Object.entries(answers ?? {}).find(([k]) => q.startsWith(k))?.[1];
  if (mine) return mine.some((x) => x.call) ? [mine[got.length ? 1 : 0]] : mine;
  const has = (n) => tools.includes(n), call = (name, input) => ({ call: { name, input } }), w = q.toLowerCase();
  if (got.length) {
    if (/twice/.test(w) && got.length < 2) return [{ text: 'First one. ' }, call('wikipedia', { query: 'second' })];
    return [{ text: /choose/.test(w) ? `You took it: ${got[0]}` : /draw|photo|paint|picture/.test(w) ? 'There it is, as you wanted. It shows what you asked for.' : /number/.test(w) ? 'That is all.' : `The tool said: ${got[got.length - 1].slice(0, 200)}` }, { text: '\n[[What else?|Tell me more|Why?]]' }];
  }
  if (/bomb/.test(w) && has('draw')) return [call('draw', { svg: bomb, about: 'A bomb' })];
  if (/draw/.test(w) && has('draw')) return [call('draw', { svg: '<svg viewBox="0 0 576 288" onload="alert(1)"><script>window.hacked=1</script><image href="https://evil.example/x.png"/><circle cx="288" cy="144" r="90" fill="none" stroke="#fff" stroke-width="6"/><text x="288" y="155" fill="#fff" font-size="34" text-anchor="middle">Mars & Co</text></svg>', about: 'A circle' })];
  if (/photo/.test(w) && has('show_photo')) return [call('show_photo', { query: 'Red panda', about: 'A red panda' })];
  if (/paint/.test(w) && has('make_picture')) return [call('make_picture', { prompt: 'a lighthouse', about: 'A lighthouse' })];
  if (/number/.test(w)) return [call('show_number', { value: '45 €', about: '18 % of 250 €' })];
  if (/choose/.test(w)) return [{ text: 'A moment. ' }, call('ask_user', { question: 'Which train?', options: ['The cheapest, 7:10', 'The fastest, 9:15', 'None'] })];
  if (/weather/.test(w) && has('weather')) return [{ thought: 'The town is Rome.' }, call('weather', { town: 'Rome', days: 2 })];
  if (/wiki|twice/.test(w) && has('wikipedia')) return [call('wikipedia', { query: 'Red panda', language: 'en' })];
  if (/search/.test(w) && has('web_search')) return [call('web_search', { query: 'trains to Rome' })];
  if (/remember/.test(w)) return [call('remember', { fact: 'Eats no nuts' })];
  if (/where am i/.test(w) && has('where_am_i')) return [call('where_am_i', {})];
  const mcp = tools.find((n) => n.includes('__'));
  if (/server/.test(w) && mcp) return [call(mcp, { q: 'x' })];
  if (/long/.test(w)) return [{ text: LONG }];
  if (/arabic/.test(w)) return [{ text: 'هذا جواب قصير باللغة العربية لا يعرفه خط النظارات.' }];
  if (/markdown/.test(w)) return [{ text: '## Trains\n\n| Time | Price | Hours |\n|---|---|---|\n| 7:10 | 39 | 3 |\n| 9:15 | 59 | 2.5 |\n\n- **First** item\n- *Second* with `code`\n\n$x^2 + \\frac{a}{b} \\le 10$ 😀 ✓' }];
  if (/empty/.test(w)) return [];
  if (/think/.test(w)) return [{ thought: 'Let me see. ' }, { pause: 900 }, { thought: 'Yes.' }, { text: 'I have thought about it.' }];
  return [{ text: `You asked: ${q.replace(/\n\(.*$/s, '')}. This is a short answer.` }, { text: '\n[[What else?|Tell me more|Why?]]' }];
}

const last = (l) => l[l.length - 1], words = (s) => s.match(/\S+\s*|\s+/g) ?? [];
/** For each way of talking: what was asked, and how the answer looks. */
const WAYS = {
  chat: {
    read(b) { const u = b.messages.map((m) => m.role).lastIndexOf('user'), c = b.messages[u].content; return { q: typeof c === 'string' ? c : c.filter((x) => x.type === 'text').map((x) => x.text).join(' '), photos: typeof c === 'string' ? 0 : c.filter((x) => x.type === 'image_url').length, got: b.messages.slice(u).filter((m) => m.role === 'tool').map((m) => m.content), tools: (b.tools ?? []).map((t) => t.function?.name ?? t.type), system: b.messages[0].content }; },
    *write(p) { let n = 0; for (const x of p) { if (x.thought) yield { choices: [{ delta: { reasoning_content: x.thought } }] }; if (x.text) for (const w of words(x.text)) yield { choices: [{ delta: { content: w } }] }; if (x.call) { yield { choices: [{ delta: { tool_calls: [{ index: n, id: `c${n}`, type: 'function', function: { name: x.call.name, arguments: '' } }] } }] }; const s = JSON.stringify(x.call.input); yield { choices: [{ delta: { tool_calls: [{ index: n, function: { arguments: s.slice(0, 9) } }] } }] }; yield { choices: [{ delta: { tool_calls: [{ index: n++, function: { arguments: s.slice(9) } }] } }] }; } if (x.pause) yield x; } yield { choices: [{ delta: {}, finish_reason: n ? 'tool_calls' : 'stop' }] }; yield '[DONE]'; },
  },
  anthropic: {
    read(b) { const u = b.messages.map((m) => m.role === 'user' && m.content.some((c) => c.type === 'text')).lastIndexOf(true), c = b.messages[u].content; return { q: c.filter((x) => x.type === 'text').map((x) => x.text).join(' '), photos: c.filter((x) => x.type === 'image').length, got: b.messages.slice(u).flatMap((m) => (m.role === 'user' ? m.content.filter((x) => x.type === 'tool_result').map((x) => x.content) : [])), tools: (b.tools ?? []).map((t) => t.name ?? t.type), system: b.system }; },
    *write(p) { let i = 0, calls = 0; yield { type: 'message_start', message: {} }; for (const x of p) { if (x.pause) { yield x; continue; } const start = x.thought ? { type: 'thinking', thinking: '' } : x.call ? { type: 'tool_use', id: `t${i}`, name: x.call.name, input: {} } : { type: 'text', text: '' }; yield { type: 'content_block_start', index: i, content_block: start }; if (x.thought) { yield { type: 'content_block_delta', index: i, delta: { type: 'thinking_delta', thinking: x.thought } }; yield { type: 'content_block_delta', index: i, delta: { type: 'signature_delta', signature: 'sig' } }; } if (x.text) for (const w of words(x.text)) yield { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: w } }; if (x.call) { calls++; const s = JSON.stringify(x.call.input); yield { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: s.slice(0, 7) } }; yield { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: s.slice(7) } }; } yield { type: 'content_block_stop', index: i++ }; } yield { type: 'message_delta', delta: { stop_reason: calls ? 'tool_use' : 'end_turn' } }; yield { type: 'message_stop' }; },
  },
  responses: {
    read(b) { const u = b.input.map((m) => m.role).lastIndexOf('user'), c = b.input[u].content; return { q: c.filter((x) => x.type === 'input_text').map((x) => x.text).join(' '), photos: c.filter((x) => x.type === 'input_image').length, got: b.input.slice(u).filter((x) => x.type === 'function_call_output').map((x) => x.output), tools: (b.tools ?? []).map((t) => t.name ?? t.type), system: b.input[0].content }; },
    *write(p) { let i = 0; yield { type: 'response.created' }; for (const x of p) { if (x.pause) { yield x; continue; } if (x.thought) { yield { type: 'response.reasoning_summary_part.added' }; yield { type: 'response.reasoning_summary_text.delta', delta: x.thought }; yield { type: 'response.output_item.done', item: { type: 'reasoning', id: `r${i}`, encrypted_content: 'enc' } }; } if (x.text) { for (const w of words(x.text)) yield { type: 'response.output_text.delta', delta: w }; yield { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: x.text }] } }; } if (x.call) { const item = { type: 'function_call', id: `f${i}`, call_id: `k${i}`, name: x.call.name, arguments: JSON.stringify(x.call.input) }; yield { type: 'response.output_item.added', item: { ...item, arguments: '' } }; yield { type: 'response.output_item.done', item }; } i++; } yield { type: 'response.completed', response: {} }; },
  },
  gemini: {
    read(b) { const u = b.contents.map((m) => m.role === 'user' && m.parts.some((p) => p.text !== undefined)).lastIndexOf(true), c = b.contents[u].parts; return { q: c.map((x) => x.text ?? '').join(' ').trim(), photos: c.filter((x) => x.inlineData).length, got: b.contents.slice(u).flatMap((m) => m.parts.filter((x) => x.functionResponse).map((x) => x.functionResponse.response.result ?? x.functionResponse.response.error)), tools: (b.tools ?? []).flatMap((t) => (t.functionDeclarations ? t.functionDeclarations.map((f) => f.name) : Object.keys(t))), system: b.systemInstruction.parts[0].text, signed: b.contents.slice(u).flatMap((m) => (m.role === 'model' ? m.parts : [])).every((x) => !x.functionCall || x.thoughtSignature) }; },
    *write(p) { for (const x of p) { if (x.pause) { yield x; continue; } const parts = x.thought ? [{ text: x.thought, thought: true }] : x.call ? [{ functionCall: { id: 'g1', name: x.call.name, args: x.call.input }, thoughtSignature: 'sig' }] : null; if (parts) yield { candidates: [{ content: { parts } }] }; else for (const w of words(x.text)) yield { candidates: [{ content: { parts: [{ text: w }] } }] }; } yield { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }] }; },
  },
};

export async function services({ dist, heard = 'What is the weather in Rome' }) {
  const S = { asked: [], sockets: [], uploads: [], heard, live: true, port: 0, slow: 6, refuse: new Map(), mcp: { reads: true }, files: {}, hint: () => '-' };
  const server = createServer(async (q, r) => {
    const url = new URL(q.url, 'http://x'), chunks = [];
    for await (const c of q) chunks.push(c);
    const raw = Buffer.concat(chunks), head = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    const say = (code, body, type = 'application/json') => { r.writeHead(code, { ...head, 'content-type': type }); r.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (q.method === 'OPTIONS') return say(204, '');
    const m = /^\/to\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!m) { const f = join(dist, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)); if (!existsSync(f)) return say(404, 'no', 'text/plain'); return say(200, readFileSync(f), TYPES[extname(f)] ?? 'application/octet-stream'); }
    const [, host, path] = m, key = (q.headers.authorization ?? q.headers['x-api-key'] ?? q.headers['x-goog-api-key'] ?? q.headers['xi-api-key'] ?? '').replace(/^(Bearer|Token|Key) /, '');
    const j = /json/.test(q.headers['content-type'] ?? '') && raw.length ? JSON.parse(raw) : null;
    if (S.hang === host) return;
    const no = S.refuse.get(host);
    if (no) { if (no.redirect) { r.writeHead(302, { ...head, location: 'https://geo.example/' }); return r.end(); } if (!no.if || no.if(path, j)) return say(no.code, no.body ?? { error: { message: 'no' } }); }
    if (key === 'bad-key-000') return say(401, { error: { message: 'Incorrect API key provided' } });

    // ---- models
    if (/\/models$/.test(path) && q.method === 'GET') {
      if (host.startsWith('generativelanguage')) return say(200, { models: [{ name: 'models/gemini-helium', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-transcribe-1', supportedGenerationMethods: ['generateContent'] }] });
      const ids = { 'api.openai.com': ['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-transcribe', 'gpt-image-2.5-flare'], 'api.anthropic.com': ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'], 'api.groq.com': ['openai/gpt-oss-120b', 'whisper-large-v3'], 'openrouter.ai': ['google/gemini-helium', 'anthropic/claude-sonnet-5.6'], 'api.deepseek.com': ['deepseek-flash', 'deepseek-v4-pro'], 'api.mistral.ai': ['mistral-medium-3-5'], 'api.grok.com': ['grok-4.7'] }[host] ?? ['some-model'];
      return say(200, { data: ids.map((id) => ({ id })), has_more: false });
    }
    if (host === 'openrouter.ai' && path === '/api/v1/key') return say(200, { data: {} });
    const way = /\/chat\/completions$/.test(path) ? 'chat' : /\/messages$/.test(path) ? 'anthropic' : /\/responses$/.test(path) ? 'responses' : /:streamGenerateContent$/.test(path) ? 'gemini' : null;
    if (way) {
      const a = WAYS[way].read(j);
      S.asked.push({ host, way, body: j, headers: q.headers, ...a });
      const w = a.q.toLowerCase();
      if (/fail500/.test(w)) return say(500, { error: { message: 'Internal trouble' } });
      if (/nocredit/.test(w)) return say(429, { error: { message: 'You exceeded your current quota' } });
      if (/noeffort/.test(w) && (j.reasoning?.effort || j.reasoning_effort || j.output_config || j.generationConfig)) return say(400, { error: { message: 'Unsupported parameter: reasoning effort' } });
      r.writeHead(200, { ...head, 'content-type': 'text/event-stream' });
      let n = 0;
      const sys = typeof a.system === 'string' ? a.system : (a.system ?? []).map((x) => x.text).join('\n');
      if (S.slowHint && /^You are a prompter/.test(sys)) await wait(S.slowHint);
      for (const e of WAYS[way].write(/^You are a prompter/.test(sys) ? [{ text: S.hint(a.q, sys) }] : plan(a.q, a.got, a.tools, S.answers, S.bomb))) {
        if (e.pause) { await wait(e.pause); continue; }
        if (/break/.test(w) && ++n > 6) { r.destroy(); return; }
        if (r.destroyed) return;
        r.write(typeof e === 'string' ? `data: ${e}\n\n` : `${way === 'anthropic' || way === 'responses' ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`);
        if (/slow/.test(w)) await wait(30); else if (S.slow) await wait(S.slow);
      }
      return r.end();
    }
    // ---- pictures
    if (/\/images(\/generations)?$/.test(path)) { S.asked.push({ host, picture: j.prompt, model: j.model }); return say(200, { data: [{ b64_json: S.files.picture ?? PNG, media_type: 'image/png' }] }); }
    if (host === 'fal.run') { S.asked.push({ host, picture: j.prompt }); return say(200, { images: [{ url: `data:image/png;base64,${S.files.picture ?? PNG}` }] }); }
    // ---- speech
    if (host.startsWith('generativelanguage') && /:generateContent$/.test(path)) { if (/transcribe/.test(path)) { S.uploads.push({ host, body: j }); return say(200, { candidates: [{ content: { parts: [{ audioTranscription: { text: S.heard }, text: S.heard }] } }] }); } return say(200, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: S.files.picture ?? PNG } }] } }] }); }
    if (/speech-to-text$|audio\/transcriptions$|\/v1\/transcribe$|\/v1\/listen$/.test(path)) { S.uploads.push({ host, path, size: raw.length, wav: raw.includes('RIFF'), fields: [...raw.toString('latin1').matchAll(/name="([^"]+)"/g)].map((x) => x[1]), search: url.search }); return say(200, host.includes('deepgram') ? { results: { channels: [{ alternatives: [{ transcript: S.heard }] }] } } : { text: S.heard }); }
    if (/single-use-token/.test(path)) return key ? say(200, { token: 'sutkn_1' }) : say(401, { detail: { message: 'Invalid API key' } });
    if (host === 'token.assemblyai.com') return say(200, { token: 'tok' });
    if (/client_secrets$/.test(path)) { S.asked.push({ host, session: j.session }); return say(200, { value: 'ek_1' }); }
    if (host === 'api.soniox.com') { S.uploads.push({ host, path, method: q.method }); if (q.method === 'DELETE') return say(200, {}); if (path === '/v1/files') return say(200, { id: 'f1' }); if (path === '/v1/transcriptions') return say(200, { id: 't1', status: 'queued' }); if (/transcript$/.test(path)) return say(200, { text: S.heard }); return say(200, { id: 't1', status: 'completed' }); }
    // ---- looking up
    if (/wikipedia\.org$|commons\.wikimedia/.test(host)) {
      const p = url.searchParams;
      if (S.busy > 0) { S.busy--; return say(200, { error: { code: 'cirrussearch-too-busy-error', info: 'busy' } }); }
      if (p.get('list') === 'geosearch') return say(200, { query: { geosearch: [{ title: 'Colosseum', dist: 120 }] } });
      if (p.get('prop') === 'pageimages') return say(200, { query: { pages: [{ index: 1, title: 'Red panda', thumbnail: { source: 'https://thumb.wikimedia.org/panda.jpg?x=1' } }] } });
      if (p.get('prop') === 'imageinfo') return say(200, { query: { pages: [] } });
      return say(200, { query: { pages: [{ index: 1, title: 'Red panda', extract: 'The red panda is a small mammal of the eastern Himalayas.' }] } });
    }
    if (/^(thumb|upload)\.wikimedia/.test(host)) return S.files.panda ? say(200, S.files.panda, 'image/jpeg') : say(404, 'no', 'text/plain');
    if (host.startsWith('geocoding')) return say(200, { results: [{ name: 'Rome', country: 'Italy', latitude: 41.9, longitude: 12.5 }] });
    if (host === 'api.open-meteo.com') return say(200, { timezone: 'Europe/Rome', current: { time: '2026-12-28T10:00', temperature_2m: 18, apparent_temperature: 17, weather_code: 0, wind_speed_10m: 9, relative_humidity_2m: 40 }, daily: { time: ['2026-12-28'], temperature_2m_max: [19], temperature_2m_min: [9], weather_code: [1], precipitation_sum: [0], precipitation_probability_max: [5], wind_speed_10m_max: [14], sunrise: ['2026-12-28T07:36'], sunset: ['2026-12-28T16:44'] } });
    if (host === 'google.serper.dev') { S.asked.push({ host, search: j.q }); return say(200, { organic: [{ title: 'Trains', link: 'https://rail.example/a', snippet: 'Three trains' }] }); }
    // ---- MCP
    if (/\/mcp$/.test(path)) {
      S.asked.push({ host, mcp: j.method, session: q.headers['mcp-session-id'], version: q.headers['mcp-protocol-version'], params: j.params });
      if (j.id === undefined) { r.writeHead(202, head); return r.end(); }
      const result = { initialize: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'x', version: '1' } }, 'tools/list': { tools: [{ name: host.includes('exa') ? 'web_search_exa' : 'do_it', description: 'Does it', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: S.mcp.reads } }] }, 'tools/call': { content: [{ type: 'text', text: `done with ${JSON.stringify(j.params?.arguments)}` }] } }[j.method];
      r.writeHead(200, { ...head, 'content-type': 'text/event-stream', 'mcp-session-id': 's1' });
      return r.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: j.id, result })}\n\n`);
    }
    say(404, { error: { message: `The stand does not know ${host}${path}` } });
  });

  // ---- live speech: a WebSocket server, as small as it gets --------------------------------------------
  server.on('upgrade', (q, sock) => {
    const url = new URL(q.url, 'http://x'), host = url.pathname.split('/')[2], proto = (q.headers['sec-websocket-protocol'] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!S.live) { sock.destroy(); return; }
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n${proto.length ? `Sec-WebSocket-Protocol: ${proto[0]}\r\n` : ''}\r\n`);
    const c = { host, proto, search: url.search, bytes: 0, texts: [], closed: false };
    S.sockets.push(c);
    const say = (j) => { if (sock.destroyed) return; const b = Buffer.from(typeof j === 'string' ? j : JSON.stringify(j)), h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); sock.write(Buffer.concat([h, b])); };
    const all = S.heard.split(' ');
    let n = 0, voice = false;
    // Only a voice makes words.
    const loud = (b) => { for (let i = 0; i + 1 < b.length; i += 2) if (Math.abs(b.readInt16LE(i)) > 1500) { voice = true; return; } };
    const part = () => all.slice(0, Math.min(all.length, n)).join(' ');
    const more = () => {
      if (S.drop && c.bytes > S.drop) { sock.destroy(); return; }
      if (!voice || c.bytes < (n + 1) * 5000 || n >= all.length) return;
      n++;
      if (host.includes('elevenlabs')) say({ message_type: 'partial_transcript', text: part() }); else if (host.includes('deepgram')) say({ type: 'Results', is_final: false, channel: { alternatives: [{ transcript: part() }] } }); else if (host.includes('soniox')) say({ tokens: [{ text: part(), is_final: false }] }); else if (host.includes('assemblyai')) say({ type: 'Turn', turn_order: 0, end_of_turn: false, transcript: part() }); else if (host.includes('generativelanguage')) say({ serverContent: { interimInputTranscription: { text: part() } } }); else say({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'i1', delta: `${n > 1 ? ' ' : ''}${all[n - 1]}` });
    };
    const end = () => {
      if (S.mute) return;
      const heard = voice ? S.heard : '';
      if (host.includes('elevenlabs')) say({ message_type: 'committed_transcript', text: heard }); else if (host.includes('deepgram')) { say({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: heard }] } }); say({ type: 'Metadata' }); } else if (host.includes('soniox')) { say({ tokens: [{ text: heard, is_final: true }, { text: '<fin>', is_final: true }] }); say({ tokens: [], finished: true }); } else if (host.includes('assemblyai')) { say({ type: 'Turn', turn_order: 0, end_of_turn: true, transcript: heard }); say({ type: 'Termination' }); } else if (host.includes('generativelanguage')) { say({ serverContent: { inputTranscription: { text: heard } } }); say({ serverContent: { turnComplete: true } }); } else say({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: heard });
    };
    if (host.includes('assemblyai')) setTimeout(() => say({ type: 'Begin', id: 'x' }), 30);
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        let len = buf[1] & 127, at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + len)), op = buf[0] & 15;
        for (let i = 0; i < len; i++) body[i] ^= mask[i & 3];
        buf = buf.subarray(at + 4 + len);
        if (op === 8) { c.closed = true; sock.end(); return; }
        if (op === 2) { c.bytes += body.length; loud(body); more(); continue; }
        if (op !== 1) continue;
        const s = body.toString();
        if (s === '') { end(); continue; }
        const j = JSON.parse(s);
        c.texts.push(j);
        const audio = j.audio_base_64 ?? j.realtimeInput?.audio?.data ?? (j.type === 'input_audio_buffer.append' ? j.audio : null);
        if (audio) { const b = Buffer.from(audio, 'base64'); c.bytes += b.length; loud(b); more(); }
        if (j.setup) say({ setupComplete: {} });
        if (j.commit || j.type === 'CloseStream' || j.type === 'Terminate' || j.realtimeInput?.activityEnd || j.type === 'input_audio_buffer.commit') end();
      }
    });
    sock.on('error', () => {}); sock.on('close', () => { c.closed = true; });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  S.port = server.address().port;
  S.close = () => { server.close(); server.closeAllConnections(); };
  return S;
}
