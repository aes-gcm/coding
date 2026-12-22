// Some models (DeepSeek, through some providers) now and then write a tool call in their own markup inside
// the reasoning or the answer instead of making it. The provider passes it on as plain text, the response
// has no tool call, and the turn ends silently. These calls are turned into real ones here.
//
//   DSML (DeepSeek V3.2+):   <｜DSML｜function_calls> (seen as "<｜DSML｜ calls>")
//                              <｜DSML｜invoke name="Bash">
//                                <｜DSML｜parameter name="command" string="true">ls</｜DSML｜parameter>
//                              </｜DSML｜invoke>
//                            </｜DSML｜function_calls>
//   Older DeepSeek:          <｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>Bash
//                            ```json {"command":"ls"} ```<｜tool▁call▁end｜><｜tool▁calls▁end｜>
//                            (V3.1: <｜tool▁call▁begin｜>Bash<｜tool▁sep｜>{"command":"ls"}<｜tool▁call▁end｜>)
import type { Part, ToolCallPart } from '../core/types.js';
import { newId } from '../util/fsx.js';

const B = '[|｜]';
const S = '[▁_ ]';
const DSML_BLOCK = new RegExp(`<${B}DSML${B}\\s*(?:function_)?calls\\s*>([\\s\\S]*?)(?:<\\/${B}DSML${B}\\s*(?:function_)?calls\\s*>|$)`, 'g');
const DSML_INVOKE = new RegExp(`<${B}DSML${B}\\s*invoke\\s+name="([^"]+)"\\s*>([\\s\\S]*?)<\\/${B}DSML${B}\\s*invoke\\s*>`, 'g');
const DSML_PARAM = new RegExp(`<${B}DSML${B}\\s*parameter\\s+name="([^"]+)"(?:\\s+string="(true|false)")?\\s*>([\\s\\S]*?)<\\/${B}DSML${B}\\s*parameter\\s*>`, 'g');
const OLD_BLOCK = new RegExp(`<${B}tool${S}calls${S}begin${B}>([\\s\\S]*?)(?:<${B}tool${S}calls${S}end${B}>|$)`, 'g');
const OLD_CALL = new RegExp(`<${B}tool${S}call${S}begin${B}>([\\s\\S]*?)<${B}tool${S}call${S}end${B}>`, 'g');
const OLD_SEP = new RegExp(`<${B}tool${S}sep${B}>`);
const MARKER = new RegExp(`${B}DSML${B}|${B}tool${S}call`);

export interface MarkupCall {
  name: string;
  input: Record<string, unknown>;
}

function value(raw: string, isString?: string): unknown {
  if (isString === 'true') return raw;
  const t = raw.trim();
  if (isString === 'false' || /^(?:[[{"]|-?\d|true$|false$|null$)/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      return isString === 'false' ? t : raw;
    }
  }
  return raw;
}

function jsonObject(s: string): Record<string, unknown> | null {
  const t = s.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  if (!t) return {};
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Calls written as markup in `text`, for tools that exist; `rest` is the text without the blocks they were in. */
export function extractMarkupCalls(text: string, known: Set<string>): { calls: MarkupCall[]; rest: string } {
  const calls: MarkupCall[] = [];
  if (!MARKER.test(text)) return { calls, rest: text };
  let rest = text.replace(DSML_BLOCK, (block, body: string) => {
    const found: MarkupCall[] = [];
    for (const [, name, inner] of body.matchAll(DSML_INVOKE)) {
      if (!known.has(name!)) continue;
      const input: Record<string, unknown> = {};
      for (const [, k, isString, v] of inner!.matchAll(DSML_PARAM)) input[k!] = value(v!, isString);
      found.push({ name: name!, input });
    }
    calls.push(...found);
    return found.length ? '' : block;
  });
  rest = rest.replace(OLD_BLOCK, (block, body: string) => {
    const found: MarkupCall[] = [];
    for (const [, inner] of body.matchAll(OLD_CALL)) {
      const [a = '', b = ''] = inner!.split(OLD_SEP);
      let name: string;
      let args: string;
      if (a.trim() === 'function') {
        const nl = b.indexOf('\n');
        name = (nl < 0 ? b : b.slice(0, nl)).trim();
        args = nl < 0 ? '' : b.slice(nl + 1);
      } else {
        name = a.trim();
        args = b;
      }
      const input = jsonObject(args);
      if (known.has(name) && input) found.push({ name, input });
    }
    calls.push(...found);
    return found.length ? '' : block;
  });
  return { calls, rest: calls.length ? rest.replace(/\n{3,}/g, '\n\n').trim() : text };
}

/**
 * Real tool calls for the markup calls in a response's reasoning and text. The markup is taken out of the
 * text shown (a thinking block is sent back from its untouched original, so that stays valid).
 */
export function salvageMarkupCalls(parts: Part[], known: Set<string>): ToolCallPart[] {
  const out: ToolCallPart[] = [];
  for (const p of parts) {
    if (p.type !== 'text' && p.type !== 'thinking') continue;
    const r = extractMarkupCalls(p.text, known);
    if (!r.calls.length) continue;
    p.text = r.rest;
    for (const c of r.calls) out.push({ type: 'tool_call', id: `call_${newId()}`, name: c.name, input: c.input });
  }
  return out;
}
