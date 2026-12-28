# coding for the glasses

A voice assistant for the Even Realities G2: hold a temple or the ring, ask, let go, and read the answer in front of your eyes.
It talks to any model with the user's own key. It has nothing to do with the terminal agent, with computers or with sessions; it
shares the name, the look and the ideas. The code is in [`glasses/`](../glasses), the privacy policy in
[GLASSES-PRIVACY.md](GLASSES-PRIVACY.md).

```
cd glasses && npm install
npm run dev                     the page, in a browser or in Even's simulator
npm test                        builds, then everything against imitated glasses and services
node scripts/pack.mjs           coding.ehpk
node scripts/pack.mjs --own     coding-own.ehpk, with addresses of one's own (own.json, see own.example.json)
```

## How it is made

An app for the G2 is a web page inside the Even app on the phone. The glasses are only its screen, its touch pads and its
microphone. So there is one program for both: `src/core/app.ts` holds the chat, `src/glass/` shows it on the glasses, `src/phone/`
on the phone. TypeScript and Vite, Even's SDK and its font measures; no framework, no other packages.

| | |
|---|---|
| `src/core/` | settings, chats, what is kept, requests, one answer from question to last word (`talk.ts`) |
| `src/providers/` | the four ways that services talk: Anthropic's Messages, OpenAI's Responses, Gemini's own, and chat completions |
| `src/voice/` | the microphone, the level of the voice, and eight services that write down speech |
| `src/tools/` | what a model may use: drawing, photos, pictures, the web, Wikipedia, weather, place, memory, MCP servers |
| `src/glass/` | pages, gestures, pictures as light, and the driver that keeps the glasses up to date |
| `src/silent/` | the keyboard for the ring, with its word lists |
| `src/words/` | thirteen languages |

There is **no server of ours**. The services let a web page call them, so the phone talks to them directly.

## The screen

576 by 288, one colour, 16 levels of light, black is see-through. One font, 27 pixels a line. What the font lacks disappears
without a word, so every string is cleaned, measured and broken into lines by `glass/type.ts` first.

**One page carries nearly everything.** Making a new page flickers; changing a text or a picture on the page that is there does
not. So the page "talk" has two texts and four pictures at fixed places, and being ready, listening, thinking, answering, a large
number and a photo beside the words are all the same page. Only lists and pictures over the whole screen make a new one.

**`eyes.ts` keeps no queue.** Bluetooth takes about 80 ms for a text and 100 to 190 for a picture. When a sending is through, what
is wanted now is compared with what is there, and the most important difference goes next: text before pictures. However fast an
answer flows, the glasses are at most one sending behind.

**The page that is read never moves.** A page that was full stays as it is; what comes later makes more pages. A picture that
arrives after the words gets a page of its own at the end.

**The look** is that of the other apps, in light: the prompt `>_` as large as a sign, its cursor becomes the voice while one
speaks, the pixel mark at the bottom left shows what goes on, and everything drawn is made of the same squares.

**Pictures** (`tone.ts`): the display adds light to what one sees, in even steps of light, not of what the eye finds even. So
photos are brought to linear light, held down where they are bright, sharpened a little, and get noise instead of missing steps.
Drawings on a white ground are turned round. SVG from a model is taken as data from a stranger: only shapes, text and paint are
let through (`tools/svg.ts`), and it is shown as an image, never as part of the page.

## Gestures

| | |
|---|---|
| Hold | speak; let go, and it is sent |
| Tap | speak, tap again or be silent to send. While it answers: stop. After an error: try again |
| Swipe | turn the page; back also goes into earlier questions. After the last page: what to do next |
| Double tap | back; on the first page the system asks whether to leave (`shutDownPageContainer(1)`, which review checks) |
| Tap, then hold | the menu of the system, with our entries in it |

People can give "hold" to the system in the Even app, so nothing depends on it.

What the glasses report is not what fingers do. `hands.ts` straightens it, and `test/host.js` has these habits too:

- One tap can come as two events about 350 ms apart. The first one opens the microphone, so that no word is lost; the page changes
  when it is sure that no swipe or second tap follows.
- One long swipe comes as several, sometimes with a touch in it. The first one counts, then there is quiet for 0.6 s.
- A release can get lost: 12 s of silence end a held recording.
- FOREGROUND events come from the menu, from notifications and from the question whether to leave. Nothing is closed because of them.
- Swipes do not say whether they came from the ring or a temple.

These were measured by others on real glasses, and we have not repeated them: the notes "even-g2-field-notes" (CC0), the findings
of the Matic kit (MIT) and [even-g2-notes](https://github.com/nickustinov/even-g2-notes).

## Speaking

The recording begins at once and is always kept whole. Where a service can write while one speaks, it gets the sound live; if the
line breaks, or it does not answer in time, the same recording goes out in one request. If that fails too, a tap sends it again.

A page cannot send headers with a WebSocket. So the way in differs: ElevenLabs and AssemblyAI give a token for a minute, OpenAI
one for ten, Deepgram and Soniox take the key as a subprotocol, Gemini takes it in the address of the socket. Mistral has no way
in for a page, and Groq has nothing live: both get the recording at the end.

"Automatic" takes the first of ElevenLabs, Soniox, Deepgram, AssemblyAI, Gemini, OpenAI, Groq, Mistral that there is a key for.
ElevenLabs does not serve every network. It answers with a redirect then, and the app says so.

## Asking

Services change what they accept. When one refuses a request because of thoughts, search or tools, that part is left out and the
request goes again; what worked is remembered (`providers/ask.ts`). Within one answer everything a service said goes back to it
exactly as it came: signatures and encrypted thoughts are bound to it. In later questions only the words go back, so models can be
changed in the middle of a chat.

The system prompt is short and neutral: a small screen, be brief, no Markdown, use your tools. What the user writes under
"Instructions" comes after it.

**Another address:** the user can type in the address of a service that is not listed, and say which of the four ways it talks. The
page tries it with and without `/v1` and keeps the one that answers. A service that does not list its models gets one by its name.
It has to allow calls from web pages (CORS), like all the others.

**Searching the web:** Anthropic, OpenAI, Gemini 3 and later, xAI, OpenRouter and gpt-oss at Groq search by themselves. The others
get a tool that uses the user's key for Serper, Tavily or Exa, or Exa's open server without one.

**MCP servers:** a page may only reach addresses on the list in `app.json`. Seven open servers are on it. Any other address is
handed to the service of the model, which calls it from its side: that works with Anthropic, OpenAI and xAI, not with the others,
and the settings say so. OpenAI asks before a tool changes something; the other two have no such step.

## Writing without a word

Three ways, the quick one first: a ready question after an answer (and one's own phrases), the field on the phone, whose text
shows on the glasses while one types, and a keyboard for the ring.

The keyboard is a list of the system, whose focus the glasses move by themselves, at once. Five groups of letters, one tap for a
letter, and a dictionary finds the word. Counted on a hundred everyday questions (`node test/silent/count.mjs`), in gestures for
each letter, spaces and sending included:

| | Russian | English |
|---|---|---|
| every letter a row | 10.6 | 10.4 |
| six groups, then the letter in it | 5.6 | 5.3 |
| three groups on swipe up, tap and swipe down, no list | 1.8 | 1.7 |
| **five groups, space among them, "finish the word" at the top** | **2.8** | **2.9** |

Three groups need the fewest gestures and are not what is built. There every letter would go through the phone, one long swipe can
arrive as three, two taps in a row become a double tap, and the gate that catches this allows about one letter in 0.7 s, while
half of the words come out wrong at the first try. In the list one sees where the focus stands before one taps. That is a
judgement from the numbers others measured, not a trial on real glasses: the place to look first if writing feels slow.

With five groups the first guess is right for 74 % (Russian) and 84 % (English) of the words; four groups save 0.1 gestures and
lose 10 %. "Another word" goes through the others, and with the question the model is told which words were guessed and what else
they could be. Names are written letter by letter. Chinese and Japanese are typed in Latin letters and come out in their own
writing. The word lists are under CC BY-SA 4.0, see [`src/silent/words`](../glasses/src/silent/words/README.md).

Tilting the head instead of swiping (Settings, Gestures) is an experiment, off, and never tried on real glasses.

## What is kept, and how safe it is

`bridge.setLocalStorage` is the only place that outlives the app; the page's own storage is emptied. It holds the settings with the
keys, each chat and each picture under a name of its own, as JSON written whole. Settings are written twice. At most 80 pictures
are kept, the oldest go first. **It is not a safe:** keys lie there as plain text, and the settings say so where one is typed in. A
key is never shown again after that, only its last four characters.

Keys go only to the service they belong to. Redirects are not followed.

## Languages

English, Russian, Spanish, French, Chinese, Japanese, German, Italian, Portuguese, Korean, Ukrainian, Polish, Turkish, for the
glasses and the phone. The store takes only `en de fr es it zh ja ko` in `supported_languages`, so the other five are not in
`app.json`; inside the app they are chosen by the language of the phone or by hand like the rest. `node scripts/words-check.mjs`
measures that everything fits. Answers in writing that the font lacks (Arabic, Hebrew, Hindi, Thai) are drawn by the phone and
shown as pictures.

A new language: a file in `src/words`, a line in `src/words/all.ts` and in `src/words/index.ts`, and a word list.

## The store

- `app.json` is written by `scripts/manifest.mjs` from the addresses in the code. Review looks for addresses in the built files that
  are not on the list; `scripts/addresses.mjs` does the same after every build and also finds those that nobody uses any more. An
  address typed by the user is data, and is only ever sent to the model's service.
- `node scripts/pack.mjs --shop <folder>` makes the package, the icon, the background and the texts of `shop/`. The pictures come from
  `node test/simulator.mjs <evenhub-simulator> <language>`.
- Besides the exact addresses the list has a `*`, for the address that a user types in. Even's documents say that stars are not
  supported and that a page cannot reach any address it likes. Published apps have `*` or `https://*.ts.net` on their lists
  all the same, and whether the phone or only the review looks at the list is an open question
  ([evenhub-templates#1](https://github.com/even-realities/evenhub-templates/issues/1)). **Not tried on a phone yet.** Where it is
  blocked, the page says that the address cannot be reached, and the exact addresses go on working. The tests run without the star,
  so that a forgotten address is still noticed.
- The `package_id` cannot be changed after the first upload.

## Tests

`test/host.js` imitates the Even app and the glasses at the place where the SDK talks to them. It is as slow as the real ones, has
their bad habits, and notes every breach of their limits. `test/services.mjs` imitates all services in their own formats, with
errors, broken lines and slowness. The page runs as it is packed, in a browser without a window; requests that are not on the
list in `app.json` fail as on the phone.

`test/harvest.mjs` fetches the glasses' font from Even's simulator, so that pictures of screens are exact; it stays out of the
repository because it is not ours. `test/simulator.mjs` walks through the app in the simulator itself, with a made-up microphone.

**Not tried:** real glasses, a real ring, the Even app on a phone, a locked phone, and any service with a real key. OpenAI's live
transcription joins two things that its documentation shows only apart; if it does not work, the whole recording is sent instead.
