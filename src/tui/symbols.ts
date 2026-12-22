// Glyphs and key names that differ on Windows.
//
// Windows Terminal draws a character its font lacks from a fallback font. For emoji-capable ones that
// font is Segoe UI Emoji, which paints them in its own colours whatever the text colour is: ⏺ became a
// blue picture, one spinner frame (✳) a green one, ⏸ and ☑ coloured boxes. On Windows the glyphs are
// ones Cascadia Mono has, or ones no emoji font colours, so they take the theme's colour.
//
// Node reads the Windows console through libuv, which turns key events into bytes itself: Shift+Tab
// arrives as Tab and Shift+Enter as Enter, and Windows Terminal keeps Alt+Enter and Ctrl+V for itself.
// Hints there name keys that do arrive.

export function glyphs(windows: boolean) {
  return {
    /** Marks a reply or a tool call in the transcript. */
    bullet: windows ? '●' : '⏺',
    /** The working spinner: a star that grows and shrinks. */
    spinner: windows ? ['·', '✢', '✱', '✶', '✻', '✽', '✻', '✶', '✱', '✢'] : ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'],
    /** Plan mode's badge. */
    pause: windows ? '‖' : '⏸',
    /** The todo in progress. */
    doing: windows ? '■' : '◼',
    /** A ticked task in markdown. */
    ticked: windows ? '✓' : '☑',
    /** Arrows around a value that ←/→ change. */
    prev: windows ? '◂' : '◀',
    next: windows ? '▸' : '▶',
  };
}

export function keyNames(windows: boolean) {
  return {
    /** Cycles the permission mode. */
    mode: windows ? 'alt+m' : 'shift+tab',
    /** A new line in the prompt. */
    newline: windows ? 'ctrl+enter' : 'shift+enter',
    /** Every way to get a new line, for /help. */
    newlines: windows ? 'ctrl+enter · ctrl+j · \\⏎' : 'shift+enter · alt+enter · ctrl+j · \\⏎',
    /** Pastes an image from the clipboard. */
    image: windows ? 'alt+v' : 'ctrl+v',
  };
}

export const SYM = glyphs(process.platform === 'win32');
export const KEYS = keyNames(process.platform === 'win32');
