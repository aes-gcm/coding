// The word lists, each loaded when it is needed.
import { Dictionary } from './board.ts';

const LISTS = import.meta.glob<string>('./words/*.txt', { query: '?raw', import: 'default' });
const loaded = new Map<string, Promise<Dictionary>>();
export function dictionary(l: string): Promise<Dictionary> {
  const id = LISTS[`./words/${l}.txt`] ? l : 'en';
  let d = loaded.get(id);
  if (!d) loaded.set(id, (d = LISTS[`./words/${id}.txt`]().then((s) => new Dictionary(id, s))));
  return d;
}
