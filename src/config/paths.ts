import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { closeToOthers } from '../util/win.js';

/** Root of all user state. Override with CODING_HOME. */
export const HOME = process.env.CODING_HOME || join(homedir(), '.coding');

export const paths = {
  home: HOME,
  config: join(HOME, 'settings.json'),
  /** Written by the earlier Python version of coding; read once to import its setup, never changed. */
  legacyConfig: join(HOME, 'config.json'),
  chats: join(HOME, 'chats'),
  live: join(HOME, 'live'),
  mailbox: join(HOME, 'mailbox'),
  /** Agents outside coding (Claude Code, …) that talk to its sessions through the `coding` command. */
  peers: join(HOME, 'peers'),
  runs: join(HOME, 'runs'),
  /** Addresses of open sessions' control channels (src/control); only the user can read this folder. */
  control: join(HOME, 'control'),
  /** Remote control (src/remote): this computer's keys, linked devices, log; only the user can read it. */
  remote: join(HOME, 'remote'),
  cache: join(HOME, 'cache'),
  logs: join(HOME, 'logs'),
  history: join(HOME, 'history.jsonl'),
  commands: join(HOME, 'commands'),
  skills: join(HOME, 'skills'),
  agents: join(HOME, 'agents'),
  instructions: join(HOME, 'AGENTS.md'),
  tmp: join(HOME, 'tmp'),
};

let ensured = false;
export function ensureDirs(): void {
  if (ensured) return;
  // Chats and settings are the user's own: a home made now is closed to other users of the computer.
  const made = mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  if (made && process.platform === 'win32') closeToOthers(paths.home);
  for (const d of [paths.home, paths.chats, paths.live, paths.mailbox, paths.peers, paths.runs, paths.cache, paths.logs, paths.tmp]) {
    mkdirSync(d, { recursive: true });
  }
  ensured = true;
}

/** Project-local config directory name (inside the working directory). */
export const PROJECT_DIR = '.coding';
