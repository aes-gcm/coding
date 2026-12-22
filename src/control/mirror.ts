// A client's copy of a session, built from the messages of its control channel. Pure code without Node, so the
// web page uses it as it is.
import type { ServerMessage, SessionState } from './protocol.js';
import type { ViewItem } from './view.js';

export interface Mirror {
  epoch: string;
  state: SessionState;
  /** Index of items[0] in the whole conversation; earlier ones come from the history request. */
  start: number;
  items: ViewItem[];
}

/**
 * The copy after `m`, or null when `m` does not fit it (a message was missed): connect again for a snapshot.
 * Changed items and lists are new objects, the rest stay the same ones.
 */
export function applyMessage(cur: Mirror | null, m: ServerMessage): Mirror | null {
  switch (m.t) {
    case 'snapshot':
      return { epoch: m.epoch, state: m.state, start: m.start, items: m.items };
    case 'state': {
      if (!cur) return null;
      const state = { ...cur.state } as Record<string, unknown>;
      for (const [k, v] of Object.entries(m.state)) {
        if (v === null) delete state[k];
        else state[k] = v;
      }
      return { ...cur, state: state as unknown as SessionState };
    }
    case 'view': {
      if (!cur || m.epoch !== cur.epoch) return null;
      const items = [...cur.items];
      // What changes is nearly always near the end.
      const at = (id: string) => items.findLastIndex((x) => x.id === id);
      for (const p of m.put ?? []) {
        const i = at(p.id);
        if (i < 0) items.push(p);
        else items[i] = p;
      }
      for (const d of m.deltas ?? []) {
        const i = at(d.id);
        const it = items[i] as { text?: string } | undefined;
        if (!it || typeof it.text !== 'string' || it.text.length !== d.at) return null;
        items[i] = { ...it, text: it.text + d.text } as ViewItem;
      }
      return { ...cur, items };
    }
    default:
      return cur;
  }
}

/** Add earlier items from a history request. */
export function prepend(cur: Mirror, h: { start: number; items: ViewItem[] }): Mirror {
  const have = new Set(cur.items.map((x) => x.id));
  return { ...cur, start: h.start, items: [...h.items.filter((x) => !have.has(x.id)), ...cur.items] };
}
