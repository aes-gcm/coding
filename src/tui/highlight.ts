// Syntax highlighting: highlight.js core with a curated language set, converted to ANSI through
// theme.syntax. Output lines are self-contained (no style spans a newline), so callers can split,
// wrap or truncate them per line without leaking colors.
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import lua from 'highlight.js/lib/languages/lua';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { bold, italic, theme, type Theme } from './ansi.js';

// A private instance, so nobody else's configure()/registerLanguage() can change our output.
const hl = hljs.newInstance();
for (const [name, def] of Object.entries({
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, lua, makefile,
  markdown, php, plaintext, python, ruby, rust, scss, shell, sql, swift, typescript, xml, yaml,
})) {
  hl.registerLanguage(name, def);
}

/** A style for one highlighted run: a theme.syntax key, or one of a few extras. */
export type StyleKey = keyof Theme['syntax'] | 'add' | 'del' | 'bold' | 'italic';
/** One styled run of a highlighted line. An absent `k` means the default foreground. */
export interface HlSeg {
  t: string;
  k?: StyleKey;
}

// highlight.js scope → palette entry. Scopes with modifiers ("title.class_") are looked up with
// their first modifier first, then bare. Unlisted scopes inherit the enclosing span's style.
const SCOPES: Record<string, StyleKey> = {
  keyword: 'keyword',
  built_in: 'builtin',
  type: 'type',
  literal: 'number',
  number: 'number',
  operator: 'operator',
  punctuation: 'punctuation',
  property: 'variable',
  regexp: 'operator',
  string: 'string',
  subst: 'variable',
  char: 'operator',
  symbol: 'number',
  class: 'type',
  title: 'function',
  'title.class_': 'type',
  'title.function_': 'function',
  function: 'function',
  comment: 'comment',
  doctag: 'keyword',
  quote: 'comment',
  meta: 'meta',
  'meta.keyword_': 'keyword',
  'meta.string_': 'string',
  'meta.prompt_': 'punctuation',
  tag: 'punctuation',
  name: 'tag',
  attr: 'attr',
  attribute: 'attr',
  'selector-tag': 'tag',
  'selector-id': 'function',
  'selector-class': 'function',
  'selector-attr': 'attr',
  'selector-pseudo': 'keyword',
  variable: 'variable',
  'variable.language_': 'builtin',
  'variable.constant_': 'number',
  'template-variable': 'variable',
  'template-tag': 'keyword',
  section: 'function',
  bullet: 'operator',
  code: 'string',
  link: 'string',
  emphasis: 'italic',
  strong: 'bold',
  addition: 'add',
  deletion: 'del',
};

const scopeMemo = new Map<string, StyleKey | null>();
function scopeStyle(cls: string): StyleKey | undefined {
  let k = scopeMemo.get(cls);
  if (k === undefined) {
    const parts = cls.split(' ');
    const scope = parts[0].startsWith('hljs-') ? parts[0].slice(5) : parts[0];
    k = (parts.length > 1 ? SCOPES[`${scope}.${parts[1]}`] : undefined) ?? SCOPES[scope] ?? null;
    scopeMemo.set(cls, k);
  }
  return k ?? undefined;
}

// Language names LLMs and editors use that highlight.js does not know by itself.
const EXTRA_ALIASES: Record<string, string> = {
  node: 'javascript',
  nodejs: 'javascript',
  es6: 'javascript',
  javascriptreact: 'javascript',
  typescriptreact: 'typescript',
  deno: 'typescript',
  py3: 'python',
  python3: 'python',
  python2: 'python',
  pyi: 'python',
  shellscript: 'bash',
  'shell-script': 'bash',
  fish: 'bash',
  ksh: 'bash',
  dash: 'bash',
  terminal: 'shell',
  'shell-session': 'shell',
  'sh-session': 'shell',
  vue: 'xml',
  svelte: 'xml',
  astro: 'xml',
  htm: 'xml',
  xaml: 'xml',
  sass: 'scss',
  less: 'scss',
  postcss: 'css',
  jsonl: 'json',
  ndjson: 'json',
  geojson: 'json',
  jsonld: 'json',
  env: 'ini',
  dotenv: 'ini',
  properties: 'ini',
  cfg: 'ini',
  editorconfig: 'ini',
  gitconfig: 'ini',
  containerfile: 'dockerfile',
  mdx: 'markdown',
  udiff: 'diff',
  mysql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  psql: 'sql',
  pgsql: 'sql',
  plsql: 'sql',
  sqlite: 'sql',
  tsql: 'sql',
  mssql: 'sql',
  rake: 'ruby',
  plain: 'plaintext',
  none: 'plaintext',
  nohighlight: 'plaintext',
  output: 'plaintext',
  log: 'plaintext',
  ascii: 'plaintext',
  tree: 'plaintext',
};

const EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyw: 'python', pyi: 'python',
  sh: 'bash', bash: 'bash', zsh: 'bash', ksh: 'bash', fish: 'bash', command: 'bash',
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json', ndjson: 'json', geojson: 'json', webmanifest: 'json', ipynb: 'json',
  yaml: 'yaml', yml: 'yaml',
  ini: 'ini', cfg: 'ini', toml: 'ini', properties: 'ini', env: 'ini', editorconfig: 'ini', service: 'ini', desktop: 'ini',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', 'c++': 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'cpp',
  cs: 'csharp', csx: 'csharp',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby', ru: 'ruby',
  php: 'php', sql: 'sql',
  xml: 'xml', html: 'xml', htm: 'xml', xhtml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', plist: 'xml',
  xsd: 'xml', xsl: 'xml', xslt: 'xml', csproj: 'xml', vcxproj: 'xml', xaml: 'xml', resx: 'xml', rss: 'xml', atom: 'xml',
  css: 'css', scss: 'scss', sass: 'scss', less: 'scss',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  diff: 'diff', patch: 'diff',
  dockerfile: 'dockerfile', containerfile: 'dockerfile',
  mk: 'makefile', mak: 'makefile',
  lua: 'lua',
  txt: 'plaintext', text: 'plaintext', log: 'plaintext',
};

const BASENAMES: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  vagrantfile: 'ruby',
  brewfile: 'ruby',
  '.bashrc': 'bash',
  '.bash_profile': 'bash',
  '.bash_aliases': 'bash',
  '.zshrc': 'bash',
  '.zprofile': 'bash',
  '.zshenv': 'bash',
  '.profile': 'bash',
  '.env': 'ini',
  '.gitconfig': 'ini',
  '.gitmodules': 'ini',
  '.editorconfig': 'ini',
  '.npmrc': 'ini',
  pipfile: 'ini',
  'cargo.lock': 'ini',
  'poetry.lock': 'ini',
  '.babelrc': 'json',
  '.eslintrc': 'json',
  '.prettierrc': 'json',
};

/** Language for a file path ('src/a.tsx' → 'typescript'), or undefined when unknown. */
export function languageFromPath(path: string): string | undefined {
  const base = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (!base) return undefined;
  const named = BASENAMES[base];
  if (named) return named;
  if (base.startsWith('dockerfile.')) return 'dockerfile';
  if (base.startsWith('.env.')) return 'ini';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? EXT[base.slice(dot + 1)] : undefined;
}

const langMemo = new Map<string, string | null>();
/**
 * Resolve a fence info string or language name ("ts", "TypeScript", "py title=x", "src/a.go") to a
 * registered highlight.js language, or undefined when it is not one of ours.
 */
export function resolveLanguage(lang: string | undefined): string | undefined {
  if (!lang) return undefined;
  let r = langMemo.get(lang);
  if (r === undefined) {
    r = null;
    // First word of the info string, minus decorations like "{.python}" or "language-".
    let l = lang.trim().split(/[\s,{}]+/).find(Boolean)?.toLowerCase() ?? '';
    l = l.replace(/^language-/, '').replace(/^\./, '');
    const head = l.split(':')[0];
    for (const cand of head && head !== l ? [l, head] : [l]) {
      if (!cand) continue;
      if (hl.getLanguage(cand)) r = cand;
      else if (EXTRA_ALIASES[cand]) r = EXTRA_ALIASES[cand];
      else if (/[./]/.test(cand)) r = languageFromPath(cand) ?? null;
      if (r) break;
    }
    if (langMemo.size > 500) langMemo.clear();
    langMemo.set(lang, r);
  }
  return r ?? undefined;
}

// Control characters would be interpreted by the terminal; show them as visible pictures instead.
const CONTROL_RE = /[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g;
/** Replace terminal control characters (except \n and \t) with visible symbols; CRLF becomes LF. */
export function sanitizeControls(s: string): string {
  if (s.includes('\r')) s = s.replace(/\r\n?/g, '\n');
  CONTROL_RE.lastIndex = 0;
  if (!CONTROL_RE.test(s)) return s;
  return s.replace(CONTROL_RE, (ch) => {
    const c = ch.charCodeAt(0);
    return c < 0x20 ? String.fromCharCode(0x2400 + c) : c === 0x7f ? '\u2421' : '\ufffd';
  });
}

function unescapeHtml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, e: string) =>
    e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : "'",
  );
}

/** Convert highlight.js HTML (nested spans) into per-line styled runs; innermost known scope wins. */
function htmlToLines(html: string): HlSeg[][] {
  const lines: HlSeg[][] = [[]];
  const stack: (StyleKey | undefined)[] = [];
  let cur: StyleKey | undefined;
  const re = /<span class="([^"]*)">|<\/span>|([^<]+)/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[2] !== undefined) {
      const parts = unescapeHtml(m[2]).split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) lines.push([]);
        const t = parts[i];
        if (!t) continue;
        const line = lines[lines.length - 1];
        const last = line[line.length - 1];
        if (last && last.k === cur) last.t += t;
        else line.push(cur ? { t, k: cur } : { t });
      }
    } else if (m[1] !== undefined) {
      stack.push(cur);
      cur = scopeStyle(m[1]) ?? cur;
    } else {
      cur = stack.pop();
    }
  }
  return lines;
}

function plainLines(code: string): HlSeg[][] {
  return code.split('\n').map((t) => (t ? [{ t }] : []));
}

// Bounded LRU caches keyed by language + code. Map iteration order is insertion order, so the
// first key is the least recently used.
class Lru<V> {
  private map = new Map<string, { v: V; size: number }>();
  private total = 0;
  constructor(
    private maxEntries: number,
    private maxSize: number,
  ) {}
  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.v;
  }
  set(key: string, v: V, size: number): void {
    const old = this.map.get(key);
    if (old) {
      this.total -= old.size;
      this.map.delete(key);
    }
    this.map.set(key, { v, size });
    this.total += size;
    while (this.map.size > this.maxEntries || (this.total > this.maxSize && this.map.size > 1)) {
      const first = this.map.keys().next().value as string;
      this.total -= this.map.get(first)!.size;
      this.map.delete(first);
    }
  }
  clear(): void {
    this.map.clear();
    this.total = 0;
  }
}

// Above this size highlighting costs more than it is worth on a render path.
const MAX_HIGHLIGHT = 256 * 1024;
// Sizes are rough bytes: two per character plus object overhead per run.
const lineCache = new Lru<HlSeg[][]>(400, 24_000_000);

/**
 * Highlight `code` into styled runs, one array per line (theme-independent, cached).
 * Unknown or missing languages give unstyled lines.
 */
export function highlightLines(code: string, lang?: string): HlSeg[][] {
  code = sanitizeControls(code);
  const name = resolveLanguage(lang);
  if (!name || name === 'plaintext' || !code || code.length > MAX_HIGHLIGHT) return plainLines(code);
  const key = name + '\0' + code;
  const hit = lineCache.get(key);
  if (hit) return hit;
  let lines: HlSeg[][];
  try {
    lines = htmlToLines(hl.highlight(code, { language: name, ignoreIllegals: true }).value);
  } catch {
    lines = plainLines(code);
  }
  let segs = 0;
  for (const l of lines) segs += l.length + 1;
  lineCache.set(key, lines, key.length * 4 + segs * 48);
  return lines;
}

/** Paint one run with the current theme. */
export function paintSeg(t: string, k?: StyleKey): string {
  if (!k || !t) return t;
  switch (k) {
    case 'add':
      return theme.diffAdd(t);
    case 'del':
      return theme.diffDel(t);
    case 'bold':
      return bold(t);
    case 'italic':
      return italic(t);
    default:
      return theme.syntax[k](t);
  }
}

function paintLine(segs: HlSeg[]): string {
  let s = '';
  for (const g of segs) s += paintSeg(g.t, g.k);
  return s;
}

const ansiCache = new Lru<string>(200, 4_000_000);
let ansiTheme = theme;

/** ANSI-highlight `code` for the terminal. Newlines are preserved and no style spans a line break. */
export function highlightCode(code: string, lang?: string): string {
  if (ansiTheme !== theme) {
    ansiCache.clear();
    ansiTheme = theme;
  }
  const key = (lang ?? '') + '\0' + code;
  const hit = ansiCache.get(key);
  if (hit !== undefined) return hit;
  const out = highlightLines(code, lang).map(paintLine).join('\n');
  ansiCache.set(key, out, (key.length + out.length) * 2);
  return out;
}

// Candidates for guessing untagged code blocks. Grammars that score well on plain prose or logs
// (css, ruby, php, ini) are left out; JSON is recognised by shape instead of by relevance.
const AUTO_LANGS = ['typescript', 'python', 'bash', 'go', 'rust', 'java', 'cpp', 'sql', 'yaml', 'diff', 'xml', 'dockerfile'];
const detectCache = new Lru<string | null>(200, 1_000_000);
const AUTO_SAMPLE = 1500;

/**
 * Guess the language of an untagged snippet. Deliberately conservative: only a clear winner is
 * returned, because miscolored prose, logs or directory trees look worse than plain text.
 * Only the first ~1500 characters are examined, so the guess stops changing as a block streams.
 */
export function detectLanguage(code: string): string | undefined {
  let sample = code;
  if (sample.length > AUTO_SAMPLE) sample = sample.slice(0, sample.lastIndexOf('\n', AUTO_SAMPLE) + 1 || AUTO_SAMPLE);
  sample = sanitizeControls(sample);
  const hit = detectCache.get(sample);
  if (hit !== undefined) return hit ?? undefined;
  let found: string | null = null;
  if (/^\s*[[{]/.test(sample) && /^\s*"[^"\n]*"\s*:/m.test(sample)) {
    found = 'json';
  } else {
    try {
      const r = hl.highlightAuto(sample, AUTO_LANGS);
      const second = r.secondBest?.relevance ?? 0;
      if (r.language && r.relevance >= 6 && r.relevance - second >= 2) found = r.language;
    } catch {
      found = null;
    }
  }
  detectCache.set(sample, found, sample.length * 2);
  return found ?? undefined;
}
