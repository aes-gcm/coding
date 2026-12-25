# The Android app

A native app (Kotlin, Jetpack Compose, Android 12 or newer, 64-bit ARM) that is as close to [the iPhone app](IPHONE.md) as Android
allows: the same two halves, screens, words and behaviour.

- **Chat**: talk to a model of any service that speaks like OpenAI or Anthropic, or to one that runs on the phone itself; with
  photos, files, tools, dictation, and pictures drawn by a service.
- **Code**: the sessions of one's computers, as in the web app ([Remote control](REMOTE.md)). It speaks the same protocol, so
  nothing changes on the computers or at the relay.

What a feature is for and how it behaves is written in `docs/IPHONE.md`; here is what is different.

## Installing it

`android/build.sh` makes `android/build/coding.apk`. It needs a JDK (`brew install openjdk@21`) and the Android SDK, whose parts
Gradle fetches by itself once the licences are accepted. Copy the file to the phone and open it there; Android asks once whether
the app it was opened with may install apps.

The file is signed with the key that `~/.config/coding-release/android.properties` names (`file`, `alias`, `password`). **A phone takes
a new version only from the same key**, so the key and its password need a copy in a safe place: without them every phone has to
delete the app, and its chats, to get another one. Whoever has no key gets a debug version, for trying it out.

Models on the phone need llama.cpp, which `android/engine.sh` builds from certain sources, checked by their sum. It needs the NDK
(28 or newer: `sdkmanager "ndk;30.0.16248370"`, or `ANDROID_NDK_HOME`), `cmake` and `ninja`; the result stays in `android/Engine`, so
that the NDK is needed only once. Without it the app is built all the same, and does not mention models on the phone.

Linking a computer: `coding remote link` there, then scan the code, or paste the address that a linked device shows.

## Security, and what must stay true

What `docs/REMOTE.md` and `docs/IPHONE.md` say holds here as well. In the terms of Android:

1. **The unlock** is signed with a P-256 key in the Android Keystore (`Finger.kt`), in a chip of its own (StrongBox) where there is
   one. It cannot be read out, Android asks for a finger, a face or the code of the phone before every single use, and it is gone when
   the lock of the screen is turned off. Because one question gives one signature, computers at different relays ask one after another.
2. **The key of the connection** (X25519) and the services with their keys lie in files that are closed with an AES key of the
   Keystore (`PhoneSeal`). If Android has dropped that key, the files cannot be opened by anybody: the app begins anew then.
3. **No backups**: `allowBackup` is off, and `xml/backup.xml` leaves everything out of the cloud and of a move to a new phone.
4. **The list of open apps** shows nothing of what was being read: no picture is taken from Android 13 on; before that the
   window is a secure one, which also means no screenshots.
5. Nothing of a computer is kept: a locked one is forgotten at once, after 15 minutes at the latest.
6. **Plain http** works only within the own network. Android can only allow or forbid it as a whole, so the app itself refuses the rest
   (`plainOnlyAtHome` in `Http.kt`, and in the browser of `Web.kt`). From Android 17 on it asks before it talks to the own network.
7. The key of a service goes only to its address; an answer that sends elsewhere is not followed.
8. Pages are read, and JavaScript is run, in a WebView without cookies whose traces are deleted after every use. Widgets can say to the
   app how high they are, and nothing else.
9. What a model writes is drawn as text by a reader of our own (`Markdown.kt`). Links open only to the web; pictures in it are not loaded.

## What is different from the iPhone app

- **Reminders.** Android has no list that all phones share. The app keeps one of its own (Settings, Tools, Reminders) and rings by
  itself, also when it is closed and after the phone was started anew.
- **Health** comes from Health Connect, **the calendar** from that of the phone, places from OpenStreetMap (Nominatim), the weather
  from Open-Meteo, as there.
- **Dictation** on the phone is Android's own. Where a phone cannot do it by itself, Android may send the sound to its maker; Settings,
  Voice says which of the two it is. It ends after every pause and is begun again, until one is done.
- **Keep my data** is a folder of one's choice with the chats, and, closed with a password, the services with their keys, tools and
  memory. Android deletes the keys of an app together with it, so there is no way without a password; without one only the chats are
  kept. Computers have to be linked again after a new installation, and models are not in the folder.
- **Pictures are drawn by services only.** The model that draws on the iPhone is not here yet, and the app does not offer it.
- **PDFs** are read by Android itself: from version 15 on, and on older ones that got its newer parts.
- Shortcuts (hold the icon): New chat, New session, Talk to coding. Other apps can share pictures and texts with it.
- An answer or a download goes on when the app is left (`Work.kt`); Android shows a notification meanwhile.
- No notifications from the computers, as on the iPhone. The web app has them.

## How it is made

One module, `android/app`. Its files are named as those of the iPhone app, and do the same: `core` (the protocol, the state, services,
tools), `ui` (pieces), `screens`. State is that of Compose, and is changed on the main thread only.

Libraries: AndroidX (Compose, Navigation 3, CameraX, Health Connect), OkHttp, ZXing for reading the code of a computer without the
services of Google, and of Bouncy Castle only X25519, which Android itself has from version 13 on. No services of Google.

- The small icons are files of Material Symbols, one for each (`design/symbols.md`), not a font.
- `Thread.kt` is a lazy list: Android measures its entries as they are, so nothing is guessed. `Keeper` glides after the end.
- More models: a list like `LocalModel.known`, as JSON, in `app/src/main/assets/own-models.json` (not in the repository).
- llama.cpp is built once for every generation of processors, and picks the best one for the phone when it starts. It runs on the
  processor, not on the GPU.
- Built with JDK 21 and little memory on purpose (`gradle.properties`).

## Tests

- `cd android && ./gradlew :app:testDebugUnitTest`: the encryption against the published vectors, the unlock, the copy of a session,
  Markdown, services, what is saved and kept, tools, and how models on the phone are spoken to.
- `node android/test/chain.mjs` (after `npm ci` here and in `relay`, and `node scripts/build-test.mjs`): the app's code against the real
  relay and a real computer: the code is scanned, the phone linked, a session opened, a command allowed, dictated, locked and unlocked,
  a chat deleted.
- On an emulator reach a relay on the computer with `adb reverse`, and not by `10.0.2.2`: the unlock is signed for the address of the
  site. `adb emu finger touch 1` is the finger. A debug version takes `--es clip "…"` with its start, and puts it into the clipboard.
