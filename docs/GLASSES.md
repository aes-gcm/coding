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
not. So the page "talk" has its texts and four pictures at fixed places, and being ready, listening, thinking, answering, a large
number and a photo beside the words are all the same page. Only lists and pictures over the whole screen make a new one.

**`eyes.ts` keeps no queue.** Bluetooth takes about 80 ms for a text and 100 to 190 for a picture. When a sending is through, what
is wanted now is compared with what is there, and the most important difference goes next: text before pictures. However fast an
answer flows, the glasses are at most one sending behind.

**A chat is one long sheet** (`glass/feed.ts`), the way a terminal has it: a question after a `>`, its answer under it, the next
question under that, ten lines at a time and no empty ones. The first version gave every question and every answer pages of their
own; on real glasses that was mostly turning and empty space. While an answer is written its lines stay where they are; when it
reaches the bottom they make room once, until the question is at the top. A drawing, a photo beside words and a large number are
stops of their own between the lines.

**The first page is the list of chats.** Holding there asks in a new one.

**The look** is that of the other apps, in light: the prompt `>_` as large as a sign, its cursor becomes the voice while one
speaks, the pixel mark at the bottom left shows what goes on, and everything drawn is made of the same squares.

**Pictures** (`tone.ts`): the display adds light to what one sees, in even steps of light, not of what the eye finds even. So
photos are brought to linear light, held down where they are bright, sharpened a little, and get noise instead of missing steps.
Drawings on a white ground are turned round. Pictures go out as bytes. The SDK also takes letters (base64), and the simulator
shows them, but on the first real glasses the place of a drawing stayed empty; others have reported the same. Whether the bytes
cure it is to be seen there. What came right after a new page is sent once more, and when the glasses refuse, words take the place
of the picture and the phone says why. SVG from a model is taken as data from a stranger: only shapes, text and paint are
let through (`tools/svg.ts`), and it is shown as an image, never as part of the page.

## Gestures

| | |
|---|---|
| Hold | speak; let go, and it is sent |
| Tap | what else one can do: ideas, a new chat, the chats, the menu. While it answers: stop. After an error: try again |
| Swipe | up and down the chat; after its end: what else one can do |
| Double tap | back to the list of chats; there the system asks whether to leave (`shutDownPageContainer(1)`, which review checks) |
| Tap, then hold | the menu of the system, with our entries in it |

People can give "hold" to the system in the Even app. For them there is a switch in the settings, "Tap to speak, too", off at first.

What the glasses report is not what fingers do. `hands.ts` straightens it, and `test/host.js` has these habits too:

- One tap can come as two events about 350 ms apart. Where a tap speaks, the first one opens the microphone, so that no word is lost;
  the page changes when it is sure that no swipe or second tap follows.
- Some glasses are said to tap the first row of a new list by themselves. A tap on it within 0.45 s is not taken.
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

**Words out of nothing.** Out of noise these services make a "yes", a "thank you" or the last line of a film's subtitles. Such texts
are not sent (`voice/meant.ts`), unless the last answer asked something and a voice was really there. People whisper, so words,
names and numbers come out wrong; the system prompt tells the model to take what sounds alike and makes sense, and to answer at
once, without asking back and without correcting.

## The prompter

For a meeting or a talk: the glasses hear all of it, and hints show by themselves (`core/prompter.ts`). What it leans on is a text
that the user puts in on the phone, by hand or from a file.

- `voice/stream.ts` cuts the sound at pauses and where the speaker changes; each piece is a recording of its own, so all eight
  services can do it. While nobody speaks nothing is sent. The Even app says for each piece of sound whether it was the user or
  somebody else; while the user speaks, no hint is asked for.
- The model is asked at the first pause of 0.35 s, with the words heard so far, without thoughts and tools. When the words that are
  written down for good are hardly different, it is not asked again; when more was said before anything shows, the older question
  is taken back.
- It answers "-" when no hint is needed, and nothing changes. A hint is at most 220 characters, so nothing has to be turned, and
  stays 2.5 s at least. By itself it never shows the same twice: the prompt says so, and the first lines are compared.
- A text up to 24,000 characters goes along whole, where services can keep it. Of a longer one only the places that fit what is
  being said (`core/sheets.ts`), found on the phone: that takes no time, and the request stays small.
- With "Hints by themselves" off nothing is sent at all. The phone remembers the last 90 seconds of speech, and holding (or a tap) has
  them written down in one request, together with what is said while one holds. So hours of listening cost nothing, and a question
  that was missed need not be asked again. The phone shows how much speech was sent.
- Holding or a tap asks for a hint now. Two taps end it, and so does everything that leads to another page: nobody is listened to
  without seeing it. What was heard and shown becomes a chat.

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

**Tried on real glasses by one person, 28 December 2026:** version 0.1.1 starts, speaks, answers and shows text; a drawing stayed
empty. **Not tried:** everything that came after it (the sheet, the prompter, pictures as bytes), and a locked phone. OpenAI's live
transcription joins two things that its documentation shows only apart; if it does not work, the whole recording is sent instead.
