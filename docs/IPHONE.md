# The iPhone app

A native app (SwiftUI, iOS 26 or newer) with two halves, chosen at the bottom of the first screen:

- **Chat**: talk to a model, with photos and files. Any service that speaks like OpenAI or Anthropic, added with its
  address and key in Settings, Services. It is asked for its models; one that does not list them, or misses one, takes
  names written by hand. A program on the own network (Ollama, LM Studio) works too. And there is a model that runs on the
  phone itself, without internet: Settings, Without internet.
- **Code**: the sessions of one's computers, as in the web app ([Remote control](REMOTE.md)). It speaks the same protocol,
  so nothing changes on the computers or at the relay. Both apps can be used side by side.

<p>
<img src="iphone-code.png" width="200" alt="Open sessions and saved chats of a computer">
<img src="iphone-approve.png" width="200" alt="A command that waits for permission">
<img src="iphone-steps.png" width="200" alt="What an agent did, step by step">
<img src="iphone-queued.png" width="200" alt="A message that waits for the end of an answer">
</p>

A message written while the model is at work waits: an agent reads it at its next step, a chat takes it when the answer is
done. "Interrupt and send now" above it does not wait. The model and how much it thinks are in the message field, in both
halves; what it thinks shows while it does. Talking works in both halves too: Settings, Voice says who writes it down
(this iPhone, ElevenLabs, OpenAI and services like it, or a computer with `/voice`).
In a chat a model can use tools, each of which can be turned off in Settings, Tools: search the web (DuckDuckGo, or Serper,
Tavily, Brave or Exa with a key), read pages and PDFs, send requests as `curl` does, look into the calendar and reminders and
change them, read and write Health, find places and the weather, set notifications, remember things for later chats, run
JavaScript to count, and show small widgets made of HTML. More comes from MCP servers that are reached by an address. The app
asks before something is deleted or sent. Health needs a certificate that includes HealthKit.

It can also have pictures made. A model that talks does not draw: it writes a prompt and hands it to a model that does, chosen
in Settings, Tools, Draw with: one of a service (OpenAI's request for pictures, or a chat that answers with one), or FLUX.2
klein on the phone itself, which needs about 5 GB and a minute or so for each. "Make a picture" behind the plus draws what is
written without a model in between.

Siri and the Action button can start a chat or a session, and other apps can hand over a picture or a text ("Share").

When the app is deleted, iOS deletes everything in it. Who signs it anew from time to time can turn on Settings, Keep my data:
chats, services, computers and models are then also in a folder of the user's own ("coding data", in On My iPhone), which stays.
After the next installation that folder is opened once, and everything is back. The same button ("Open the folder") is there
whenever the app has lost it. It is off unless the user turns it on; turned off again, the folder is deleted.

It is not in the App Store. It does not get notifications: those can be sent only by the owner of the certificate it is
signed with. The web app has them.

## Installing it

`ios/build.sh` (Xcode 26, `brew install xcodegen cmake ninja`) makes `ios/build/coding.ipa`, which is signed by nobody. Then either

- sign it with a certificate of your own (a `.p12` with its `.mobileprovision`) in a signing app on the iPhone. Do not use
  a website that signs for you: whoever signs the app can change it, and it can control your computers; or
- `ios/build.sh project`, open `ios/coding.xcodeproj`, choose your team under Signing and run it. With a free Apple
  account it works for 7 days.

Many certificates are for one bundle identifier only (in the `.mobileprovision`: `application-identifier`, after the team). An
app with another one runs, but iOS gives it no folders, so that "Keep my data" cannot work: Open does nothing, and a folder is
lost with the next start. The app says so there, and shows the right one. Set it in the signing app, or build with
`BUNDLE_ID=the.right.one ios/build.sh`. iOS takes it for another app then, next to the one that is installed.

A new version is installed over the old one if the bundle identifier and the team stay the same; computers, services and
chats stay. With a certificate of another team the old app has to be removed first: turn on Keep my data before. Chats and
models come back then; services and computers have to be added again, as the key that opens them belongs to the team.

Linking a computer: `coding remote link` there, then scan the code. Or, on a device that is linked already: Settings, the
computer, Link another device, copy the address, and paste it in the app.

## Security, and what must stay true

What `docs/REMOTE.md` says about the way in holds here as well. What is different from the page:

1. The code is in the app. Nothing that the relay serves is run or shown, so whoever controls it cannot change the app.
2. The unlock is a signature in the form of a passkey's (`Assertion` in `Link.swift`), made with a P-256 key in the
   Secure Enclave (`Vault.swift`). iOS asks for Face ID or the passcode before the key can be used, the key never
   leaves this phone, and it is gone when the passcode is turned off. The computer checks it as it checks the page's.
3. Keys are in files of the app, not in the keychain: apps signed with the same certificate share their part of the
   keychain, and such a certificate often signs other apps too. The files are closed while the phone is locked, and
   are not part of a backup.
4. Nothing of a computer is kept: a locked one is forgotten at once (`Host.clear`, `Talk.forget`), nothing of its chats is
   saved, and once the app was left, the list of open apps shows only the mark (`Cover`).
5. What a model writes is drawn as text. Links open only to the web, and pictures in it are not loaded: that would tell
   somebody that, and where, it is being read.
6. The key of a service, also of one for speech, goes only to the address it was given for; a redirect elsewhere is not followed. Plain http works
   only within the own network.

7. "Keep my data" (`Keep.swift`) puts a copy outside of the app only when the user turns it on. Keys of services, memory and
   linked computers are in it sealed (AES-GCM) with a key in the keychain of this phone, which iOS keeps when an app is deleted.
   Whoever has only the folder, or only the keychain, has nothing; to open computers the key in the Secure Enclave and Face ID
   are needed as before. Chats and models are readable there, as in the app's own folder. Turned off, folder and key are deleted.
8. What a tool brings back (pages, answers of servers) goes to the model as information, but a model can be talked into things
   by it. So deleting, and requests that send something, ask the user first unless they turned that off. Pages are read in a
   browser without cookies that is new every time. Widgets and calculations run in pages of their own, know nothing of the
   app, and load nothing but libraries from two well-known places.

Chats of the Chat half are saved on the phone only, as files that can be read (`Documents/Chats`). They do not ask for
Face ID, as the app stands behind the lock of the phone.

## How it is made

`ios/project.yml` describes the project, `ios/assets.mjs` draws the icon from the mark of the terminal. No packages, and two
libraries for models on the phone: llama.cpp, of which `ios/engine.sh` fetches one certain published build, and
stable-diffusion.cpp, which `ios/brush.sh` builds from certain sources, as nobody publishes it for iPhones. Both check sums.

- `Core`: `Noise.swift` and `Link.swift` (the protocol), `Wire.swift` (one socket, away from the main thread), `Host.swift`
  (one computer), `Mirror.swift` (one open session), `Talk.swift` (a conversation on the screen, which goes from new, or a
  saved chat, to an open session without leaving it), `Dictation.swift` and `Scribes.swift` (the microphone, and who
  writes down what it hears), `Provider.swift` and `Chats.swift` (the Chat half), `Local.swift` and `Engine.swift` (models on the
  phone), `Phone.swift` (everything together).
- Services want to be asked for thoughts in different ways (`Provider.ways`), and answer 400 to what they do not know. The
  next way is tried then, and what worked is remembered per model.
- `Local.swift` fetches a model in pieces of 64 MB, also while the app is closed, and uses it only when its sum is right.
  `Engine.swift` runs it on a thread of its own. It is loaded with the first question, and the memory is given back two
  minutes after the last answer, or at once when the app is left. iOS allows no work on the GPU in the background: an
  answer waits then, and goes on when the app is back.
- A tool is a `Tool` in `Tools.swift` with its words and a function; `Web.swift`, `Apple.swift` and `Servers.swift` (MCP) hold
  them. `Chats.reply` asks, runs what the model wants, all of one go at the same time, and asks again until it only talks. A
  service that refuses tools is asked without them. What was done is kept in the message as `Step`s.
- After the last message of the user the engine keeps a copy of the changing part of the model's memory. The next question
  starts from there, so only what is new has to be read, however long the conversation is.
- `Signature.swift` sees whether the certificate is for this app. To try the other case in the simulator, give the target an
  entitlements file with another `application-identifier`: iOS 26 refuses folders there just as on a phone.
- `Brush.swift` draws with stable-diffusion.cpp. Its three files are only mapped into memory (0.3 GB instead of 3.6 count
  against the limit), and everything is given back after each picture. The model that talks is put to sleep before.
- Both libraries have ggml inside, in different versions. So `brush.sh` hides everything but the functions of the library.
- The queue ("Interrupt and send now") stands above the message field and not in the conversation: there it moved with the
  text that was being written, and a finger missed it.
- The model on the phone uses tools as well (`Gemma` in `Engine.swift` writes and reads them as its family wants it), but only
  a handful: it is small. Its instructions (`ToolBox.wordsHere`) say in which language to answer and which days come next,
  since it gets both wrong by itself.
- More models: put a list like `LocalModel.known`, as JSON, into `ios/App/Own/own-models.json` (not in the repository)
  before building. The families Gemma 4 and Qwen 3 are known (`Script` in `Engine.swift`), as `.gguf` files.
- What an agent does between two things it says is one quiet line (`Steps.swift`); a tap opens a panel with every step, and
  there each one with its command, output or changes. Tables have a layout of their own (`Table.swift`): SwiftUI's `Grid`
  lays rows of more than one line over each other.
- Nothing jumps: services send text in lumps, `Flow` lets it out evenly; `Keeper` glides after the end of a conversation
  with every frame, and holds the place when older entries come in above. What comes in fades in after what goes has gone.
- A conversation is not a lazy list: heights that are guessed make it jump. Every entry is an object of its own, so new
  text draws one entry again.
- The two libraries are there for real iPhones only: in the simulator a model on the phone says so instead of working.
- The simulator has no keys that ask for Face ID, so there the question is separate from the signature. Try changes of
  `Vault.swift` on a real iPhone.

Tests: `ios/build.sh project`, then `xcodebuild test -project ios/coding.xcodeproj -scheme coding -destination
'platform=iOS Simulator,name=iPhone 17 Pro'`. They cover the encryption against the published vectors, the unlock, the
copy of a session, Markdown, services, what is saved, and the sound.
