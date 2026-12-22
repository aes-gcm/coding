// The field to write in, with photos and with the voice. Drafts are kept per chat while the page is open.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { WireImage } from '../../src/control/protocol.js';
import { app } from './app.js';
import type { Host } from './host.js';
import { joined } from './logic.js';
import { Icon, Spinner } from './ui.js';
import { Dictation, NotAllowed } from './voice.js';

const MAX_SIDE = 1568;

/** Photos are made smaller on the phone: the model sees no more, and they send faster. */
async function shrink(f: File): Promise<WireImage> {
  const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const url = c.toDataURL('image/jpeg', 0.85);
  return { mediaType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1), name: f.name.slice(0, 100) };
}

const drafts = new Map<string, { text: string; images: WireImage[] }>();
/** Put a text before what is written already, or go on with it at its end. */
export const setDraft = (id: string, text: string, atEnd = false): void => {
  const d = drafts.get(id);
  drafts.set(id, { text: atEnd ? joined(d?.text ?? '', text) : [text, d?.text].filter(Boolean).join('\n'), images: d?.images ?? [] });
};

export interface Message {
  text: string;
  images: WireImage[];
}

/** Longer than a tap: the finger stays while its owner talks. */
const HOLD_MS = 450;

/**
 * Talking instead of typing. A tap on the button begins, another ends; or it is held for as long as one talks. What is
 * said shows at the end of the draft at once, and belongs to it when it has ended.
 */
function useVoice(h: Host, id: string, draw: () => void) {
  const now = useRef({ talk: null as Dictation | null, ending: null as Promise<boolean> | null, began: 0, mine: false, down: false, refused: false, up: 0 }).current;
  const button = useRef<HTMLButtonElement>(null);
  const begin = async (tapped: boolean) => {
    if (now.talk) return;
    const talk = new Dictation([h, ...app.ready.filter((x) => x !== h)], {
      change: draw,
      level: (l) => button.current?.style.setProperty('--level', l.toFixed(2)),
      end: () => void end(),
    });
    now.talk = talk;
    now.refused = false;
    draw();
    try {
      await talk.start();
    } catch (e) {
      if (now.talk !== talk) return;
      now.talk = null;
      // Some browsers refuse as long as the finger is down: tried again when it goes.
      if (e instanceof NotAllowed && !tapped && now.down) now.refused = true;
      else app.say((e as Error).message);
      draw();
    }
  };
  /** Stop, and put what was said into the draft. False: not all of it could be written down. */
  const end = (): Promise<boolean> => (now.ending ??= (async () => {
    const { talk } = now;
    if (!talk) return true;
    let said: string;
    let whole = true;
    try {
      said = await talk.finish();
    } catch (e) {
      said = talk.text;
      whole = false;
      app.say((e as Error).message);
    }
    if (now.talk !== talk) return false;
    now.talk = null;
    if (said && h.known) setDraft(id, said, true);
    draw();
    return whole;
  })().finally(() => (now.ending = null)));
  const cancel = () => {
    now.talk?.cancel();
    now.talk = null;
    draw();
  };
  useEffect(() => {
    // iOS gives no sound to a page that is not on the screen.
    const hidden = () => document.visibilityState === 'hidden' && void end();
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      // Locked: nothing is kept. Gone elsewhere: it is in the draft when its owner comes back.
      if (h.known) void end();
      else now.talk?.cancel();
    };
  }, []);
  return {
    talk: now.talk,
    end,
    cancel,
    button: {
      ref: button,
      onPointerDown: (e: PointerEvent & { currentTarget: HTMLElement }) => {
        // The keyboard stays as it is, there or not.
        e.preventDefault();
        if (e.button || e.currentTarget.matches(':disabled')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        now.mine = !now.talk;
        now.down = true;
        now.began = Date.now();
        if (now.mine) void begin(false);
      },
      // Not the click: iOS makes none of a finger that stayed.
      onPointerUp: () => {
        if (!now.down) return;
        now.down = false;
        now.up = Date.now();
        now.talk?.wake();
        if (now.refused) void begin(true);
        else if (!now.mine) void end();
        // Held over the question whether the microphone may be used: it goes on as after a tap.
        else if (now.up - now.began >= HOLD_MS && now.talk?.state === 'listening') void end();
      },
      onPointerCancel: () => (now.down = false),
      // The keyboard and screen readers.
      onClick: () => {
        if (Date.now() - now.up < 700) return;
        void (now.talk ? end() : begin(true));
      },
      onContextMenu: (e: Event) => e.preventDefault(),
    },
  };
}

/** `onSend` gets the message at once; when it answers false, the message comes back into the field. */
export function Composer({ h, id, placeholder, busy, disabled, photos = true, onSend, onStop }: { h: Host; id: string; placeholder: string; busy?: boolean; disabled?: boolean; photos?: boolean; onSend: (m: Message) => Promise<boolean>; onStop?: () => void }) {
  const [, draw] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const voice = useVoice(h, id, () => draw((n) => n + 1));
  const { talk } = voice;
  const d = drafts.get(id) ?? { text: '', images: [] };
  const text = talk ? joined(d.text, talk.text) : d.text;
  const set = (x: Partial<typeof d>) => {
    drafts.set(id, { ...d, ...x });
    draw((n) => n + 1);
  };
  useLayoutEffect(() => {
    const a = area.current!;
    a.style.height = 'auto';
    a.style.height = `${Math.min(a.scrollHeight, 168)}px`;
    // The words that are being said are the ones to see.
    if (talk) a.scrollTop = a.scrollHeight;
  }, [text, id]);
  const empty = !talk && !d.text.trim() && !d.images.length;
  const [closing, setClosing] = useState(false);
  const send = async () => {
    if (empty || disabled || closing) return;
    if (talk) {
      setClosing(true);
      const whole = await voice.end();
      setClosing(false);
      if (!whole) return;
    }
    const d = drafts.get(id) ?? { text: '', images: [] };
    if (!d.text.trim() && !d.images.length) return;
    const sent = { text: d.text.trim(), images: d.images };
    drafts.delete(id);
    draw((n) => n + 1);
    if (await onSend(sent)) return;
    const now = drafts.get(id);
    drafts.set(id, { text: [sent.text, now?.text].filter(Boolean).join('\n'), images: [...sent.images, ...(now?.images ?? [])] });
    draw((n) => n + 1);
  };
  return (
    <div class="composer">
      {d.images.length > 0 && (
        <div class="thumbs">
          {d.images.map((x, i) => (
            <button key={i} aria-label="Remove the photo" onClick={() => set({ images: d.images.filter((_, j) => j !== i) })}><img alt="" src={`data:${x.mediaType};base64,${x.data}`} /><Icon name="close" size={18} /></button>
          ))}
        </div>
      )}
      <div class="field">
        {talk && <button class="tool-btn" aria-label="Discard what was said" onPointerDown={(e) => e.preventDefault()} onClick={voice.cancel}><Icon name="close" /></button>}
        {photos && !talk && <>
          <button class="tool-btn" aria-label="Add photos" disabled={disabled} onClick={() => file.current!.click()}><Icon name="plus" /></button>
          <input ref={file} type="file" accept="image/*" multiple hidden onChange={async (e) => {
            const files = [...(e.currentTarget.files ?? [])].slice(0, 10 - d.images.length);
            e.currentTarget.value = '';
            const images = await app.try(Promise.all(files.map(shrink)));
            if (images) set({ images: [...(drafts.get(id)?.images ?? []), ...images], text: drafts.get(id)?.text ?? '' });
          }} />
        </>}
        <textarea ref={area} rows={1} value={text} readOnly={!!talk} placeholder={!talk ? placeholder : talk.state === 'starting' ? 'One moment' : talk.state === 'listening' ? 'Listening' : 'Writing it down'} aria-label={placeholder} onInput={(e) => set({ text: e.currentTarget.value })}
          onKeyDown={(e) => {
            // A keyboard on a computer: Enter sends. On the phone's keyboard it starts a new line.
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
              e.preventDefault();
              void send();
            }
          }} />
        <button {...voice.button} class={`tool-btn mic${talk ? ` ${talk.state}` : ''}`} aria-label={talk ? 'Stop talking' : 'Talk'} aria-pressed={!!talk} disabled={disabled && !talk}>
          {talk && talk.state !== 'listening' ? <Spinner size={20} /> : <Icon name="mic" />}
        </button>
        {busy && empty && onStop ? (
          <button class="send stop" aria-label="Stop" onClick={onStop}><span /></button>
        ) : (
          // Without taking the focus: the keyboard stays, and nothing jumps.
          <button class="send" aria-label="Send" disabled={empty || disabled || closing} onPointerDown={(e) => e.preventDefault()} onClick={send}><Icon name="up" size={22} /></button>
        )}
      </div>
    </div>
  );
}
