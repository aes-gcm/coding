// Slash commands.
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { App } from './app.js';
import { modeBadge, modeHelp, tilde } from './app.js';
import { theme, dim, bold, pad, truncate, wrapText, formatTokens, formatCost, formatDuration, relativeTime, isThemeName, width as strWidth } from './ansi.js';
import { SYM, KEYS } from './symbols.js';
import { effortChoices, hasPrice, modelTitle, providerLabel } from '../config/models.js';
import { rememberChoice, PERMISSION_MODES, type PermissionMode } from '../config/config.js';
import { EFFORTS, type Effort } from '../core/types.js';
import { gitRoot } from '../agent/context.js';
import { copyText } from './clipboard.js';
import { shells } from '../tools/bash.js';
import { describeProxy } from '../net/http.js';
import { ripgrep } from '../tools/search.js';
import { paths } from '../config/paths.js';
import { renderMarkdown } from './markdown.js';

export interface Command {
  name: string;
  aliases?: string[];
  description: string;
  args?: string;
  hidden?: boolean;
  run(app: App, args: string): void | Promise<void>;
}

const pickers = () => import('./pickers.js');

function need(app: App) {
  if (!app.session) throw new Error('No active session');
  return app.session;
}

/** Aligned columns; the last column wraps (with a hanging indent) to fit width w. */
function table(rows: string[][], w = Infinity, gap = 2): string[] {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => {
    if (i < r.length - 1) widths[i] = Math.max(widths[i] ?? 0, strWidth(c));
  });
  const out: string[] = [];
  for (const r of rows) {
    const lead = r.slice(0, -1).map((c, i) => pad(c, widths[i]! + gap)).join('');
    const last = r[r.length - 1] ?? '';
    const indent = 2 + strWidth(lead);
    const room = w - indent;
    if (!Number.isFinite(w) || strWidth(last) <= room) {
      out.push('  ' + lead + last);
    } else if (room >= 16) {
      const parts = wrapText(last, room);
      out.push('  ' + lead + (parts[0] ?? ''));
      for (const p of parts.slice(1)) out.push(' '.repeat(indent) + p);
    } else {
      out.push('  ' + lead);
      for (const p of wrapText(last, Math.max(10, w - 6))) out.push('      ' + p);
    }
  }
  return out;
}

function bar(frac: number, width: number): string {
  const n = Math.max(0, Math.min(width, Math.round(frac * width)));
  return theme.accent('█'.repeat(n)) + theme.border('░'.repeat(width - n));
}

export function builtinCommands(): Command[] {
  return [
    {
      name: 'help',
      aliases: ['?'],
      description: 'Commands and keyboard shortcuts',
      run(app) {
        const cmds = app.commands.filter((c) => !c.hidden).map((c) => [theme.accent(`/${c.name}`) + (c.args ? dim(' ' + c.args) : ''), dim(c.description)]);
        const custom = (app.session?.commands ?? []).map((c) => [theme.accent2(`/${c.name}`), dim(c.description)]);
        const keys = [
          ['enter', 'send (while working: queue for after the current step)'],
          [KEYS.newlines, 'new line'],
          ['esc', 'interrupt · esc esc: clear input, or rewind when empty'],
          [KEYS.mode, 'switch mode: auto → ask → plan'],
          ['ctrl+o', 'transcript with full tool output'],
          ['ctrl+t', 'show todo list'],
          ['ctrl+x', 'open running agents in separate terminal windows'],
          ['ctrl+b', 'move a running command to the background'],
          ['ctrl+r', 'search prompt history'],
          [KEYS.image, 'paste an image'],
          ['ctrl+g', 'edit the prompt in $EDITOR'],
          ['ctrl+_ · ctrl+z', 'undo'],
          ['alt+p', 'switch model'],
          ['@path', 'mention a file or folder'],
          ['!command', 'run a shell command; its output goes into the chat'],
          ['hold space', 'voice input (enable with /voice)'],
          ['ctrl+c ×2 · ctrl+d', 'exit'],
        ].map(([k, d]) => [theme.accent(k!), dim(d!)]);
        app.print((w) => ['', bold('Commands'), ...table(cmds, w), ...(custom.length ? ['', bold('Custom commands'), ...table(custom, w)] : []), '', bold('Keys'), ...table(keys, w)]);
      },
    },
    {
      name: 'model',
      description: 'Switch model and effort',
      args: '[name]',
      async run(app, args) {
        const s = need(app);
        if (args.trim()) {
          const m = s.setModel(args.trim());
          rememberChoice({ model: m.ref });
          app.notice(`Model: ${modelTitle(m)}${effortChoices(m).length ? ` · effort ${s.effort}` : ''}`, 'success');
          return;
        }
        (await pickers()).pickModel(app);
      },
    },
    {
      name: 'effort',
      description: 'Set reasoning effort (off, low, medium, high, xhigh, max)',
      args: '[level]',
      async run(app, args) {
        const s = need(app);
        const a = (args.trim().toLowerCase().split(/\s+/).find((w) => !w.startsWith('--')) ?? '') as Effort;
        if (a) {
          if (!effortChoices(s.model).length) throw new Error(`${s.model.name} has no effort setting.`);
          if (!EFFORTS.includes(a) && a !== 'minimal') throw new Error(`Effort must be one of: ${effortChoices(s.model).join(', ')}`);
          const e = s.setEffort(a);
          rememberChoice({ effort: e });
          app.notice(`Effort: ${e}${e !== a ? ` (closest level ${s.model.name} supports)` : ''}`, 'success');
          return;
        }
        (await pickers()).pickEffort(app);
      },
    },
    {
      name: 'mode',
      description: 'Permission mode: auto (never asks), ask, plan',
      args: '[auto|ask|plan|edits]',
      async run(app, args) {
        const s = need(app);
        const a = args.trim().toLowerCase();
        if (a) {
          if (!PERMISSION_MODES.includes(a as PermissionMode)) throw new Error('Mode must be auto, ask, plan or edits');
          s.setMode(a as PermissionMode);
          app.notice(`${modeBadge(s.mode)} ${dim(modeHelp(s.mode))}`);
          return;
        }
        (await pickers()).pickMode(app);
      },
    },
    { name: 'auto', description: 'Autonomous mode: never ask for permission', hidden: true, run: (app) => { need(app).setMode('auto'); app.notice(`${modeBadge('auto')} ${dim(modeHelp('auto'))}`); } },
    { name: 'ask', description: 'Ask before changing files or running commands', hidden: true, run: (app) => { need(app).setMode('ask'); app.notice(`${modeBadge('ask')} ${dim(modeHelp('ask'))}`); } },
    {
      name: 'plan',
      description: 'Plan mode (read-only research and a plan to approve)',
      args: '[task]',
      run(app, args) {
        const s = need(app);
        s.setMode('plan');
        app.notice(`${modeBadge('plan')} ${dim(modeHelp('plan'))}`);
        if (args.trim()) {
          app.editor.setText(args.trim());
          app.submit();
        }
      },
    },
    {
      name: 'compact',
      description: 'Summarize the conversation to free context',
      args: '[instructions]',
      async run(app, args) {
        const s = need(app);
        if (s.agent.messages.length < 2) {
          app.notice('Nothing to compact yet.');
          return;
        }
        await s.compact(args.trim() || undefined);
      },
    },
    {
      name: 'autocompact',
      description: 'Configure automatic compaction and context limits',
      async run(app) {
        (await pickers()).pickAutoCompact(app);
      },
    },
    {
      name: 'context',
      description: 'Show what fills the context window',
      run(app) {
        const s = need(app);
        const c = s.contextInfo();
        const limitDesc = s.config.compact.contextLimit === 'auto' ? `auto (min(model window, 400K))` : s.config.compact.contextLimit === 'model' ? 'full model window' : formatTokens(Number(s.config.compact.contextLimit));
        const threshold = s.config.compact.threshold;
        app.print((tw) => {
        const w = Math.max(10, Math.min(40, tw - 30));
        const rows: string[] = ['', bold('Context')];
        rows.push(`  ${bar(c.used / c.limit, w)}  ${formatTokens(c.used)} / ${formatTokens(c.limit)} ${dim(`(${Math.round((c.used / c.limit) * 100)}%)`)}`);
        rows.push(
          ...table([
            [dim('System prompt'), formatTokens(c.system)],
            [dim('Built-in tools'), formatTokens(c.tools)],
            [dim('MCP tools'), formatTokens(c.mcp)],
            [dim(`Messages (${c.messageCount})`), formatTokens(c.messages)],
            [dim('Free until compaction'), formatTokens(Math.max(0, c.trigger - c.used))],
          ], tw),
        );
        rows.push('');
        rows.push(dim(`  Model window ${formatTokens(c.window)} · limit ${limitDesc} · ${c.mode === 'off' ? 'auto-compact off' : `${c.mode === 'summarize' ? 'auto-compact' : 'auto-trim'} at ${threshold}% (${formatTokens(c.trigger)})`} · /autocompact to change`));
        return rows;
        });
      },
    },
    {
      name: 'cost',
      aliases: ['usage', 'tokens'],
      description: 'Tokens, cost and time for this chat',
      run(app) {
        const s = need(app);
        const u = s.usage();
        const priced = hasPrice(s.model);
        const by = s.usageByModel();
        const title = s.meta.title;
        const workMs = s.meta.workMs;
        const prompts = s.meta.prompts;
        app.print((tw) => {
        const rows: string[] = ['', bold('Usage') + dim(` · ${title}`)];
        rows.push(
          ...table([
            [dim('Input (uncached)'), formatTokens(u.input)],
            [dim('Cached input (read)'), formatTokens(u.cacheRead)],
            ...(u.cacheWrite ? [[dim('Cache writes'), formatTokens(u.cacheWrite)]] : []),
            [dim('Output'), formatTokens(u.output) + (u.reasoning ? dim(` (incl. ${formatTokens(u.reasoning)} reasoning)`) : '')],
            [dim('Total tokens'), formatTokens(u.input + u.cacheRead + u.cacheWrite + u.output)],
            ...(priced || u.cost ? [[dim('Cost'), formatCost(u.cost)]] : []),
            [dim('Agent time'), formatDuration(workMs)],
            [dim('Prompts'), String(prompts)],
          ], tw),
        );
        if (by.length > 1 || by.some((b) => b.kind !== 'main')) {
          rows.push('', bold('By model'));
          rows.push(
            ...table(
              by.map((b) => [
                `${b.model}${b.kind !== 'main' ? dim(` (${({ side: 'titles, summaries', subagent: 'sub-agents', compact: 'compaction' } as Record<string, string>)[b.kind] ?? b.kind})`) : ''}`,
                dim(`in ${formatTokens(b.usage.input)} · cached ${formatTokens(b.usage.cacheRead)} · out ${formatTokens(b.usage.output)}`),
                b.usage.cost ? formatCost(b.usage.cost) : '',
              ]),
              tw,
            ),
          );
        }
        if (!priced) rows.push('', dim('  No prices known for this model; set them in the model config ("price": {"input": …, "output": …, "cacheRead": …} per 1M tokens).'));
        return rows;
        });
      },
    },
    {
      name: 'resume',
      aliases: ['chats', 'history'],
      description: 'Open a saved chat (this folder, or all with tab)',
      args: '[id]',
      async run(app, args) {
        if (args.trim()) {
          await app.openSession({ resume: args.trim() });
          return;
        }
        (await pickers()).pickChat(app, false);
      },
    },
    {
      name: 'rename',
      description: 'Rename this chat (locks the title; other sessions see it next to this session\'s address); no name = regenerate',
      args: '[name]',
      run(app, args) {
        const s = need(app);
        s.rename(args);
        app.notice(args.trim() ? `Renamed to "${args.trim()}"` : 'Generating a new title…', 'success');
      },
    },
    {
      name: 'new',
      aliases: ['clear', 'reset'],
      description: 'Start a new chat',
      run(app) {
        const s = need(app);
        s.newChat();
        app.rebuildHistory();
        app.r.clearScreen(true);
      },
    },
    {
      name: 'fork',
      aliases: ['branch'],
      description: 'Continue in a copy of this chat',
      run(app) {
        const s = need(app);
        const c = s.fork();
        app.notice(c ? `Forked into "${c.meta.title}"; the original chat is unchanged.` : 'Nothing to fork yet.', c ? 'success' : 'info');
      },
    },
    {
      name: 'rewind',
      aliases: ['undo', 'checkpoint'],
      description: 'Go back to an earlier message (restore code and/or conversation)',
      async run(app) {
        (await pickers()).pickRewind(app);
      },
    },
    {
      name: 'config',
      aliases: ['settings'],
      description: 'Settings',
      async run(app) {
        (await pickers()).pickConfig(app);
      },
    },
    {
      name: 'provider',
      aliases: ['providers', 'login', 'add-model'],
      description: 'Add or edit providers and models',
      async run(app) {
        (await import('./setup.js')).providerManager(app);
      },
    },
    {
      name: 'mcp',
      description: 'MCP servers: status, add, reconnect',
      async run(app) {
        (await pickers()).pickMcp(app);
      },
    },
    {
      name: 'agents',
      description: 'Running sub-agents and agent types',
      async run(app) {
        (await pickers()).pickAgents(app);
      },
    },
    {
      name: 'sessions',
      description: 'Other open coding sessions (message them)',
      async run(app) {
        (await pickers()).pickSessions(app);
      },
    },
    {
      name: 'voice',
      description: 'Voice input: hold space to talk',
      args: '[on|off|test]',
      async run(app, args) {
        (await pickers()).voiceCommand(app, args.trim());
      },
    },
    {
      name: 'computer',
      aliases: ['computer-use'],
      description: 'Computer use: let the agent control apps on this machine',
      async run(app) {
        (await import('./computer.js')).computerCommand(app);
      },
    },
    {
      name: 'init',
      description: 'Create an AGENTS.md with instructions for this project',
      run(app) {
        const s = need(app);
        const existing = ['AGENTS.md', 'CLAUDE.md'].find((f) => existsSync(join(s.cwd, f)));
        const prompt = `Analyze this codebase and ${existing ? `improve the existing ${existing}` : 'create an AGENTS.md file in the project root'} with the instructions a coding agent needs to work here effectively:
- how to build, run, lint and test (including running a single test);
- the high-level architecture and the important modules, beyond what a directory listing shows;
- conventions and gotchas that are not obvious from the code.
Keep it concise and specific to this project; skip generic advice. Include important points from existing docs (README, .cursor/rules, .github/copilot-instructions.md, CLAUDE.md) if present.`;
        app.editor.setText(prompt);
        app.submit();
      },
    },
    {
      name: 'review',
      description: 'Review uncommitted changes (or a branch / PR)',
      args: '[base branch | PR #]',
      run(app, args) {
        const target = args.trim();
        const what = !target ? 'the uncommitted changes in this repository (git diff HEAD, including untracked files)' : /^#?\d+$/.test(target) ? `pull request ${target.replace('#', '')} (use the gh CLI to read it)` : `the changes on this branch compared to ${target} (git diff ${target}...HEAD)`;
        app.editor.setText(`Review ${what}. Find real problems — bugs, broken edge cases, security issues, race conditions, missing error handling, regressions — and verify each one against the code before reporting it. For each finding give the file:line, what goes wrong and when, and a concrete fix. Order by severity. Skip style nits. If you find nothing significant, say so.`);
        app.submit();
      },
    },
    {
      name: 'diff',
      description: 'Show uncommitted changes (git diff --stat)',
      run(app) {
        const s = need(app);
        if (!gitRoot(s.cwd)) throw new Error('Not a git repository');
        let out = '';
        try {
          out = execFileSync('git', ['-c', 'color.ui=always', 'diff', '--stat', 'HEAD'], { cwd: s.cwd, encoding: 'utf8' });
          const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: s.cwd, encoding: 'utf8' }).trim();
          if (untracked) out += `\n${dim('Untracked:')}\n${untracked.split('\n').map((f) => '  ' + f).join('\n')}`;
        } catch (e) {
          out = (e as Error).message;
        }
        app.print(['', ...(out.trim() ? out.trimEnd().split('\n').map((l) => '  ' + l) : [dim('  No changes')])]);
      },
    },
    {
      name: 'export',
      description: 'Export this chat to a markdown file',
      args: '[file]',
      run(app, args) {
        const s = need(app);
        const file = resolve(s.cwd, args.trim() || `${s.meta.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chat'}.md`);
        const out: string[] = [`# ${s.meta.title}`, ''];
        for (const m of s.display) {
          if (m.role === 'user') {
            const t = m.display ?? m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text).join('\n');
            const results = m.parts.filter((p) => p.type === 'tool_result');
            if (t.trim()) out.push(`## User`, '', t, '');
            for (const r of results) if (r.type === 'tool_result') out.push('```', r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n').slice(0, 4000), '```', '');
          } else {
            for (const p of m.parts) {
              if (p.type === 'text' && p.text.trim()) out.push('## Assistant', '', p.text, '');
              if (p.type === 'tool_call') out.push(`**${p.name}** \`${JSON.stringify(p.input).slice(0, 400)}\``, '');
            }
          }
        }
        writeFileSync(file, out.join('\n'));
        app.notice(`Exported to ${tilde(file)}`, 'success');
      },
    },
    {
      name: 'copy',
      description: 'Copy the last response to the clipboard',
      run(app) {
        const s = need(app);
        const last = [...s.display].reverse().find((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'text' && p.text.trim()));
        if (!last) throw new Error('No response to copy yet');
        const text = last.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
        app.flash(copyText(text) ? 'Copied the last response' : 'Could not access the clipboard', 2000);
      },
    },
    {
      name: 'status',
      description: 'Model, provider, proxy, chat and session info',
      run(app) {
        const s = need(app);
        const m = s.model;
        const data = [
          [dim('Model'), `${m.name} ${dim(`(${m.id})`)}`],
          [dim('Group'), m.group],
          [dim('Provider'), `${providerLabel(m)} ${dim(`· ${m.format} · ${m.provider.baseUrl ?? 'default endpoint'}`)}`],
          [dim('Effort'), effortChoices(m).length ? `${s.effort} ${dim(`(available: ${effortChoices(m).join(', ')})`)}` : dim('not adjustable for this model')],
          [dim('Mode'), `${modeBadge(s.mode)} ${dim(modeHelp(s.mode))}`],
          [dim('Context'), `${formatTokens(s.agent.contextTokens())} / ${formatTokens(s.agent.contextLimit())} ${dim(`(window ${formatTokens(m.context)})`)}`],
          [dim('Proxy'), describeProxy(m.provider.proxy ?? s.config.proxy)],
          [dim('Directory'), tilde(s.cwd)],
          [dim('Chat'), s.meta.title],
          [dim('Chat ID'), `${s.meta.id} ${dim(`· resume: coding -r ${s.meta.id}`)}`],
          [dim('Session'), s.live ? `${s.live.record.name} ${dim(s.live.id)}` : dim('messaging off')],
          [dim('MCP'), s.mcp ? s.mcp.status().map((x) => `${x.name} ${x.state === 'connected' ? theme.success('●') : x.state === 'failed' ? theme.error('●') : dim('○')}`).join('  ') || dim('none') : dim('none')],
          [dim('Config'), [tilde(paths.config), ...s.loaded.projectFiles.map(tilde)].join(dim(' · '))],
        ];
        app.print((w) => ['', ...table(data, w)]);
      },
    },
    {
      name: 'doctor',
      description: 'Check the installation and environment',
      async run(app) {
        const s = app.session;
        const rows: string[][] = [];
        const ok = (b: boolean) => (b ? theme.success('✓') : theme.error('✗'));
        rows.push([ok(Number(process.versions.node.split('.')[0]) >= 20), 'Node.js', process.versions.node]);
        rows.push([ok(!!ripgrep()), 'ripgrep', ripgrep() ? 'found' : 'not found (Grep falls back to a slower search; brew install ripgrep)']);
        let git = '';
        try { git = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(); } catch { /* missing */ }
        rows.push([ok(!!git), 'git', git || 'not found']);
        rows.push([ok(true), 'Terminal', `${process.env.TERM_PROGRAM ?? process.env.TERM ?? 'unknown'}${app.term.kitty ? ' · kitty keyboard protocol' : ''} · ${app.r.width}×${app.r.height}`]);
        if (s) {
          rows.push([ok(true), 'Model', modelTitle(s.model)]);
          for (const st of s.mcp?.status() ?? []) rows.push([ok(st.state === 'connected'), `MCP ${st.name}`, `${st.state}${st.error ? ': ' + st.error : ''} · ${st.toolCount} tools`]);
        }
        app.print((w) => ['', bold('Doctor'), ...table(rows.map((r) => [r[0]!, r[1]!, dim(r[2]!)]), w)]);
        if (app.config.voice.enabled) {
          const { voiceDoctor } = await import('../voice/index.js');
          const v = app.config.voice;
          const r = await voiceDoctor(v);
          app.print(['', bold('Voice'), ...r.lines.map((l) => '  ' + l)]);
        }
      },
    },
    {
      name: 'todos',
      description: 'Show the current todo list',
      run(app) {
        const s = need(app);
        if (!s.todos.length) return app.notice('No todos.');
        app.print(['', ...s.todos.map((t) => `  ${t.status === 'completed' ? theme.muted('☒') : t.status === 'in_progress' ? theme.accent(SYM.doing) : dim('☐')} ${t.content}`)]);
      },
    },
    {
      name: 'bashes',
      aliases: ['shells', 'jobs'],
      description: 'Background shells',
      async run(app) {
        if (!shells.list().length) return app.notice('No background shells.');
        (await pickers()).pickShells(app);
      },
    },
    {
      name: 'memory',
      description: 'Edit instruction files (AGENTS.md)',
      async run(app) {
        (await pickers()).pickMemory(app);
      },
    },
    {
      name: 'theme',
      description: 'Black and white (mono) or color',
      args: '[mono|dark|light]',
      async run(app, args) {
        const a = args.trim().toLowerCase();
        if (a && !isThemeName(a)) throw new Error('Themes: mono, dark, light.');
        if (isThemeName(a)) (await pickers()).applyTheme(app, a);
        else (await pickers()).pickTheme(app);
      },
    },
    {
      name: 'restart',
      description: 'Start coding again in this window and go on with this chat (applies an update)',
      run(app) {
        app.restart();
      },
    },
    {
      name: 'exit',
      aliases: ['quit', 'q'],
      description: 'Exit',
      run(app) {
        app.exit(0);
      },
    },
  ];
}

export function findCommand(cmds: Command[], name: string): Command | undefined {
  const n = name.toLowerCase();
  return cmds.find((c) => c.name === n || c.aliases?.includes(n));
}

export async function runCommand(app: App, name: string, args: string): Promise<void> {
  const cmd = findCommand(app.commands, name);
  if (cmd) {
    await cmd.run(app, args);
    app.r.schedule();
    return;
  }
  const s = app.session;
  if (s?.commands.some((c) => c.name === name)) return s.runCustomCommand(name, args);
  throw new Error(`Unknown command /${name}`);
}

export const _internals = { table, bar, renderMarkdown, truncate, relativeTime, formatCost };
