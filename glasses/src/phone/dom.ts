// The page of the phone, without a library. A screen says how it should look; what is there already is changed to that, so that
// nothing blinks, no field loses its cursor, and a list stays where it was scrolled to.

type Child = Node | string | null | undefined | false | Child[];
type Handler = (e: Event) => void;
export interface Props { [name: string]: unknown; class?: string; key?: string; onclick?: () => void }
type Kept = HTMLElement & { on_?: Record<string, Handler>; value_?: string; made_?: (e: HTMLElement) => void };

const SVG = 'http://www.w3.org/2000/svg';

function add(e: Element, children: Child[]): void {
  for (const c of children) if (Array.isArray(c)) add(e, c); else if (c !== null && c !== undefined && c !== false) e.append(c);
}

export function h(tag: string, props: Props | null, ...children: Child[]): HTMLElement {
  const e = document.createElement(tag) as Kept;
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) (e.on_ ??= {})[k.slice(2)] = v as Handler;
    else if (k === 'made') e.made_ = v as (e: HTMLElement) => void;
    else if (k === 'value') { e.value_ = String(v); (e as HTMLInputElement).value = String(v); }
    else e.setAttribute(k === 'key' ? 'data-key' : k, v === true ? '' : String(v));
  }
  add(e, children);
  return e;
}

/** An icon: lines on a field of 24, in the colour of the text. */
export function icon(path: string, size = 22): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg'), p = document.createElementNS(SVG, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, String(v));
  p.setAttribute('d', path);
  s.append(p);
  return s;
}

const keyOf = (n: Node): string | null => (n instanceof HTMLElement ? n.getAttribute('data-key') : null);
const alike = (a: Node, b: Node): boolean => a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);

function become(a: Node, b: Node): void {
  if (a.nodeType === 3) { if (a.textContent !== b.textContent) a.textContent = b.textContent; return; }
  if (!(a instanceof Element) || !(b instanceof Element)) return;
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && name !== 'style') a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  const x = a as Kept, y = b as Kept;
  x.on_ = y.on_;
  // What a person is typing is theirs, unless the program has changed it meanwhile.
  if (y.value_ !== undefined && y.value_ !== x.value_) { x.value_ = y.value_; const f = a as HTMLInputElement; if (f.value !== y.value_) f.value = y.value_; }
  if (a.hasAttribute('data-own')) return;
  children(a, [...b.childNodes]);
}

function children(e: Element, next: Node[]): void {
  let at: ChildNode | null = e.firstChild;
  const byKey = new Map<string, ChildNode>();
  for (const c of e.childNodes) { const k = keyOf(c); if (k) byKey.set(k, c); }
  for (const n of next) {
    const k = keyOf(n), old = k ? byKey.get(k) : at && !keyOf(at) ? at : null;
    if (old && alike(old, n)) { if (old === at) at = at.nextSibling; else e.insertBefore(old, at); become(old, n); }
    else { e.insertBefore(n, at); made(n); }
  }
  while (at) { const gone = at; at = at.nextSibling; gone.remove(); }
}

function made(n: Node): void { if (n instanceof HTMLElement) { (n as Kept).made_?.(n); for (const c of n.children) made(c); } }

export const render = (into: Element, ...next: Child[]): void => { const f = document.createElement('div'); add(f, next); children(into, [...f.childNodes]); };

/** One listener for all: handlers are found from where something happened, upwards. */
export function listen(root: Element): void {
  for (const type of ['click', 'input', 'change', 'keydown', 'submit', 'focusin', 'pointerdown', 'pointerup', 'pointercancel', 'contextmenu'])
    root.addEventListener(type, (ev) => {
      for (let e = ev.target as Element | null; e && e !== root.parentElement; e = e.parentElement) {
        const f = (e as Kept).on_?.[type];
        if (f && !(e as HTMLButtonElement).disabled) { f(ev); return; }
      }
    });
}
