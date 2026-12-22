# Native Windows support

coding is developed on macOS; Linux and WSL2 behave like macOS. It also runs natively on Windows 10/11, in Windows
Terminal (PowerShell or cmd), with Git Bash for shell commands. This file says how that works, how it was checked, and
what is still open. Nothing here changes behaviour on macOS or Linux: every Windows path is behind
`process.platform === 'win32'`.

## Setup on Windows

`install.ps1` installs a release (see the README). To work on coding itself:

- Node.js 22 LTS or newer. `npm test` passes the glob `test/*.test.mjs` to `node --test`, which expands it itself on Node 21+, since cmd.exe does not.
- Git for Windows (`winget install Git.Git`), which provides Git Bash. It need not be on PATH: coding finds it (see below).
- Optional: ripgrep (`winget install BurntSushi.ripgrep.MSVC`; search has a slower fallback), ffmpeg (`winget install Gyan.FFmpeg`, for voice).
- `git clone https://github.com/aes-gcm/coding && cd coding && npm install`. `prepare` builds `dist/coding.js`.
- Commands:
  - `npm run typecheck`
  - `npm test`: tests build into `build-test/` and use a throwaway `CODING_HOME` from `test/setup.mjs`.
  - `npm link`: puts `coding` on PATH (`coding.cmd`, and `coding.ps1` for PowerShell).
- PowerShell runs `coding.ps1`, which the default execution policy on Windows clients (Restricted) refuses. Either allow local scripts (`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`) or run `coding.cmd`.
- Never point tests or experiments at a real `%USERPROFILE%\.coding` that holds someone's keys. Set `CODING_HOME` to a scratch folder.

## How it works on Windows

- **Shell: Git Bash, never WSL** (`src/util/shell.ts`). Order: the `bash.shell` setting; `CODING_GIT_BASH_PATH`;
  `bin\bash.exe` next to `git` on PATH; `%ProgramFiles%\Git\bin\bash.exe`; `%LocalAppData%\Programs\Git\bin\bash.exe`.
  `System32\bash.exe` and `WindowsApps\bash.exe` (WSL) are skipped. Without Git Bash the Bash tool, `!command`,
  hooks and !`…` in custom commands say so and how to install it. The Bash tool, `!command`, hooks, !`…` and the
  external editor all use it, and the system prompt tells the model the shell is Git Bash.
- **cd persists**: the command records `pwd -W`; `/c/…`, `C:/…` and `/tmp/…` are read back as Windows paths. The file
  tools also accept `~\…`, `/c/…` and `/tmp/…`.
- **Stopping commands**: Git Bash runs a command by fork and exec, so the command's Windows parent is a process that
  has exited and `taskkill /T` from the shell does not reach it. Each script first writes its MSYS pid; Esc, timeouts,
  KillShell and hook timeouts stop that Git Bash process group (`kill -9 -- -PID`) and then the tree by parent ids.
  A session that exits also stops its running command (on POSIX, process groups do this).
- **Commands get a hidden console of their own** (`windowsHide`): nothing they start can read keys from the TUI's
  console or flash a window.
- **Output**: CRLF from Windows programs reaches the model as LF, as from Unix tools.
- **Search**: `rg`/`rg.exe` on PATH, then the winget, scoop and Chocolatey folders. Paths come back as Windows paths
  relative to the working folder; CRLF does not leak into results. The fallback (fast-glob) gives the same paths.
- **Permission rules** (`Edit(src/**)`, `Read(.env)`) match Windows paths: `\` and `/` alike, any drive-letter and
  file-name case. Without this, a deny rule did not apply on Windows.
- **New windows** (`coding spawn`, `restart`, sub-agent viewers): a new Windows Terminal tab (`wt -w 0 nt`), else a
  console window (`cmd /d /s /c "start …"`, every argument quoted for cmd). `CODING_HOME`, `CODING_SPAWN`,
  `CODING_SPAWNED_BY` and `CODING_ADDRESS` go on coding's own command line as `--env NAME=value`
  (`src/cli/launch-env.ts`, read on Windows only, before any other module loads), because whether a new tab gets the
  caller's environment depends on the terminal and its version. `;` is escaped as `\;` for wt, which otherwise starts
  a second tab at it.
- **close and restart**: Windows has no SIGTERM (`process.kill` is TerminateProcess: no cleanup, exit code 1, and
  Windows Terminal keeps a tab open after a failure). So the session is asked to stop by itself: a `.stop` file in its
  inbox, which it handles like SIGTERM, with exit code 0, so its tab closes. It is killed only if it has not stopped
  within 6 s. Whether a session is running the `restart` command itself is found from the process table (PowerShell
  `Get-CimInstance Win32_Process`).
- **Atomic writes** retry the rename for up to 2 s: Windows refuses to replace a file while another process has it
  open (a session reading the registry, a virus scanner), and heartbeats of live sessions were lost that way.
- **MCP stdio servers** use coding's own transport on Windows too: a `.cmd`/`.bat` (npx, npm shims) runs through
  `cmd.exe` with its arguments escaped for it, exit codes and stderr are reported, and close stops the server's tree.
  On exit, the trees of servers still running are stopped (Node's job object only takes the servers themselves).
- **Voice**: ffmpeg with dshow; ffmpeg's whole tree is stopped (Chocolatey's and scoop's `ffmpeg.exe` are shims that
  start the real one). Space is always held to talk (`holdToTalk`): a tap types a space, also while the transcript is
  on its way. With "press to start/stop" set for Space, every space typed started a recording; `/voice` now offers
  "hold space" or "press f5".
- **Computer use**: Cua Driver (Windows installer: `irm https://cua.ai/driver/install.ps1 | iex`). munim-computer-use
  is shown as macOS-only.
- **Private folders** (`src/util/win.ts`): Windows has no file modes, so a new home folder, and `control` and `remote` in it,
  get an access list with only the user, the system and its administrators.
- **Remote control** starts with the login from a scheduled task without a window: see "On Windows" in `docs/REMOTE.md`.
- `ttyOfPid`, `closeTerminalWindow` and `runInTerminalTab` are macOS-only and return nothing on Windows: restart then
  opens a new tab, and the old tab closes because the session exits with code 0.
- **Keys** (`src/tui/terminal.ts`, `src/tui/symbols.ts`): Node reads the Windows console through libuv, which turns
  key events into bytes itself, not the bytes a terminal sends. Backspace arrives as BS and Ctrl+Backspace as DEL (a
  terminal sends the opposite, so Backspace deleted a whole word); F1–F5 arrive as `ESC [ [ A`…`E` (they typed a
  letter). Shift+Tab arrives as Tab and Shift+Enter as Enter, and Windows Terminal keeps Alt+Enter and Ctrl+V for
  itself. So on Windows: Alt+M switches the mode (Alt+P picks the model), Ctrl+Enter (or Ctrl+J, or `\` before
  Enter) starts a new line, Alt+V pastes an image, and the hints, `/help` and `--help` name these keys. Should a later
  Node pass the terminal's bytes through, the first key only a terminal sends (Home as `ESC [ H`, Shift+Tab as
  `ESC [ Z`…) makes DEL a plain Backspace again; BS is never a word on Windows.
- **Pasted images** (`src/tui/image-files.ts`): the console host drops the bracketed paste marks for a program that
  reads keys through libuv, so a file pasted or dropped into the window arrives as its path, typed at once. Such a
  burst that is the full path of an image (or several paths) becomes `[Image #n]`; names may hold spaces. Alt+V also
  takes image files copied in Explorer.
- **Symbols**: Windows Terminal draws a character its font lacks from a fallback font, and for emoji-capable ones that
  is Segoe UI Emoji, in its own colours: `⏺` was a blue picture, the spinner turned green on `✳`, `⏸` and `☑` were
  coloured boxes. On Windows they are `●`, `✱`, `‖` and `✓` (and `■`, `◂ ▸` instead of `◼`, `◀ ▶`, which Consolas
  lacks): glyphs Cascadia Mono has, or ones no font colours, so they take the theme's colour. macOS and Linux keep
  theirs.

## Checked on

Windows 11 Pro 23H2 (build 22631), Windows Terminal 1.25.3131.0, PowerShell 5.1, Node.js 22.15.1, Git for Windows
2.51.0 (bash 5.2.37), ffmpeg 8.1 (Chocolatey), ripgrep 13.0.0 and without ripgrep.

- `npm run typecheck`, and `npm test`: all tests pass, none skipped (voice included, with ffmpeg on PATH).
- The TUI in a ConPTY (the layer Windows Terminal uses) with a headless xterm as the screen and a local mock model:
  startup and logo, typing (Cyrillic, emoji), arrows/Home/End, Up for history, Ctrl+C (clear, then exit), Esc
  stopping a running command, Ctrl+B moving it to the background, KillShell, bracketed paste (multi-line stays in the
  editor), resize, Ctrl+G with `EDITOR` set to a quoted path with spaces, `!command`, and the terminal restored on exit
  (bracketed paste off, cursor shown).
- In Windows Terminal itself: `coding spawn` (also from a folder named `proj; semi & amp`), `send`, `inbox`, `read`,
  `restart` (idle; busy, which waits for the turn; `--now`, which stops the running command), `close`, a session
  refusing to restart itself, Ctrl+X opening a sub-agent viewer tab that follows the agent live and closes on `q`.
  Tabs were read and typed into through the console API (`AttachConsole`, `ReadConsoleOutputCharacter`,
  `WriteConsoleInput`), and listed through UI Automation. The console fallback (no `wt` on PATH), with `&`, `%PATH%`,
  `^`, quotes and parentheses in the folder and the name: on Windows 11 the console window is itself handed to Windows
  Terminal (the default terminal setting).
- MCP: a server behind a `.cmd` shim (relative path and on PATH), with `a&b`, `50%`, `say "hi"`, `x^y`, Cyrillic and a
  trailing `\` as arguments (all arrive unchanged); a missing command ("Command not found"); a crash (exit code and
  stderr reported); close and session exit stop the server and its child.
- `coding.cmd` from cmd and PowerShell after `npm install -g` into a scratch prefix; `coding.ps1` under Restricted.
- Keys as Windows Terminal's console host delivers them (key records written with `WriteConsoleInput`, so the
  modifier state is real): Backspace deletes one character, Ctrl+Backspace, Alt+Backspace and Ctrl+W a word, Ctrl+Z
  undoes, Ctrl+H and a terminal's DEL delete one character, Home/End, F1/F5 type nothing, Ctrl+Enter starts a new
  line, Shift+Tab does not switch the mode and Alt+M does (auto → ask → plan → auto), `/help` names the Windows keys.
  Which glyphs Segoe UI Emoji colours was read from the fonts' `cmap` and `COLR` tables; the TUI's output was checked
  to contain none of them.
- The model list of the first-run wizard and `/provider` against a mock `/v1/models`: ticks shown as `[✓]`, the hint
  saying what Enter will do (the ticked models, or the highlighted one when none is ticked), exactly the ticked models
  saved, and removal of the ticked model only.
- Image paths pasted through ConPTY: quoted, bare, two at once, Cyrillic and spaces in the name; a missing file stays
  text. The Explorer file list was read with a stand-in `Get-Clipboard`.
- Voice keys, with timed key records, a stand-in `ffmpeg.exe` and a local transcription server: a tap of Space types a
  space, holding it listens, releasing it stops and puts the text in the prompt; the same with "toggle" saved.
- Windows Terminal 1.25 does give a new tab (`wt -w 0 nt`) the caller's environment, in a new window and in a running
  one. The values go on the command line anyway, for other versions and for the console fallback.

## Still open

- Only Windows 11 23H2 and Windows Terminal 1.25 were tried. Windows 10, older Windows Terminal versions, and the
  classic console host as the default terminal were not.
- Recording from a real microphone was not tried (devices are listed through dshow; the tests use a generated source).
- The machine used has UTF-8 (65001) as its console code page. On a system with a legacy OEM code page (866, 437…),
  native programs that print in it (`cmd` built-ins, older tools) may show mojibake in the Bash tool's output; Git
  Bash and its tools print UTF-8. Not checked.
- Git Bash converts arguments that look like Unix paths for native programs: `cmd /c dir /b` needs `//c` and `//b`.
  That is Git Bash's behaviour (`MSYS2_ARG_CONV_EXCL` turns it off), not coding's.
- A session killed after the 6 s grace (it did not handle the stop request) leaves its Windows Terminal tab open with
  an error, as Windows Terminal does for any failed process.
- `!command` runs in the session's folder, not in the folder the Bash tool `cd`'d to; that is the same on macOS.
- Alt+V was not tried with a real image in the clipboard (the clipboard of the machine was left alone); it runs the
  same code as Ctrl+V. The symbols were not looked at on screen: what they look like was read from the fonts.
