# coding

A coding agent for the terminal: small, fast, and with the model you choose. It reads and changes files, runs commands,
searches the web, starts sub-agents in windows of their own, and can be used from a phone.

```
   ▄████████▄    coding
  ██ ▀▄     ██
  ██ ▄▀ ▄▄▄ ██
   ▀██▀▀▀▀██▀
```

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/aes-gcm/coding/main/install.sh | sh
```

Windows 10 and 11, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/aes-gcm/coding/main/install.ps1 | iex
```

No administrator rights are needed. Node.js 22.19 or newer is used if it is there; otherwise the installer brings one for
coding alone. On Windows the agent runs its commands in Git Bash (`winget install Git.Git`).

Then, in the folder of a project:

```sh
coding
```

The first start asks for a provider and a key: OpenAI, Anthropic, OpenRouter and the others of
[models.dev](https://models.dev), a server of your own (Ollama, vLLM, LM Studio), or any address that speaks the OpenAI or
Anthropic format.

> **By default coding does not ask before it changes files or runs commands.** Shift+Tab switches to asking or to planning
> only, `coding --ask` starts that way, and `"mode": "ask"` in `~/.coding/settings.json` keeps it.

On a Mac the same agent also comes in windows, with the same settings and chats. It is not in the App Store: you build it
yourself. [The Mac app](docs/MACOS.md).

## What it does

- **Any model**, switched in the middle of a chat with `/model`, with its own reasoning effort.
- **Chats are kept**: `coding -c` goes on with the last one, `-r` picks one, `/rewind` takes back messages and the changes to
  files, `/fork` tries something else in a copy.
- **Sub-agents** work in the background, each to be watched in a window of its own.
- **MCP servers, hooks, custom commands**, and instructions in `AGENTS.md`.
- **Voice**: hold space and talk (`/voice`; ElevenLabs or OpenAI). It leaves out the "ums" and knows the words of programmers; add your own there.
- **Computer use**: the agent can see and control apps (`/computer`).
- **Without the interface**: `coding -p "task"`, also as JSON.
- **Other agents can work with it**: open sessions can be read and written to, and opened, from scripts and from other
  agents (`coding bridge` prints how).

`/help` in the chat and `coding --help` list the rest.

## From the phone

<p>
<img src="docs/phone-list.png" width="200" alt="Open sessions and saved chats of two computers">
<img src="docs/phone-new.png" width="200" alt="A new session">
<img src="docs/phone-chat.png" width="200" alt="A chat">
<img src="docs/phone-approve.png" width="200" alt="A command that waits for permission">
</p>

`coding remote setup` puts a page on your own (free) Cloudflare account and links your phone with a QR code. From its Home
Screen you see your computers, go on with any chat, talk instead of typing, answer the agent's questions, and start sessions,
which open in a real terminal window on the computer.

Only linked devices get in, with Face ID or a fingerprint. What goes back and forth is encrypted between the phone and the
computer; Cloudflare passes it on and cannot read it. The page lives at a secret address, answers only to the IP addresses
you list, and looks empty to everyone else. [How it works](docs/REMOTE.md).

There is also a native iPhone app, which chats with a model of your own choice as well. It is not in the App Store: you
build it and sign it yourself. [The iPhone app](docs/IPHONE.md). And [an Android app](docs/ANDROID.md), which does the same.

For Even G2 glasses there is [a voice assistant](docs/GLASSES.md) with any model and your own key: hold, speak, read.

## Updates

coding looks for a new release when it starts and every few hours, installs it next to the old one, and says so at the
bottom right. `/restart` goes on with the same chat on the new version. Releases are signed; a release without the right
signature is not installed.

`coding update` does it at once. `"autoUpdate": false` in `~/.coding/settings.json` turns it off.

## Remove it

```sh
coding remote off                                          # if you used it from the phone
rm -rf ~/.local/share/coding ~/.local/bin/coding           # the program
rm -rf ~/.coding                                           # your settings and chats
```

On Windows the program is in `%LOCALAPPDATA%\Programs\coding`, settings and chats in `%USERPROFILE%\.coding`.

## Work on it

```sh
git clone https://github.com/aes-gcm/coding && cd coding
npm install        # also builds dist/coding.js
npm link           # puts this clone's coding on the PATH
npm test
```

[Windows](docs/WINDOWS.md) · [Mac app](docs/MACOS.md) · [Remote control](docs/REMOTE.md) · [iPhone app](docs/IPHONE.md) · [Android app](docs/ANDROID.md) · [Glasses](docs/GLASSES.md) · [Releases](docs/RELEASES.md)

## License

[MIT](LICENSE)
