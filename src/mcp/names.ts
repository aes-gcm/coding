// Model-safe names and input schemas for MCP tools.
// Model APIs accept tool names matching [A-Za-z0-9_-]{1,64} and reject input schemas with a top-level
// oneOf/anyOf/allOf, while MCP servers may use any name and any JSON Schema. This module maps one onto the other.
import { createHash } from 'node:crypto';

export const MAX_TOOL_NAME_LENGTH = 64;
/** Long names keep at most this much of the server part: permission rules match on the "mcp__<server>__" prefix. */
const MAX_SERVER_PART = 32;
/** Cap on variants described in a flattened tool's description. */
const MAX_VARIANTS_DESCRIBED = 20;

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function sanitizeName(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_');
}

function shortHash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 6);
}

/**
 * "mcp__<server>__<tool>" with every character outside [A-Za-z0-9_-] replaced by "_". Names over 64 characters keep
 * the server part (up to 32 chars), cut the tool part, and end in a hash of the original names so they stay distinct.
 */
export function qualifyToolName(server: string, tool: string): string {
  const s = sanitizeName(server) || '_';
  const t = sanitizeName(tool) || '_';
  const full = `mcp__${s}__${t}`;
  if (full.length <= MAX_TOOL_NAME_LENGTH) return full;
  const sp = s.slice(0, MAX_SERVER_PART);
  const room = MAX_TOOL_NAME_LENGTH - 'mcp____'.length - sp.length - '_xxxxxx'.length;
  return `mcp__${sp}__${t.slice(0, room)}_${shortHash(`${server}\0${tool}`)}`;
}

/**
 * Hands out qualified names and remembers them for its whole lifetime: a (server, tool) pair always gets the same
 * name and a name never moves to another tool, so tool calls in the conversation history stay valid across
 * reconnects and list changes. Collisions after sanitizing get a numeric suffix (_2, _3, ...).
 */
export class ToolNameRegistry {
  private readonly byName = new Map<string, { server: string; tool: string }>();
  private readonly byTool = new Map<string, string>();

  assign(server: string, tool: string): string {
    const key = `${server}\0${tool}`;
    const known = this.byTool.get(key);
    if (known) return known;
    const base = qualifyToolName(server, tool);
    let name = base;
    for (let i = 2; this.byName.has(name); i++) {
      const suffix = `_${i}`;
      name = base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length) + suffix;
    }
    this.byName.set(name, { server, tool });
    this.byTool.set(key, name);
    return name;
  }

  lookup(name: string): { server: string; tool: string } | undefined {
    return this.byName.get(name);
  }
}

// ---- Input schemas -----------------------------------------------------------------------------------------------

const COMBINATORS = ['oneOf', 'anyOf', 'allOf'] as const;

interface Shape {
  /** Property name → every schema given for it (one per variant that defines it). */
  props: Map<string, unknown[]>;
  required: Set<string>;
}

function emptyShape(): Shape {
  return { props: new Map(), required: new Set() };
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Resolve a local "#/$defs/X" or "#/definitions/X" reference; undefined if it can't be resolved. */
function deref(root: Json, v: unknown): Json | undefined {
  if (!isObj(v)) return undefined;
  if (typeof v.$ref !== 'string') return v;
  const m = /^#\/(\$defs|definitions)\/(.+)$/.exec(v.$ref);
  if (!m) return undefined;
  const defs = root[m[1]!];
  let key = m[2]!;
  try {
    key = decodeURIComponent(key);
  } catch { /* keep as is */ }
  const target = isObj(defs) ? defs[key.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
  return isObj(target) ? target : undefined;
}

function addProp(shape: Shape, name: string, def: unknown): void {
  const cur = shape.props.get(name);
  if (cur) cur.push(def);
  else shape.props.set(name, [def]);
}

function addProps(shape: Shape, props: unknown): void {
  if (isObj(props)) for (const [k, v] of Object.entries(props)) addProp(shape, k, v);
}

function mergeProps(into: Shape, from: Shape): void {
  for (const [k, defs] of from.props) for (const d of defs) addProp(into, k, d);
}

/** Fold the combinators of `s` into `out`: allOf requirements all apply; oneOf/anyOf only those every variant shares. */
function addCombinators(root: Json, s: Json, depth: number, out: Shape): void {
  if (depth > 4) return;
  for (const v of list(s.allOf)) {
    const sub = deref(root, v);
    if (!sub) continue;
    const c = shapeOf(root, sub, depth + 1);
    mergeProps(out, c);
    for (const r of c.required) out.required.add(r);
  }
  for (const key of ['oneOf', 'anyOf'] as const) {
    const variants = list(s[key]);
    if (!variants.length) continue;
    // An unresolvable variant counts as requiring nothing, which keeps the intersection conservative.
    const shapes = variants.map((v) => {
      const sub = deref(root, v);
      return sub ? shapeOf(root, sub, depth + 1) : emptyShape();
    });
    for (const c of shapes) mergeProps(out, c);
    for (const r of shapes[0]!.required) if (shapes.every((c) => c.required.has(r))) out.required.add(r);
  }
}

function shapeOf(root: Json, s: Json, depth: number): Shape {
  const out: Shape = { props: new Map(), required: new Set(strings(s.required)) };
  addProps(out, s.properties);
  addCombinators(root, s, depth, out);
  return out;
}

function dedupe(values: unknown[]): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const v of values) {
    const k = JSON.stringify(v) ?? 'undefined';
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

/** The values of a discriminator-style property (const or enum in every definition), else undefined. */
function enumValues(defs: unknown[]): unknown[] | undefined {
  const values: unknown[] = [];
  for (const d of defs) {
    if (isObj(d) && 'const' in d) values.push(d.const);
    else if (isObj(d) && Array.isArray(d.enum)) values.push(...d.enum);
    else return undefined;
  }
  return dedupe(values);
}

function primitiveType(values: unknown[]): string | undefined {
  const types = new Set(values.map((v) => (v === null ? 'null' : typeof v)));
  const t = types.size === 1 ? [...types][0] : undefined;
  return t === 'string' || t === 'number' || t === 'boolean' ? t : undefined;
}

/** One schema for a property that variants define differently. */
function mergeDefs(defs: unknown[]): unknown {
  const uniq = dedupe(defs);
  if (uniq.length === 1) return uniq[0];
  const values = enumValues(uniq);
  if (!values) return { anyOf: uniq };
  const out: Json = { enum: values };
  const type = primitiveType(values);
  if (type) out.type = type;
  const description = uniq.map((d) => (isObj(d) && typeof d.description === 'string' ? d.description : '')).find(Boolean);
  if (description) out.description = description;
  return out;
}

function describeVariant(root: Json, v: unknown): string {
  const s = deref(root, v);
  if (!s) return isObj(v) && typeof v.$ref === 'string' ? `see ${v.$ref}` : 'any arguments';
  const shape = shapeOf(root, s, 1);
  const parts: string[] = [];
  const label = (typeof s.title === 'string' && s.title) || (typeof s.description === 'string' && s.description.split('\n')[0]!.slice(0, 100)) || '';
  if (label) parts.push(label);
  const fixed: string[] = [];
  for (const [k, defs] of shape.props) {
    const values = enumValues(defs);
    if (values?.length === 1) fixed.push(`${k}=${JSON.stringify(values[0])}`);
  }
  if (fixed.length) parts.push(fixed.join(', '));
  const required = [...shape.required];
  const optional = [...shape.props.keys()].filter((k) => !shape.required.has(k));
  if (required.length) parts.push(`required: ${required.join(', ')}`);
  if (optional.length) parts.push(`optional: ${optional.join(', ')}`);
  return parts.join('; ') || 'no specific fields';
}

function describeVariants(root: Json): string {
  const blocks: string[] = [];
  for (const key of ['oneOf', 'anyOf'] as const) {
    const variants = list(root[key]);
    if (!variants.length) continue;
    const lines = variants.slice(0, MAX_VARIANTS_DESCRIBED).map((v, i) => `${i + 1}. ${describeVariant(root, v)}`);
    if (variants.length > MAX_VARIANTS_DESCRIBED) lines.push(`…and ${variants.length - MAX_VARIANTS_DESCRIBED} more`);
    const head = key === 'oneOf' ? 'Arguments must match exactly one of these forms' : 'Arguments must match at least one of these forms';
    blocks.push(`${head}:\n${lines.join('\n')}`);
  }
  return blocks.join('\n\n');
}

/**
 * Make an MCP input schema acceptable to model APIs: an object schema with `properties` and no top-level
 * oneOf/anyOf/allOf. Combinators are flattened conservatively: variant properties are merged into one object, a
 * property is required only if every oneOf/anyOf variant requires it (allOf requirements all apply), discriminator
 * consts become one enum, and the variants are spelled out in the description so the model knows the valid forms.
 */
export function normalizeInputSchema(input: unknown, description: string): { schema: Json; description: string } {
  let root: Json = isObj(input) ? { ...input } : {};
  // A root that is only a $ref (zod-to-json-schema with a name) is inlined: APIs want the object itself at the top.
  if (typeof root.$ref === 'string') {
    const target = deref(root, root);
    if (target) {
      const { $ref: _ref, ...rest } = root;
      root = { ...rest, ...target };
    }
  }
  let desc = description;
  if (COMBINATORS.some((k) => Array.isArray(root[k]))) {
    const note = describeVariants(root);
    const own = isObj(root.properties) ? root.properties : {};
    const merged = emptyShape();
    addCombinators(root, root, 0, merged);
    const props: Json = { ...own };
    for (const [k, defs] of merged.props) {
      const base = own[k];
      if (base === undefined) {
        props[k] = mergeDefs(defs);
        continue;
      }
      // The root's own definition wins; variant consts only narrow it to an enum.
      const values = enumValues(defs);
      if (values && isObj(base) && !('enum' in base) && !('const' in base)) props[k] = { ...base, enum: values };
    }
    const required = new Set([...strings(root.required), ...merged.required]);
    for (const k of COMBINATORS) delete root[k];
    root.properties = props;
    if (required.size) root.required = [...required];
    else delete root.required;
    if (note) desc = desc ? `${desc}\n\n${note}` : note;
  }
  if (root.type !== 'object') root.type = 'object';
  if (!isObj(root.properties)) root.properties = {};
  return { schema: root, description: desc };
}
