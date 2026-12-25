// coding: a terminal coding agent.
// First: --env NAME=value from a Windows window's command line, before paths.ts reads CODING_HOME.
import './cli/launch-env.js';
import { ensureDirs } from './config/paths.js';
import { refreshCatalog } from './config/catalog.js';
import { pruneRuns } from './store/runs.js';
import { PERMISSION_MODES, type PermissionMode } from './config/config.js';
import { EFFORTS, type Effort } from './core/types.js';
import { installCleanup } from './tui/terminal.js';
import { KEYS } from './tui/symbols.js';

declare const __CODING_VERSION__: string;
const VERSION = typeof __CODING_VERSION__ === 'string' ? __CODING_VERSION__ : '0.0.0-dev';

const HELP = `coding ${VERSION}: a terminal coding agent

Usage
  coding [prompt]               start a chat (optionally with a first prompt)
  coding -p "task"              run one task without the UI and print the result
  coding watch [agent-id]       follow a sub-agent in this terminal
  coding remote                 use coding from your phone (setup, devices, on, off)
  coding update                 install the newest release now (it also happens by itself)

Talking to sessions from another agent (Claude Code…): coding bridge prints the guide
  coding sessions               open sessions, and the agents talking to them
  coding read <session>         a session's recent conversation
  coding send <session> <text>  send it a message (--wait: wait for the answer)
  coding inbox                  messages and answers sent to you (--wait, --follow)
  coding spawn [--name <name>]  open a new session in a terminal window (close: coding close)
  coding restart <session>      reopen it on the current coding, chat resumed (--all: every one)
To start a chat whose prompt begins with one of these words, quote the prompt.

Options
  -c, --continue                continue the most recent chat in this folder
  -r, --resume [id|title]       resume a chat (no value: pick from a list)
      --fork                    resume into a copy of the chat
  -m, --model <group/model>     model to use
  -n, --name <name>             name a new chat (other sessions see it: "Agent 2")
  -e, --effort <level>          off, low, medium, high, xhigh, max
      --mode <mode>             auto (default), ask, edits, plan
      --ask | --plan            shortcuts for --mode ask / --mode plan
      --auto, --yolo, --dangerously-skip-permissions
                                never ask for permission (the default)
  -p, --print                   non-interactive: print the result and exit
      --output-format <fmt>     text (default), json, stream-json   (with -p)
      --verbose                 show tool calls on stderr           (with -p)
      --system-prompt <text>    replace the built-in system prompt
      --append-system-prompt <text>
                                add to the system prompt
  -v, --version                 print the version
  -h, --help                    show this help

In the chat: / for commands, @ to mention files, ! to run a shell command,
${KEYS.mode} to switch mode, esc to interrupt, ctrl+o for the full transcript.
Settings: ~/.coding/settings.json · project: .coding/settings.json, AGENTS.md`;

interface Args {
  prompt: string[];
  print: boolean;
  resume?: string;
  resumePick: boolean;
  continueLast: boolean;
  fork: boolean;
  model?: string;
  name?: string;
  effort?: Effort;
  mode?: PermissionMode;
  format: 'text' | 'json' | 'stream-json';
  verbose: boolean;
  systemPrompt?: string;
  appendSystemPrompt?: string;
}

function fail(msg: string): never {
  process.stderr.write(`coding: ${msg}\nTry: coding --help\n`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const a: Args = { prompt: [], print: false, resumePick: false, continueLast: false, fork: false, format: 'text', verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const v = argv[++i];
      if (v === undefined) fail(`${name} needs a value`);
      return v;
    };
    switch (name) {
      case '-h':
      case '--help':
        process.stdout.write(HELP + '\n');
        process.exit(0);
      case '-v':
      case '--version':
        process.stdout.write(VERSION + '\n');
        process.exit(0);
      case '-p':
      case '--print':
        a.print = true;
        break;
      case '-c':
      case '--continue':
        a.continueLast = true;
        break;
      case '-r':
      case '--resume': {
        const next = inline ?? argv[i + 1];
        if (next !== undefined && !next.startsWith('-') && inline === undefined) {
          a.resume = next;
          i++;
        } else if (inline !== undefined) a.resume = inline;
        else a.resumePick = true;
        break;
      }
      case '--fork':
      case '--fork-session':
        a.fork = true;
        break;
      case '-m':
      case '--model':
        a.model = value();
        break;
      case '-n':
      case '--name':
        a.name = value();
        break;
      case '-e':
      case '--effort': {
        const v = value().toLowerCase() as Effort;
        if (!EFFORTS.includes(v) && v !== 'minimal') fail(`effort must be one of ${EFFORTS.join(', ')}`);
        a.effort = v;
        break;
      }
      case '--mode':
      case '--permission-mode': {
        const v = value().toLowerCase();
        const map: Record<string, PermissionMode> = { bypasspermissions: 'auto', acceptedits: 'edits', default: 'ask' };
        const m = (map[v] ?? v) as PermissionMode;
        if (!PERMISSION_MODES.includes(m)) fail(`mode must be one of ${PERMISSION_MODES.join(', ')}`);
        a.mode = m;
        break;
      }
      case '--ask':
        a.mode = 'ask';
        break;
      case '--plan':
        a.mode = 'plan';
        break;
      case '--auto':
      case '--yolo':
      case '--dangerously-skip-permissions':
        a.mode = 'auto';
        break;
      case '--output-format': {
        const v = value();
        if (v !== 'text' && v !== 'json' && v !== 'stream-json') fail('output format must be text, json or stream-json');
        a.format = v;
        break;
      }
      case '--verbose':
        a.verbose = true;
        break;
      case '--system-prompt':
        a.systemPrompt = value();
        break;
      case '--append-system-prompt':
        a.appendSystemPrompt = value();
        break;
      case '--':
        a.prompt.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      default:
        if (arg.startsWith('-') && arg.length > 1) fail(`unknown option ${arg}`);
        a.prompt.push(arg);
    }
  }
  return a;
}

async function main(): Promise<void> {
  process.title = 'coding';
  const argv = process.argv.slice(2);
  ensureDirs();

  if (argv[0] === 'watch') {
    const { watchCommand } = await import('./cli/watch.js');
    process.exit(await watchCommand(argv.slice(1)));
  }
  if (['sessions', 'read', 'send', 'inbox', 'bridge', 'spawn', 'close', 'restart'].includes(argv[0] ?? '')) {
    const { runBridgeCli } = await import('./cli/bridge.js');
    process.exit(await runBridgeCli(argv[0], argv.slice(1)));
  }

  if (argv[0] === 'update' && argv.length === 1) {
    const { updateCommand } = await import('./cli/update.js');
    process.exit(await updateCommand(VERSION));
  }

  if (argv[0] === 'remote') {
    const { remoteCommand } = await import('./cli/remote.js');
    process.exit(await remoteCommand(argv.slice(1), VERSION));
  }

  // For the macOS app (mac/): what works behind its windows, and one session of them.
  if (argv[0] === '--window-engine') {
    const { engineCommand } = await import('./window/main.js');
    process.exit(await engineCommand(VERSION));
  }
  if (argv[0] === '--window-session') {
    const a = parseArgs(argv.slice(1));
    void refreshCatalog();
    const { hostedCommand } = await import('./window/session.js');
    const { runningApp } = await import('./window/door.js');
    process.exit(await hostedCommand({ version: VERSION, cwd: process.cwd(), attended: () => !!runningApp(), resume: a.resume, fork: a.fork, model: a.model, name: a.name, effort: a.effort, mode: a.mode }));
  }

  const args = parseArgs(argv);
  void refreshCatalog();
  setTimeout(() => {
    try {
      pruneRuns();
    } catch { /* ignore */ }
  }, 5000).unref();

  if (args.print || !process.stdin.isTTY || !process.stdout.isTTY) {
    if (!args.print && process.stdin.isTTY && !process.stdout.isTTY) {
      // Output piped: behave like -p.
    }
    const { runHeadless } = await import('./cli/headless.js');
    const code = await runHeadless({
      prompt: args.prompt.join(' '),
      format: args.format,
      verbose: args.verbose,
      version: VERSION,
      model: args.model,
      effort: args.effort,
      mode: args.mode,
      resume: args.resume,
      continueLast: args.continueLast,
      systemPrompt: args.systemPrompt,
      appendSystemPrompt: args.appendSystemPrompt,
    });
    process.exit(code);
  }

  const { App } = await import('./tui/app.js');
  const app = new App({
    version: VERSION,
    cwd: process.cwd(),
    resume: args.resume,
    continueLast: args.continueLast,
    fork: args.fork,
    model: args.model,
    name: args.name,
    effort: args.effort,
    mode: args.mode,
    prompt: args.prompt.length ? args.prompt.join(' ') : undefined,
    systemPrompt: args.systemPrompt,
    appendSystemPrompt: args.appendSystemPrompt,
  });
  installCleanup(() => app.term.stop());
  await app.start();
  if (args.resumePick && app.session) {
    const { pickChat } = await import('./tui/pickers.js');
    pickChat(app, false);
  }
}

main().catch((e) => {
  try {
    process.stdout.write('\x1b[?25h\x1b[?2004l');
  } catch { /* ignore */ }
  process.stderr.write(`coding: ${(e as Error)?.stack ?? String(e)}\n`);
  process.exit(1);
});
