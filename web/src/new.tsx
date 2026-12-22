// A new session: a message to write, and where and with what it starts.
import { useEffect, useState } from 'preact/hooks';
import type { HostRequests } from '../../src/remote/api.js';
import { app, useApp } from './app.js';
import type { Host } from './host.js';
import { folderName, nicePath } from './logic.js';
import { Composer, type Message } from './composer.js';
import { Opening, Sent, Thread } from './thread.js';
import { Sheet } from './sheet.js';
import { Bar, Choice, Icon, Mark, ModelList } from './ui.js';

/** Open a window and show its session once there is something to show. */
export async function open(h: Host, p: HostRequests['open']['p']): Promise<boolean> {
  const here = app.stack.at(-1)!.key;
  const r = await app.try(h.request('open', p, 90_000));
  if (!r) return false;
  // With its conversation here already, one screen turns into the other without a gap.
  await h.watch(r.sid).catch(() => {});
  for (let i = 0; i < 60 && !h.mirrors.has(r.sid) && h.phase === 'ready'; i++) await new Promise((x) => setTimeout(x, 50));
  // Gone elsewhere in the meantime: it is in the list.
  if (app.stack.at(-1)!.key === here) app.go({ v: 'session', host: h.saved.id, sid: r.sid }, true);
  else h.unwatch(r.sid);
  return true;
}

function Folders({ h, value, onPick, onClose }: { h: Host; value: string; onPick: (p: string) => void; onClose: () => void }) {
  const [at, setAt] = useState<HostRequests['browse']['r'] | null>(null);
  const [loading, setLoading] = useState(false);
  const f = h.folders!;
  const go = async (path: string) => {
    setLoading(true);
    const r = await app.try(h.request('browse', { path }));
    setLoading(false);
    if (r) setAt(r);
  };
  const sep = at?.path.includes('\\') ? '\\' : '/';
  const list = [...new Set([value, ...f.recent, f.home])].filter(Boolean);
  return (
    <Sheet title={at ? 'Choose a folder' : 'Folder'} onClose={onClose} foot={at ? (close) => (
      <><p class="path">{nicePath(at.path, f.home)}</p><button class="btn main" onClick={() => close(() => onPick(at.path))}>Use this folder</button></>
    ) : undefined}>
      {(close) => at ? (
        <div class={`card choices${loading ? ' waiting' : ''}`}>
          {at.parent ? <Choice icon="back" title="Up" onClick={() => go(at.parent!)} /> : <Choice icon="back" title="Recent folders" onClick={() => setAt(null)} />}
          {at.drives?.map((d) => <Choice key={d} icon="folder" title={d} onClick={() => go(d)} />)}
          {at.folders.map((x) => <Choice key={x} icon="folder" title={x} onClick={() => go(at.path.endsWith(sep) ? at.path + x : at.path + sep + x)} />)}
          {!at.folders.length && <p class="none">No folders in here</p>}
        </div>
      ) : <>
        <div class="card choices"><Choice icon="search" title="Browse all folders" disabled={loading} onClick={() => go(value || f.home)} /></div>
        <section class="choices"><h3>Recent</h3><div class="card">
          {list.map((p) => <Choice key={p} icon="folder" title={folderName(p, f.home)} sub={nicePath(p, f.home)} chosen={p === value} onClick={() => close(() => onPick(p))} />)}
        </div></section>
      </>}
    </Sheet>
  );
}

export function NewSession() {
  useApp();
  const h = app.host(app.chosen);
  const [cwd, setCwd] = useState('');
  const [model, setModel] = useState('');
  const [name, setName] = useState('');
  const [sheet, setSheet] = useState<'folder' | 'model' | 'computer' | 'more' | null>(null);
  const [opening, setOpening] = useState<Message | null>(null);
  const ready = h?.phase === 'ready';
  useEffect(() => {
    // The other computer has other folders and models.
    setCwd('');
    setModel('');
  }, [h]);
  useEffect(() => { if (h && ready) void app.try(h.prepare()); }, [h, ready]);
  if (!h) return null;
  const folder = cwd || h.folders?.recent[0] || h.folders?.home || '';
  const ref = model || (h.models?.current ?? h.models?.models[0]?.ref ?? '');
  const start = async (m: Message) => {
    setOpening(m);
    const ok = await open(h, { cwd: folder, text: m.text, images: m.images, ...(model && model !== h.models?.current ? { model } : {}), ...(name.trim() ? { name: name.trim() } : {}) });
    if (!ok) setOpening(null);
    return ok;
  };
  const many = app.hosts.length > 1;
  return (
    <>
      <Bar title="New session" sub={<>on {h.name}{many && !opening && <Icon name="open" size={16} />}</>} {...(many && !opening ? { onTitle: () => setSheet('computer') } : {})}>
        <button class="round" aria-label="More" disabled={!!opening} onClick={() => setSheet('more')}><Icon name="more" /></button>
      </Bar>
      <Thread pin={opening ? 1 : 0} dock={<>
        {!opening && <div class="chips">
          <button class="chip" aria-label="Folder" disabled={!h.folders} onClick={() => setSheet('folder')}><Icon name="folder" size={18} /><span>{folder ? folderName(folder, h.folders?.home) : 'Folder'}</span></button>
          <button class="chip" aria-label="Model" disabled={!h.models} onClick={() => setSheet('model')}><Icon name="model" size={18} /><span>{h.models?.models.find((m) => m.ref === ref)?.name ?? 'Model'}</span></button>
        </div>}
        <Composer h={h} id="new" placeholder="What should it do?" disabled={!ready || !folder || !!opening} onSend={start} />
      </>}>
        {opening ? <>{(opening.text || opening.images.length > 0) && <Sent m={opening} />}<Opening name={h.name} /></>
          : <div class="blank"><Mark size={6} /><p>{ready ? <>Opens in a terminal window<br />on {h.name}</> : `${h.name} is not connected right now`}</p></div>}
      </Thread>
      {sheet === 'folder' && h.folders && <Folders h={h} value={folder} onPick={setCwd} onClose={() => setSheet(null)} />}
      {sheet === 'model' && h.models && <Sheet title="Model" onClose={() => setSheet(null)}>{(close) => <ModelList models={h.models!.models} value={ref} onPick={(r) => close(() => setModel(r))} />}</Sheet>}
      {sheet === 'computer' && <Sheet title="Computer" onClose={() => setSheet(null)}>{(close) => (
        <div class="card choices">{app.hosts.map((x) => <Choice key={x.saved.id} title={x.name} {...(x.phase === 'ready' ? {} : { sub: 'Not connected' })} disabled={x.phase !== 'ready'} chosen={x === h} onClick={() => close(() => app.choose(x.saved.id))} />)}</div>
      )}</Sheet>}
      {sheet === 'more' && <Sheet title="New session" onClose={() => setSheet(null)}>{(close) => <>
        <label class="input">Title<input type="text" value={name} placeholder="Chosen by the agent" enterkeyhint="done" onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && close()} /></label>
        <div class="card"><button class="line" disabled={!ready || !folder} onClick={() => close(() => void start({ text: '', images: [] }))}>Open without a message</button></div>
      </>}</Sheet>}
    </>
  );
}
