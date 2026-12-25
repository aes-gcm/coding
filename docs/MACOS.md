# The Mac app

coding in windows instead of a terminal: the same agent, working in the folders of this Mac, with the same settings, models,
keys and chats. It needs macOS 26 on a Mac with Apple silicon.

![A session in a window: the conversation, and the steps of the agent beside it](macos.png)

## Install

`mac/build.sh` makes `mac/build/coding.dmg`. Open it and drag coding to Applications. Nothing else is needed: Node.js and
coding are inside.

The app is signed by nobody, because there is no paid Apple account behind it. A copy that you build yourself opens at once. One that
was downloaded is stopped by macOS the first time ("Apple could not verify…"): click Done, then System Settings, Privacy &
Security, further down "Open Anyway". Once is enough. In a terminal it is `xattr -dr com.apple.quarantine /Applications/coding.app`.

macOS knows an app without a certificate by its exact content. After a new copy it may ask again whether coding may see
Documents or Downloads, use the microphone or send notifications. The answers belong to the app, and also hold for the commands that the agent runs.

At the first start it takes over what the terminal has set up and asks nothing. When there is nothing, it asks for a service and a key.

## One coding, in the terminal and in windows

There is one `~/.coding` (or `CODING_HOME`) and nothing beside it. The app has no list, no settings and no copy of its own; only the
size and place of windows, the size of the text and light or dark are kept by macOS for the app. So the order does not
matter:

- **The terminal first**: the app shows its chats, models, keys, MCP servers, commands, voice and phones.
- **The app first**: a `coding` that is installed later finds everything. The app can add the command itself: Settings, About. That
  is the same installation in `~/.local/share/coding` that `install.sh` makes, and `install.sh` updates it as its own.
- **Both at once**: a change of settings in one is seen by the other without a restart. The windows also show the sessions of
  terminals, live, and can write into them.
- **One chat is never in two sessions.** A chat that is open somewhere is shown from there. "Go On in Terminal" and
  `coding --resume` take an idle chat over from its window, and the window goes on showing it; "Bring It Here from the Terminal" is
  the way back. One that is at work is not torn away: it says so. A terminal with coding 0.2.3 or older does not know this and
  makes a copy of the chat, as it always did.
- **Different versions**: what one does not know in a file, it leaves there.
- **Deleting** the app leaves `~/.coding`, the command and the access of the phone alone. Deleting the program of the terminal
  (`~/.local/share/coding` and `~/.local/bin/coding`) leaves the app working, except that phones need it: turn their access on again.

The newer coding wins: the one inside of the app, or the installed one. Updates are the signed releases that
the terminal gets ([Releases](RELEASES.md)), installed to the same place. The window itself is not updated by them; for that, build and copy the
app again.

## How it works

The app starts one process in the background, `coding --window-engine` (`src/window`), and talks to it in lines of JSON over its
input and output. The messages are those of the phone ([`src/remote/api.ts`](../src/remote/api.ts)) and some more. No port is opened.

Every session is a process of its own, `coding --window-session`: the same `Session` as in a terminal, without the terminal. The engine
reaches it through the control channel, a socket and a key that only this user can read, as it reaches sessions in terminals. That has consequences:

- A window that is closed does not interrupt the agent, nor does an engine or an app that falls over. The engine is started again and shows
  everything as it was. After four falls in a row it stops trying and says what the last words were.
- A session that falls over takes no other along. The window says what happened, and "Go on with the chat" opens it again.
- When the app is quit while agents work, it asks: let them finish, stop them, or stay. Those that finish end by themselves.
- A session that nobody looks at and that has nothing to do ends after half an hour (each takes about 100 MB) and is a saved chat.
- A phone sees sessions in windows like all others. A session that is begun on the phone opens in the app when it runs, otherwise in a
  terminal: the app leaves word of itself in `~/.coding/app.json`.

Started from the Finder, a program does not have the variables of the shell. The engine asks the login shell for them once, so
that `$NAME` in the settings, `git`, `npx` and the like work as in the terminal, and a `CODING_HOME` that is set there holds here too. `npx` for MCP servers is also there without an installed Node.js.

The conversation is drawn by the same code as in the iPhone app (`ios/App/Core`, `ios/App/Views`): `mac/project.yml` lists the
shared files, and `mac/App/Shared` has what AppKit names differently.

## What the terminal can do, and where it is here

Everything in the message field works as there: `/` commands with the same names, also your own; `@` files; `!` a command; ↑ and ⌃R for what was
written before; Esc stops, twice clears the field or goes back; ⇧Tab changes the mode; holding Space talks, when voice is on. Help, Commands and
Keys lists all of it. Pictures and files can be pasted and dropped.

| Terminal | Here |
| --- | --- |
| `coding`, `/new`, `/clear` | ⌘N, a folder dropped on the window or the icon |
| `coding -c`, `-r`, `/resume`, `/sessions` | the list at the left, by day or by folder; ⌘F searches |
| `--model`, `--effort`, `--mode`, `/model`, `/effort`, `/mode`, `/auto`, `/ask`, `/plan` | in the message field, before the session too; `edits` as well |
| `--name`, `/rename` | right click, or Session, Rename |
| `--fork`, `/fork` | Session, Go On in a Copy |
| `/rewind` | ⌥⌘Z, or a right click on a message |
| `/compact`, `/autocompact` | Session, Compact; Settings, Context |
| `/context`, `/cost`, `/status`, `/agents`, `/bashes`, `/memory`, `/mcp` | the panel at the right, ⌘I |
| ctrl+o, the whole transcript | a click on any line of steps: commands, output, changes |
| ctrl+b, a command to the background | ⌘B |
| `/diff`, `/review`, `/init` | ⇧⌘D; as commands |
| `/todos` | under the conversation |
| `/export`, `/copy` | ⇧⌘S, ⇧⌘C |
| `/config`, `/provider`, `/voice`, `/computer`, `/theme` | Settings, ⌘, |
| `/doctor`, `coding update`, `/restart` | Settings, About; Session, Restart |
| `coding remote` with all its commands | Settings, Phone |
| `coding watch` | an agent of the agent opens in the panel |
| `/exit` | ⌥⌘W closes the session, ⌘W only the window |

Not here, on purpose:

- `coding -p`, `--output-format`, `--system-prompt`, `--append-system-prompt` and `coding bridge`, `read`, `send`, `inbox`, `spawn`: they are for
  scripts and other agents, and the command does them. Sessions in windows can be reached by them like any other.
- Hooks, rules for permissions, headers of MCP servers: they are written into `settings.json` by hand, in the terminal too. Settings, About opens
  the file, and a change holds at once.
- The colours of `/theme` are for terminals; Settings, General has both.

## Decisions

- **Not from the App Store, and without a sandbox.** The agent runs commands and changes files anywhere, which a sandbox forbids.
- **No question before it works.** Sessions start in the mode of the settings, which is autonomous unless changed.
- **The access of phones is one per computer**, whoever turned it on: the background process `coding remote` runs from the
  installation in `~/.local/share/coding`, never from inside the app. The app makes that installation when it is missing. Nothing about
  the protection is different ([Remote control](REMOTE.md)).
- **Notifications** come when an agent waits or was at work for 15 seconds or longer, and no window of coding shows it. The number on the
  icon is how many wait.
- **A session in a terminal keeps its MCP servers** when they are changed in the app, until it starts again; those in windows take the change over.
- **`node` keeps the signature of its makers**, which allows its compiler what it needs; the app around it is signed ad hoc.

## Work on it

Xcode 26, Node.js, `npm install` in the repository, and `brew install xcodegen`.

- `mac/build.sh project` makes `mac/coding.xcodeproj`. A Debug build has another bundle identifier and uses the coding that `CODING_ENGINE`
  names, as a JSON list: `["/path/to/node","/path/to/bin/coding.js"]`. Give it a `CODING_HOME` of its own.
- `mac/test.sh` runs the tests of the window: a real engine and real sessions, a model that is scripted (`mac/Tests/model.mjs`), and folders
  that are deleted afterwards. The engine has its own in `test/window.test.mjs`.
- With `CODING_DRIVER=<folder>` a Debug build does what a file in there says and takes pictures of its own windows (`mac/App/Debug.swift`).
  So it can be looked at without the mouse, the keyboard or the screen of anybody.
- A program in `~/Desktop`, `~/Documents` or `~/Downloads` makes macOS ask before the app may read it. Keep the coding of `CODING_ENGINE` elsewhere.
- `mac/bring.sh` fetches one known version of Node.js, checked by its sum. For a newer one change both lines.
- What is changed in `ios/App` changes both apps: run the tests of both.
