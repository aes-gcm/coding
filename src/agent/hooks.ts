// Hooks: user commands that run on agent events, Claude Code compatible.
// The event payload is JSON on stdin. Exit code 2 blocks the action and feeds stderr back to the agent;
// stdout may be JSON with {decision:"block"|"approve", reason, continue, hookSpecificOutput:{...}}.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../config/paths.js';
import { OutputBuffer } from '../tools/bash.js';
import { scriptShell, killTreeWindows, killMsysGroup, msysGroupScript, GIT_BASH_MISSING } from '../util/shell.js';

let hookSeq = 0;
import type { HookEvent, HooksConfig } from '../config/config.js';

export interface HookOutcome {
  /** Block the action (tool call / prompt / stop). */
  block: boolean;
  reason?: string;
  /** PreToolUse: skip or force the permission prompt. */
  permission?: 'allow' | 'deny' | 'ask';
  /** Extra context for the agent (UserPromptSubmit, SessionStart, PostToolUse). */
  context?: string;
  /** Hook asked to stop the agent entirely. */
  stop?: boolean;
  messages: string[];
}

function matches(matcher: string | undefined, target: string | undefined): boolean {
  if (!matcher || matcher === '*' || !target) return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test(target);
  } catch {
    return matcher.split('|').includes(target);
  }
}

function runOne(command: string, payload: unknown, cwd: string, timeoutMs: number, configuredShell?: string): Promise<{ code: number | null; stdout: string; stderr: string; noShell?: boolean }> {
  return new Promise((resolve) => {
    // Windows: Git Bash, like the Bash tool (hooks are written for a POSIX shell).
    const shell = scriptShell(configuredShell);
    if (!shell) {
      resolve({ code: 1, stdout: '', stderr: GIT_BASH_MISSING, noShell: true });
      return;
    }
    const win = process.platform === 'win32';
    // Windows: the script records its Git Bash group, so that a timeout stops what it started too (see msysGroupScript).
    let pidFile = '';
    if (win) {
      mkdirSync(paths.tmp, { recursive: true });
      pidFile = join(paths.tmp, `hook-${process.pid}-${++hookSeq}.pid`);
    }
    const child = spawn(shell, ['-c', win ? msysGroupScript(command, pidFile) : command], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CODING_PROJECT_DIR: cwd, CLAUDE_PROJECT_DIR: cwd }, ...(win ? { windowsHide: true } : {}) });
    if (win) child.once('close', () => rmSync(pidFile, { force: true }));
    // Bounded, like a command's output: a hook that prints without end must not take coding down.
    const out = new OutputBuffer();
    const err = new OutputBuffer(64 * 1024, 64 * 1024);
    const timer = setTimeout(() => {
      if (!win) return child.kill('SIGKILL');
      killMsysGroup(shell, pidFile);
      if (child.pid) killTreeWindows(child.pid);
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => { try { out.push(d); } catch { /* dropped */ } });
    child.stderr.on('data', (d: Buffer) => { try { err.push(d); } catch { /* dropped */ } });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: out.text(), stderr: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: out.text(), stderr: err.text() });
    });
    child.stdin.on('error', () => { /* hook ignored stdin */ });
    child.stdin.end(JSON.stringify(payload));
  });
}

export class Hooks {
  constructor(
    private config: () => HooksConfig,
    private base: () => { session_id: string; transcript_path: string; cwd: string },
    /** The bash.shell setting (Windows: where Git Bash is). */
    private shell: () => string | undefined = () => undefined,
  ) {}

  has(event: HookEvent): boolean {
    return (this.config()[event] ?? []).length > 0;
  }

  async run(event: HookEvent, data: Record<string, unknown>, target?: string): Promise<HookOutcome> {
    const out: HookOutcome = { block: false, messages: [] };
    const matchers = (this.config()[event] ?? []).filter((m) => matches(m.matcher, target));
    if (matchers.length === 0) return out;
    const base = this.base();
    const payload = { ...base, hook_event_name: event, ...data };
    const contexts: string[] = [];
    await Promise.all(
      matchers.flatMap((m) =>
        m.hooks.map(async (h) => {
          const r = await runOne(h.command, payload, base.cwd, (h.timeout ?? 60) * 1000, this.shell());
          // Windows without Git Bash: the hook did not run, and the user should know (once per event).
          if (r.noShell) {
            const msg = `Hook not run: ${r.stderr}`;
            if (!out.messages.includes(msg)) out.messages.push(msg);
            return;
          }
          if (r.code === 2) {
            out.block = true;
            out.reason = [out.reason, r.stderr.trim() || 'Blocked by hook'].filter(Boolean).join('\n');
            return;
          }
          const text = r.stdout.trim();
          if (!text) return;
          let json: any = null;
          if (text.startsWith('{')) {
            try { json = JSON.parse(text); } catch { /* plain text */ }
          }
          if (!json) {
            if (event === 'UserPromptSubmit' || event === 'SessionStart') contexts.push(text);
            else out.messages.push(text);
            return;
          }
          if (json.continue === false) {
            out.stop = true;
            out.reason = json.stopReason ?? out.reason;
          }
          if (json.decision === 'block') {
            out.block = true;
            out.reason = [out.reason, json.reason].filter(Boolean).join('\n');
          } else if (json.decision === 'approve') out.permission = 'allow';
          const hs = json.hookSpecificOutput ?? {};
          if (hs.permissionDecision) out.permission = hs.permissionDecision;
          if (hs.permissionDecisionReason && hs.permissionDecision === 'deny') out.reason = hs.permissionDecisionReason;
          if (hs.additionalContext) contexts.push(String(hs.additionalContext));
          if (json.systemMessage) out.messages.push(String(json.systemMessage));
        }),
      ),
    );
    if (contexts.length) out.context = contexts.join('\n');
    return out;
  }
}
