# How coding looks and behaves

For whoever makes coding for another system. The iPhone app (`ios/`) is the original: it was tried on a real phone for
days, and most of what is odd in its code is there because something else felt wrong. This folder holds what can be said
without reading Swift.

| | |
|---|---|
| [`tokens.json`](tokens.json) | colours, sizes, corners, fonts, motion |
| [`icons/`](icons) | the mark and the app's icons for Android, macOS and the web, drawn by `node design/icons.mjs` |
| [`symbols.md`](symbols.md) | every small icon, with its name on Apple systems and in Material Symbols |
| [`screens/`](screens) | 51 pictures of the iPhone app, with made-up computers and chats |

Where this and the code differ, the code is right. Say so here then.

The pictures are of 22 to 24 December 2026. One thing has changed since: a new session shows the effort that was chosen last
("High"), where they say "Usual effort".

## The idea

A terminal agent and a chat, in a few quiet screens. **Black and white, as in the terminal. Colour is only for what went well
or wrong.** No brand colour, no gradients, no cards for the sake of cards, no pictures as decoration. What gives it its look is
type, space, and things that move the way a hand expects.

1. **Nothing jumps.** No line that comes and goes above a list, no row that changes its height, no list sorted by what sessions
   are doing. A status is always a few words of one kind in one place. Text flows in evenly, however it arrives.
2. **Labels say what they do.** "Interrupt and send now", not "Flush queue". "How much it thinks", not "Reasoning effort".
   English, short, active, no exclamation marks. An error says what happened and what helps. A button keeps its name through
   the whole way: "Delete chat" asks "Delete "…" for good?", and its button says "Delete chat".
3. **What is used all the time is at the bottom**, near the thumb: Chat or Code, search, new, the message field with the model.
4. **What an agent does is quiet**, what it says is not. Ten commands in a row are one grey line.
5. **What is being approved can be read whole.** Commands and edits wrap and scroll, and the card says when there is more.

## Two halves

On a phone. On a computer coding is the agent itself: see [Adapting it](#adapting-it).

**Chat** talks to any model, with the user's own keys; everything stays on the device. **Code** shows the sessions of the user's
computers. The switch is at the bottom left of the first screen; the app remembers which one was open.

```
first screen ── Settings ── Services, Tools, Without internet, Instructions, Voice, each computer, Add a computer, Keep my data
   │
   ├─ Chat: list of chats ── a chat ── model (sheet), a step (sheet), a picture (whole screen)
   └─ Code: one computer  ── a session, a saved chat, or a new one ── folder, model, session settings, steps (sheets)
```

## The screens

**First screen, Code** (`light-code`, `code-home`). Title "Computers" in the middle, settings at the right. Under the title
the computers side by side in one capsule, all of the same width, with a knob under the chosen one that slides; name and
status in two lines ("On", "2 open", "1 working", "Needs you" in an inverted pill, "Locked", "Off or asleep", "No internet").
With one computer there is no such row: its name is the title and its status the subtitle. More than three scroll sideways.
Then "Open": the open sessions in one group on `card`, newest first; at the right a clock and a spinner while one works, or a
filled pill "Approve", "Answer" or "Review" when it waits. Under it the saved chats by day: Today, Yesterday, Previous 7 days,
then months. Rows have no lines between them. A swipe or a long press deletes, after a question.

**First screen, Chat** (`chat-list`, `light-code` for the bar). The same list without folders. Empty: "Chat with any model" with
two buttons (`chat-first`).

**The bar at the bottom**: a capsule "Chat | Code" with the same sliding knob (168 x 48), space, search, and a filled round button
for new. Search opens above the keyboard (`light-search`).

**A conversation** (`light-conversation`, `code-*`, `chat-*`). Title and a small subtitle in the middle: the folder, "Working 7s",
"Waiting for you" (bold), "Closed". What the user wrote is a bubble at the right; what the model says is plain text over the
whole width, without a bubble, a name or a picture of anybody. Entries are 18 apart. On wide screens the conversation is 760 wide
at most and in the middle. A round button "To the end" shows when one is more than 500 from it.

**Steps** (`code-steps`, `code-step`, `code-running`). Everything between two things the agent says is one line: "Ran 4
commands, read a file ›", with "+12 −3" and "1 failed" in colour. The step that is going on has a line of its own with a light
that goes over the words and a clock, and joins the others when it is done. A tap opens a sheet with all steps, joined by a
thin line; a tap on one shows its command, output or changes. The words are in `StepKind` (`ios/App/Views/Steps.swift`): keep them.

**Thoughts** (`chat-thinking`, `chat-thoughts-open`). While a model thinks: "Thinking 3s ›" and its last lines, 92 high, faded at
the top, with a thin line at the left. When the answer begins they fold up to "Thought for 7s ›"; a tap opens them again.
They fold by their height, and what comes after moves along.

**The message field** (`code-typed`, `chat-new`). One rounded panel (26) that floats over the conversation. The text has the whole
width, one to seven lines; under it plus, the chip with model and effort, the microphone, and the round button. The button
turns from an arrow into a square while a model works and the field is empty. The chip opens a menu: "Change the model", then
"How much it thinks" with a check mark. Plus: photos, camera, files, "Make a picture", "Use tools". While making a picture the
chip is a filled pill "Picture ×" (`chat-picture-mode`).

**Talking** (`code-listening`). A tap on the microphone begins and another ends, or it is held while one talks (longer than
0.45 s). The words show in the field at once. Around the button a ring grows with the voice; plus turns into ×, which discards.

**Queued** (`code-queued`). A message sent while the model works stands above the field, greyed, with a button "Interrupt and send
now" over it, and under it what happens without one. It is not in the conversation: there it would move, and a finger miss it.

**The agent asks** (`code-permission`, `code-question`, `chat-asks`). A card over the message field: the question in bold, what it is
about, the whole command or edit, two buttons of the same width ("Deny" quiet, "Allow" filled), and in grey "Always allow npm
test commands in this session". Something else can be written into the field below ("Or say what to do instead"). One question
with one answer needs one tap. It taps the hand when it comes.

**New session** (`code-new`, `code-opening`). The mark in grey, "Opens in a terminal window on …", the folder as a chip above the
field, model and effort as they were chosen last. After sending: "Opening a window on …", and after 9 s "This takes longer than
usual". The message turns into the first one of the session without a gap.

**Locked** (`code-locked`). Nothing of the computer can be seen, not its chats, not in the list of open apps: one icon, one
sentence, "Unlock". The same form serves for off, no internet, not linked, and an address that is not allowed.

**Settings** (`settings*`, `light-settings`). The form of the system: groups of rows, icon, name, value, arrow, and under a group a
sentence that says what it means. A key is shown while it is written and only as "…a1b2" afterwards.

**Pictures** (`chat-picture`, `chat-picture-whole`). As wide as the conversation, corners 24, a share button in the corner. A tap makes
it grow out of its place to the whole screen; two fingers or two taps bring it nearer, drawing it down closes it.

**Tables** (`code-tables`) lie on the page without a frame: a grey small head, hairlines, columns as wide as they need, and they
scroll sideways over the edge of the screen when there is no room.

## What a model writes

Text, headings, lists, quotes, code, tables, links; drawn as native text, never as HTML. Links open only `http` and `https`.
Pictures in it are not loaded: that would tell somebody that it is being read. Code wraps, and has a button to copy it in its
corner. Inline code lies on `ink` at 10 % with corners 5.5. Long press: "Copy", "Select text".

## Adapting it

Keep: the two halves, black and white, the words, the order of things, steps as one line, the message field, how nothing jumps,
what is asked before something is deleted. Give up: the glass of iOS 26 where there is none. A solid `card` or `panel` with a
hairline and a soft shadow takes its place; do not imitate glass. Use the system's own font, its way back, its menus, its
switches, its dates and its haptics, and make its settings for large text, dark mode and less motion work.

**Android.** Material 3 as the frame, not as the look: colours from `tokens.json` and never from the wallpaper, no coloured bars,
ripples in `ink`. Back is the gesture of the system, predictive. Sheets are modal bottom sheets, menus are dropdown menus, a long
press selects. The bar at the bottom floats over the list and leaves room for the system's own. Edge to edge everywhere.

**macOS, and later Windows.** Another kind of app: not the phone's, but the terminal agent itself (`src/`) in a window. It works in
folders of this computer, with the settings, models and chats of `~/.coding`, and phones link to it. It has no Chat half, no
other computers, and no models of its own. From here it takes the look, the conversation, the steps, the cards, the message
field and the words. The sidebar holds what is new, open sessions and saved chats; the conversation beside it is 760 wide at
most. Steps and what belongs to a session open in a panel at the right or a popover instead of a sheet; settings are the window
of ⌘,. Enter sends, shift-Enter makes a line, Esc stops; ⌘N new, ⌘O a folder, ⌘F search. `/`, `@` and `!` work in the message
field as in the terminal. What needs a swipe or a long press on the phone is a right click here, and something to see under the
pointer. Files, folders and pictures are dropped into the window or pasted.

## The way to the computers

Every app for a phone speaks the same protocol, and nothing on the computers or at the relay changes for a new one:

- `docs/REMOTE.md`: how it works, and **"Security, and what must stay true"**, which holds for every app;
- `docs/IPHONE.md`: the same for an app instead of a page, and what was learned on the way;
- `src/remote/api.ts`, `src/control/protocol.ts`, `src/control/view.ts`: every message, with its types;
- `ios/App/Core/Noise.swift`, `Link.swift`, `Wire.swift`, `Host.swift`, `Mirror.swift`, `Talk.swift`: the device's side, about 1250 lines;
- `test/fixtures/noise-vectors.json`: published examples that the encryption must pass, and `ios/Tests` for the rest;
- `relay/test/chain.test.mjs`: a relay, a computer and a device together on one machine, to try things without a site in use.

The unlock is a signature in the form of a passkey's (`Assertion` in `Link.swift`), made with a P-256 key that the hardware keeps and
that asks for a finger, a face or the code of the device before every use.
