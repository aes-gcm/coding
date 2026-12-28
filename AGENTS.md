# Working on coding

- `npm install`, `npm run typecheck`, `npm test`; the relay has its own: `cd relay && npm ci && npm test`. All of them pass
  before anything is pushed. A fixed bug gets a test that failed before.
- Tests and experiments use a scratch `CODING_HOME`, never the real `~/.coding`: it holds keys and chats. Importing from
  `build-test/` in a script of your own does not set one. No test opens real terminal windows.
- What people read in the program is in English, short, and says what to do next. Black and white; colour only for meaning.
- State is JSON or JSONL files, written whole or not at all (`src/util/fsx.ts`). No database, no locks.
- The system prompt stays short and neutral: no moralizing, no restrictions of its own. What the agent may do is set by the
  permission mode, and the default is to work without asking.
- macOS, Linux and Windows. What only one of them needs is behind a check of `process.platform`.
- The iPhone app is in `ios` (Swift, no packages; llama.cpp and stable-diffusion.cpp as libraries): `docs/IPHONE.md`. What the computers say to it and to the page is
  `src/remote/api.ts`; a change there must not break apps that are installed already.
- The Mac app is in `mac` (Swift, no packages): windows for the coding in `src`, through `src/window`. It shares files with `ios`
  and everything in `~/.coding` with the terminal: `docs/MACOS.md`. Tests: `mac/test.sh`.
- The Android app is in `android` (Kotlin, Compose; llama.cpp as a library): `docs/ANDROID.md`. It follows the iPhone app, file by file.
  What changes in one of them belongs into the other.
- The app for Even G2 glasses is in `glasses` (TypeScript, Vite, Even's SDK): `docs/GLASSES.md`. A voice assistant of its own; it shares
  nothing with `src`. Tests: `cd glasses && npm test`.
- How the apps look and behave, with sizes, icons and pictures: `design/README.md`. An app for another system follows it.
- Remote control and updates give access to the whole computer. Before changing them read "Security, and what must stay
  true" in `docs/REMOTE.md`, and `docs/RELEASES.md`.
- No keys, tokens, addresses or personal data in the repository, in tests, or in pull requests.
