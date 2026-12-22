// Everything that moves. Moves are run by the browser's compositor (Web Animations on transform and opacity), so that
// they stay smooth while the page is busy; and there are none for those who asked for less motion.
import { keyboardOf } from './logic.js';

/** The curve of iOS screens and sheets. */
export const CURVE = 'cubic-bezier(.32,.72,0,1)';
/** The curve of the iOS keyboard, a little ahead: the page hears of it one or two frames late. */
export const KEYS = 'cubic-bezier(.25,.85,.2,1)';
export const KEYS_MS = 380;

const less = matchMedia('(prefers-reduced-motion: reduce)');
export const still = (): boolean => less.matches;

const starts = new WeakMap<Animation, () => void>();

/**
 * Safari puts an element to its new place at once and begins the animation up to three frames later, which shows as a
 * flash. So until it is over, the element itself stands where the animation begins.
 */
export function animate(e: HTMLElement, frames: Keyframe[], ms: number, easing = CURVE, id = ''): Animation {
  const first = frames[0]!;
  const keys = Object.keys(first) as Array<'transform' | 'opacity'>;
  for (const k of keys) e.style[k] = String(first[k]);
  const a = e.animate(frames, { duration: still() ? 1 : ms, easing, fill: 'both', id });
  starts.set(a, () => {
    starts.delete(a);
    for (const k of keys) e.style[k] = '';
  });
  a.addEventListener('finish', () => starts.get(a)?.());
  // Should the browser never get to it, as in a page that is not on the screen.
  setTimeout(() => ['running', 'paused'].includes(a.playState) && a.finish(), ms + 400);
  return a;
}

/** End an animation where its element belongs. */
export function stop(a: Animation | undefined): void {
  if (!a) return;
  starts.get(a)?.();
  a.cancel();
}

/**
 * Change the page with `change`, and let the elements move from where they were to where they are now. What is moving
 * already goes on from the place it is seen at. What has only just begun to move keeps going: iOS says twice, a few
 * hundredths of a second apart, how high the keyboard will be, and Safari does not know yet where the element is.
 */
export function glide(elements: HTMLElement[], change: () => void, ms: number, easing = CURVE): void {
  const moving = elements.map((e) => ({ e, run: e.getAnimations().find((a) => a.id === 'glide'), from: e.getBoundingClientRect().top }));
  change();
  for (const { e, run, from } of moving) {
    if (run && Number(run.currentTime ?? 0) < 120) continue;
    stop(run);
    const d = from - e.getBoundingClientRect().top;
    if (Math.abs(d) < 0.5 || still()) continue;
    const a = animate(e, [{ transform: `translate3d(0,${d}px,0)` }, { transform: 'translate3d(0,0,0)' }], ms, easing, 'glide');
    a.addEventListener('finish', () => stop(a));
  }
}

// ---- the keyboard ----------------------------------------------------------------------

const root = document.documentElement;
let height = 0;
let moved = 0;
const followers = new Set<(set: () => void, now: number) => void>();

/** How much of the page the keyboard covers. */
export const keyboard = (): number => height;

/** Called when the keyboard comes or goes: it has to call `set`, and may keep things in place around that. */
export function onKeyboard(f: (set: () => void, now: number) => void): () => void {
  followers.add(f);
  return () => followers.delete(f);
}

function fit(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const now = keyboardOf(document.getElementById('app')!.offsetHeight, vv.height, vv.scale);
  // Should iOS have moved the page anyway.
  if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);
  if (now === height) return;
  height = now;
  const set = () => {
    root.style.setProperty('--kb', `${now}px`);
    root.classList.toggle('kb', now > 0);
  };
  const moving = [...document.querySelectorAll<HTMLElement>('[data-dock]')].filter((e) => !e.closest('.under'));
  glide(moving, () => [...followers].reduceRight<() => void>((next, f) => () => f(next, now), set)(), KEYS_MS, KEYS);
  // iOS draws the caret where the field will be, not where it is seen.
  root.classList.add('moving');
  clearTimeout(moved);
  moved = window.setTimeout(() => root.classList.remove('moving'), KEYS_MS);
}

/**
 * On iOS a tapped field is first moved to the middle of what the keyboard leaves free, by pushing the whole page up.
 * It looks where the field is when it gets the focus; so for that moment it is far above the page, where nothing has to
 * be moved. The page then follows the keyboard by itself (fit).
 */
function focusInPlace(e: TouchEvent, moved: boolean): void {
  const f = e.target as HTMLInputElement | HTMLTextAreaElement;
  if (moved || !(f instanceof HTMLTextAreaElement || (f instanceof HTMLInputElement && ['text', 'search'].includes(f.type)))) return;
  if (f === document.activeElement || f.disabled) return;
  e.preventDefault();
  f.style.transform = 'translateY(-2000px)';
  f.focus({ preventScroll: true });
  f.setSelectionRange(f.value.length, f.value.length);
  requestAnimationFrame(() => (f.style.transform = ''));
}

export function followKeyboard(isIos: boolean): void {
  window.visualViewport?.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('scroll', fit);
  let [x, y, t] = [0, 0, 0];
  // Also what makes :active work on iOS.
  document.addEventListener('touchstart', (e) => ([x, y, t] = [e.touches[0]!.clientX, e.touches[0]!.clientY, e.timeStamp]), { passive: true });
  if (!isIos) return;
  document.addEventListener('touchend', (e) => {
    const p = e.changedTouches[0]!;
    focusInPlace(e, Math.hypot(p.clientX - x, p.clientY - y) > 10 || e.timeStamp - t > 450);
  }, { passive: false });
}

/** Dragging a list puts the keyboard away, as in iOS apps. */
export function hideKeyboardOnDrag(e: HTMLElement): () => void {
  let y = 0;
  const start = (t: TouchEvent) => (y = t.touches[0]!.clientY);
  const move = (t: TouchEvent) => {
    const a = document.activeElement;
    if (height && Math.abs(t.touches[0]!.clientY - y) > 24 && (a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement)) a.blur();
  };
  e.addEventListener('touchstart', start, { passive: true });
  e.addEventListener('touchmove', move, { passive: true });
  return () => {
    e.removeEventListener('touchstart', start);
    e.removeEventListener('touchmove', move);
  };
}
