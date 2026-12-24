# Remote control

Use the coding sessions of a computer from a phone: see them live, answer the agent, start new ones in real terminal
windows. Works on macOS and Windows 11 (tested) and on Linux (tried on an Ubuntu server without a screen, not on a
desktop). What is different on Windows, and what was not tried there: [On Windows](#on-windows).

## How it works

```
page on the phone  ⇄  relay (Cloudflare Worker)  ⇄  coding remote run  ⇄  open sessions
      web/                    relay/                   src/remote/          src/control/
```

- **Sessions** (`src/control`): each open session listens on a unix socket, or a named pipe on Windows, whose address
  and token are in `~/.coding/control/<id>.json`. A client gets the conversation as it happens and sends requests
  (`protocol.ts`). Permissions, questions and plans can be answered in the terminal or by a client
  (`src/agent/asks.ts`); the first answer wins.
- **The background process** (`coding remote run`, `src/remote/host.ts`) runs in the user's login session. It connects
  out to the relay, follows the sessions (`hub.ts`), and opens windows with the same code as `coding spawn`
  (`actions.ts`, `src/agent/windows.ts`). On Linux without a screen, such as a server, a session opens in tmux, in a
  systemd scope of its own so that it outlives the background process: `tmux ls` lists them, `tmux attach -t <name>` shows one.
- **The relay** (`relay/`) serves the page and passes encrypted frames. It answers only under a secret path and to
  listed addresses; everyone else gets an empty 404.
- **The iPhone app** (`ios/`) speaks the same protocol in place of the page: [The iPhone app](IPHONE.md).
- **The page** (`web/`) is Preact without a framework around it. `node scripts/build-web.mjs` builds it into
  `relay/public`. See [The page](#the-page).

### Security, and what must stay true

The default mode never asks, so reaching a session equals a shell on the computer. The protection is the way in:

1. Phone and computer talk through Noise (`noise.ts`, checked against the published vectors): `KK` for a linked device,
   `IKpsk1` with the one-time secret of the QR code for a new one. The relay sees only encrypted frames.
2. The computer decides, not the relay. Before it has verified a passkey signature (Face ID) made for this very
   connection, or the in-memory ticket of a recent one (15 minutes idle, 12 hours at most), it answers nothing.
3. Links work once, for 10 minutes. The recovery code works once.
4. What the agent writes is never turned into HTML; the page's content security policy allows only its own script.
5. Keys, devices and logs are in `~/.coding/remote`, for the user only (on Windows by the folder's access list). Secrets never go on a command line or into the
   repository; neither do the user's addresses.

6. The record that lets a device in (`~/.coding/remote/devices/<id>.json`) is written once, when it is linked, and never
   again: a removed device cannot come back through a write that was under way. A link is taken by deleting its file.

7. While a computer is locked, nothing of it is in the page: `Host.clear()` drops what it told, and every screen is drawn
   again, those under others too (`App.draw`). Nothing of a chat is ever saved on the phone, nor put into the browser's
   history, which holds only ids. While everything is locked the page also refuses the swipe from the edge: iOS answers
   it with a picture of the earlier screen.
8. What is being approved can be read whole: commands and edits wrap, scroll as one, and the card says when there is more.

Known limits: whoever controls the Cloudflare account can replace the page, so that account needs two-factor sign-in. A
removed device on a listed address still knows the computer's address at the relay and can fill its 16 places there,
which keeps others out but lets it do nothing; remove its address with `coding remote ips`.

## Commands

`coding remote setup [addresses]`, `link`, `devices`, `revoke <number>`, `on`, `off`, `ips`, `recovery`, `log`, `update`,
`invite` and `join` for another computer. `coding remote help` says what each does.

Another computer: `coding remote invite` where it is set up, `coding remote join` on the new one, which asks for the printed
code. Then on the phone: Settings, Add a computer, and the code of `coding remote link`.

## The page

One computer at a time: the choice is at the top and is remembered on the phone (`chosen`). Screens lie on top of each
other (`stack.tsx`) and stay as they were left. `logic.ts` holds what can be decided without a browser. What was learned
on iOS 26.2, in a page on the Home Screen:

- **The whole screen** is `100lvh`, and only if the document is that high. `100dvh`, `position: fixed` and
  `visualViewport` leave out the height of the status bar, which showed as a dead strip at the bottom.
- **Under the status bar** iOS blurs the page, and some 34 points further down than the safe area says (seen on a real
  iPhone, not in the simulator). `--top` stands below that; nothing that is read may be placed by `--safe`.
- **The keyboard** makes only `visualViewport` smaller. A field that gets the focus is moved to the middle of the free
  part by pushing the whole page up. `motion.ts` avoids that by focusing the field while it is far above the page, and
  then follows the keyboard itself. If anything around the field changes just then, iOS pushes all the same.
- **The swipe back** is animated by iOS (`hasUAVisualTransition`), so the page moves screens only for its own button.
- **Animations** begin up to three frames after the element has got its new place. `animate()` keeps the element where
  the animation begins until then.
- **The phone's key**: Safari up to iOS 26.2 saves an X25519 key but gives back null. `db.ts` keeps it encrypted with an
  AES key that cannot be read out. A script in the page could therefore read it, which it could not do before; the key
  alone opens nothing without Face ID.

- **The icon on the Home Screen** opens the address it was made with for ever, with the code that was in it. A device that
  was linked before ignores that code, and so does one that has used it (`spent`).
- **Scanning:** a camera asked for no size gives 640x480, too little for a code of 49 squares. `coding remote link` draws
  the code dark on light in the terminal and also opens it as a picture (`~/.coding/remote/code.png`, for the user only,
  removed when the code is used, runs out, or the command is stopped).

A saved chat is deleted from its panel: hold its row in the list, or "…" in the chat. A swipe on a row would not do, since
it changes the computer. The computer deletes for good, as the terminal's own list does, and refuses a chat that is open.

Nothing may move by itself: no line that comes and goes above a list, no row that changes its height, no list that is
sorted by what sessions are doing.

### Talking to it

The microphone button of the message field (`voice.ts`, `composer.tsx`): a tap begins and another ends, or it is held while
one talks. The page turns the sound into 16 kHz (`take.js` in the audio thread, `Resampler`) and sends it through the
encrypted connection; the computer writes it down (`src/remote/dictation.ts`) with the speech-to-text, key and proxy of
`/voice`, whether voice input is turned on in the terminal or not. The key never leaves the computer.

- The phone keeps the recording until the text is there. If the connection breaks, all of it is sent again at the end.
- A computer without a key, or with an older coding, does not do it; then another connected one does.
- A lock, or leaving the page, ends it: after a lock nothing is kept, otherwise the text goes into the draft.
- iOS makes no click of a finger that stayed on a button for long: the end of a hold is `pointerup`.

## Tests

- `npm test` (root) covers the channel, the encryption, linking, locking and the background process with a stand-in for
  the relay, and the parts of the page that need no browser (`test/web-page.test.mjs`).
- `cd relay && npm ci && npm test` runs the relay in Cloudflare's own runtime (Miniflare), and a device, the relay and
  the computer together over real WebSockets.
- `npm run typecheck` checks the code and the page.
- Try things with a scratch `CODING_HOME` and the local relay of `relay/test/chain.test.mjs`, never with a site in use.

---

# On Windows

`docs/WINDOWS.md` describes the port as a whole; its rules hold here too. Every Windows path is behind
`process.platform === 'win32'`.

## Starting with the login (`src/remote/service.ts`)

A scheduled task, `coding remote control (<user>)`, made from XML with `schtasks`. No administrator is needed. It runs in
the user's own session (a Windows service could not show windows), with their normal rights, on battery too, without a
time limit, and never twice. What was learned by trying:

- **No window:** the task runs `conhost.exe --headless node.exe … coding.js --env CODING_HOME=… remote run --task`. A
  console host without a window shows nothing, not even for a moment. A `wscript` launcher shows nothing either, but it
  is a script file on disk, and Windows Script Host is often turned off by policy and is on its way out.
- **Kept running by a second trigger**, which starts the task every minute unless it runs. `RestartOnFailure` does not do
  it: a program that ends, with whatever exit code, is not a failure to Windows, and `conhost` does not pass the code on
  anyway. So after a crash, an update of coding, or a hand-edited `config.json` the computer is away for up to a minute.
  `coding remote on` and `ips` start it at once.
- **Ending the task ends only `conhost`**, and node would stay behind. `--task` makes the process look every 2 s whether
  its console host is there, and end when it is not. The same flag sends what it prints to `~/.coding/logs/remote.log`.
- **`coding remote off`** removes the task and waits for the process to end by itself, which it does within about 2 s of the
  change of `config.json`. It is killed only after 5 s. Open sessions stay open.
- A task made in a terminal opened as administrator cannot be changed or removed from a normal one. `on` and `off` say so;
  after `off` the task that is left does nothing.
- Windows ends the process without a goodbye when the user logs off, and gives its number to another process soon. An
  old `status.json` is therefore believed only if that process was there when it was written.
- Task Scheduler replaces `%NAME%` in arguments, and there is no way to escape it: a path that holds such a thing is
  refused.

## Keeping awake

A hidden PowerShell calls `SetThreadExecutionState` while the process runs, and looks every 20 s whether there is mains
power. It ends with the process, also when that is killed. `powercfg /requests` (as administrator) shows it.

## Who can read what

Windows has no file modes. `~/.coding`, `control` and `remote` get an access list with only the user, the system and its
administrators when they are made. Without it they would take over whatever the folder around them allows: other
programs sometimes give their own accounts write access to parts of the user's profile, and a
`CODING_HOME` elsewhere on a disk is open to all users. Folders made before this keep the list they have; see it with
`icacls %USERPROFILE%\.coding`. Named pipes can be opened for reading by anyone, but nothing is sent before the token,
and only the user can write one.

## The page

At the root of a drive the folder list offers the other drives. Folders Explorer hides (`$Recycle.Bin`, `System Volume
Information`, old names such as `My Documents`) are left out.

## Checked on

Windows 11 Pro 23H2 (build 22631), Windows Terminal 1.25.3131.0, Node.js 22.15.1, with a scratch `CODING_HOME`, the local
relay (Miniflare) and a stand-in model, through the real scheduled task:

- Windows created by the task and everything under it, recorded with `SetWinEventHook`: none was ever visible.
- From a stand-in phone over the relay: a new session in a new Windows Terminal tab (folder with spaces, `&`, `;` and
  Cyrillic), streaming, a permission answered, restart, close (the tab goes). Without `wt` on the PATH, a console window
  (folder with `&`, `%` and `^`).
- The relay gone and back; the process killed; the task ended; `on` while it runs; an old status with another process's
  number; an update of `dist`; `off` with a session open: nothing of remote control is left, the session goes on.
- The process and a session frozen for 45 s (a stand-in for sleep): connected again within 2 s, the session still listed.
- Creating and removing the task without administrator rights (a restricted token, medium integrity).
- The page in headless Edge with a virtual passkey: linking, Windows paths, drives, opening a session.

## Not tried

- A real log on, sleep, a locked screen, and opening a window when no Windows Terminal is open.
- Windows 10, older Windows Terminal versions, a computer on battery, more than one Windows user at a time.
