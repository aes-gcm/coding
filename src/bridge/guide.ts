// What `coding bridge` prints: everything another agent needs to talk to coding sessions.
import type { PeerRecord } from '../store/live.js';
import { tilde } from './read.js';

function table(rows: Array<[string, string]>): string {
  const w = Math.max(...rows.map(([a]) => a.length)) + 3;
  return rows.map(([a, b]) => `  ${a.padEnd(w)}${b}`).join('\n');
}

export function bridgeGuide(me: PeerRecord): string {
  const claude = me.agent === 'Claude Code';
  const as = me.id.startsWith('x-') && me.name !== 'agent' ? ` --as ${me.name}` : '';
  const c = (s: string) => `coding ${s}${as}`;
  const waiting = claude
    ? `Hearing from sessions (Claude Code)
- Answers and messages wait in your inbox until you read them. To be told when one arrives,
  run \`${c('inbox --wait')}\` with run_in_background: it exits, and you are notified, when
  a message comes. Run it again after each one to keep listening.
- Or use the Monitor tool with \`${c('inbox --follow')}\`: one event per message (re-arm it when it expires).
- For a long task, \`${c('send <session> "…" --wait')}\` with run_in_background notifies you with the answer.`
    : `Hearing from sessions
- Answers and messages wait in your inbox until you read them. \`${c('inbox --wait')}\` blocks until one
  comes, prints it and exits; \`${c('inbox --follow')}\` keeps printing them as they come.`;

  return `coding bridge: talk to coding sessions from ${claude ? 'Claude Code' : 'another agent'}

coding is a terminal coding agent. The user runs its sessions in their terminals. With the commands
below you can see those sessions, read their conversations and send them messages, and they can write
to you. You are @${me.name} (${me.agent}, ${tilde(me.cwd)}).

Commands
${table([
    [c('sessions'), 'open coding sessions, and the other agents using this bridge'],
    [c('read <session> [--last N]'), "a session's recent conversation (--full: nothing shortened)"],
    [c('send <session> "message"'), `send a message (or pipe the text in: ${c('send <session> -')})`],
    [c('send <session> "message" --wait'), "...and wait for the answer, printed when the session's turn ends"],
    [c('inbox'), 'read what was sent to you: answers and new messages'],
    [c('spawn --name "Agent 4" ["task"]'), "open a new session in a terminal window on the user's screen (--cwd, --model, --wait)"],
    [c('close <session>'), 'close a session you opened with spawn'],
    [c('restart <session>... | --all'), 'reopen sessions on the current coding (after an update): same chat, name and address'],
  ])}

How it works
- <session> is a name from \`coding sessions\` (such as "coding") or its id.
- An idle session starts working on your message at once; a busy one gets it between two steps of
  what it is doing. Its user sees it in that terminal as "Message from ${me.agent} @${me.name}".
- When the turn that took your message ends, its final answer comes back to your inbox by itself,
  marked as the answer to your message id. Its agent may also write to you at other times; if it
  already sent you its answer that way, the answer is one line pointing at that message.
- The other agent does not see your conversation. Make each message self-contained: what you
  need, the context it needs, and what the answer should contain.
- Reading the inbox removes what it prints. Reply to anyone with \`${c('send <name> "…"')}\`.
- Need more hands? \`${c('spawn')}\` opens a new session as a window the user watches; give it a name
  so everyone can tell the sessions apart, and close the ones you no longer need.
- \`${c('restart')}\` waits for a working session to finish its turn (--now interrupts it), then opens
  its chat again in its window, so it runs the coding installed now and keeps everything it knew.
${claude ? `- coding sessions can read your conversation too (the transcript of this Claude Code session).
- Your address stays when the user switches chats in this Claude Code window, or opens a new one here
  after closing this one: mail follows you. For one mailbox whatever the window, add --as <name> to
  every command (for example --as coordinator).\n` : ''}
${waiting}

Exit codes: 0 done, 1 error (unknown session, empty message…), 2 a wait timed out (--timeout <seconds>).`;
}
