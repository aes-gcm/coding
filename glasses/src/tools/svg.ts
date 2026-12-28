// A drawing by a model: SVG, taken as data from a stranger. Only shapes, text and paint are let through; nothing that runs, and
// nothing that loads. It is then shown as a picture and never becomes a part of the page.

const SHAPES = new Set(['svg', 'g', 'defs', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan', 'textPath', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'marker', 'title', 'desc']);
/** What repeats other parts, used inside of itself, makes a billion shapes of a hundred: no <use>, no <pattern>, and none in another. */
const AGAIN = 'marker, clipPath, mask', REPEATS = new Set(['marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask']);
const NAMES = new Set(('id class x y x1 y1 x2 y2 cx cy r rx ry fx fy d points width height viewBox preserveAspectRatio transform fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit opacity color ' +
  'font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline baseline-shift letter-spacing word-spacing dx dy rotate textLength lengthAdjust startOffset offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits ' +
  'marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient vector-effect paint-order style href display visibility').split(' '));
const STYLE = /^(fill|stroke|opacity|color|font|text-|stop|dominant|letter|word|paint|clip-rule|visibility|display)/;

const badValue = (v: string): boolean => /url\(\s*['"]?(?!['"]?#)|javascript:|data:|https?:|\/\/|@import|expression\(|\\/i.test(v);

/** The cleaned drawing, or null when it is none. */
export function cleanSvg(source: string): string | null {
  const from = source.indexOf('<svg'), to = source.lastIndexOf('</svg>');
  if (from < 0 || to < 0 || source.length > 200_000) return null;
  const x = new DOMParser().parseFromString(fix(source.slice(from, to + 6)), 'image/svg+xml'), root = x.documentElement;
  if (root.localName !== 'svg' || x.getElementsByTagName('parsererror').length) return null;
  let n = 0;
  const go = (e: Element) => {
    if (++n > 4000) { e.remove(); return; }
    for (const c of [...e.childNodes]) if (c.nodeType === 1) { if (SHAPES.has((c as Element).localName)) go(c as Element); else c.remove(); } else if (c.nodeType !== 3) c.remove();
    for (const a of [...e.attributes]) {
      if (a.name === 'xmlns' || a.name === 'xmlns:xlink') continue;
      const name = a.localName;
      if (name === 'href') { if (!/^#[\w-]+$/.test(a.value)) e.removeAttributeNode(a); }
      else if (!NAMES.has(name) || badValue(a.value) || (REPEATS.has(name) && e.closest(AGAIN))) e.removeAttributeNode(a);
      else if (name === 'style') e.setAttribute('style', a.value.split(';').filter((s) => STYLE.test(s.trim())).join(';'));
    }
  };
  go(root);
  const w = parseFloat(root.getAttribute('width') ?? ''), h = parseFloat(root.getAttribute('height') ?? '');
  if (!root.getAttribute('viewBox')) root.setAttribute('viewBox', `0 0 ${w > 0 ? w : 576} ${h > 0 ? h : 288}`);
  const box = root.getAttribute('viewBox')!.trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || !(box[2] > 0 && box[3] > 0)) return null;
  const k = Math.min(1152 / box[2], 576 / box[3]);
  root.setAttribute('width', String(Math.round(box[2] * k)));
  root.setAttribute('height', String(Math.round(box[3] * k)));
  if (!root.getAttribute('font-family')) root.setAttribute('font-family', 'system-ui, sans-serif');
  return new XMLSerializer().serializeToString(root);
}
/** What models get wrong most often: a missing namespace, a bare "&". */
const fix = (s: string): string => (/<svg[^>]*\sxmlns=/.test(s) ? s : s.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')).replace(/&(?!#?\w+;)/g, '&amp;').replace(/&(?!amp;|lt;|gt;|quot;|apos;|#)\w+;/g, ' ');
