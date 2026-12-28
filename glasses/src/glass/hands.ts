// What the fingers do, out of what the glasses report. On real glasses that is not the same (measured by others, see
// docs/GLASSES.md): one tap can come as two events about 350 ms apart, one long swipe as several, a swipe with a tap in it that
// nobody meant, a press without its release; and the first row of a list comes without its number.
import { type EvenHubEvent, OsEventTypeList as E } from '@evenrealities/even_hub_sdk';

export type Hand =
  | { kind: 'down' } // a finger is there: whoever wants to listen may begin, it can still turn out to be a swipe
  | { kind: 'tap' } | { kind: 'undo' } | { kind: 'double' } | { kind: 'next' } | { kind: 'previous' } | { kind: 'hold' } | { kind: 'release' }
  | { kind: 'row'; index: number; /** What stood there, when the glasses say it. */ name?: string } | { kind: 'menu'; id: number } | { kind: 'over'; on: boolean } | { kind: 'gone' };

/** The second report of a tap; a tap that belongs to a swipe; swipes that are one. How long a tap waits to be sure: the page reports
 *  it at once, when it can still become two; the system about 350 ms later, when it cannot. */
const SAME_TAP = 650, NEAR_SWIPE = 300, SAME_SWIPE = 250, ONE_SWIPE = 600, SURE = 120, UNSURE = 420;

export class Hands {
  #say: (h: Hand) => void; #now: () => number;
  #tapAt = -1e9; #rowAt = -1e9; #doubleAt = -1e9; #swipeAt = -1e9; #swipeRaw = -1e9; #waiting = 0; #holding = false;
  constructor(say: (h: Hand) => void, now: () => number = () => performance.now()) { [this.#say, this.#now] = [say, now]; }

  take(e: EvenHubEvent): void {
    const now = this.#now();
    if (e.menuItemClickEvent) { this.#drop(); this.#tapAt = now; this.#say({ kind: 'menu', id: e.menuItemClickEvent.itemID ?? 0 }); return; }
    const l = e.listEvent, s = e.sysEvent, x = e.textEvent, type = l ? (l.eventType ?? E.CLICK_EVENT) : s ? (s.eventType ?? (s.imuData ? E.IMU_DATA_REPORT : E.CLICK_EVENT)) : x ? (x.eventType ?? E.CLICK_EVENT) : null;
    switch (type) {
      case E.CLICK_EVENT:
        if (l) { if (now - this.#rowAt > 350 && now - this.#doubleAt > 400) { this.#rowAt = now; this.#say({ kind: 'row', index: l.currentSelectItemIndex ?? 0, name: l.currentSelectItemName }); } return; }
        if (s && this.#waiting && now - this.#tapAt < SAME_TAP) { this.#commit(); return; }
        // A list reports its taps by itself; the system's second report of the same tap says nothing new.
        if (now - this.#rowAt < SAME_TAP || now - this.#tapAt < SAME_TAP || now - this.#swipeRaw < NEAR_SWIPE || now - this.#doubleAt < 400 || this.#holding) return;
        this.#tapAt = now;
        this.#say({ kind: 'down' });
        this.#waiting = setTimeout(() => this.#commit(), s ? SURE : UNSURE) as unknown as number;
        return;
      case E.DOUBLE_CLICK_EVENT:
        if (now - this.#doubleAt < 400) return;
        this.#doubleAt = now;
        // What the first of the two taps has begun is taken back.
        if (!this.#drop() && now - this.#tapAt < 700) this.#say({ kind: 'undo' });
        this.#say({ kind: 'double' });
        return;
      case E.SCROLL_TOP_EVENT: case E.SCROLL_BOTTOM_EVENT: {
        const quiet = now - this.#swipeRaw >= SAME_SWIPE;
        this.#swipeRaw = now;
        this.#drop();
        if (!quiet || now - this.#swipeAt < ONE_SWIPE) return;
        this.#swipeAt = now;
        this.#say({ kind: type === E.SCROLL_BOTTOM_EVENT ? 'next' : 'previous' });
        return;
      }
      case E.LONG_PRESS_EVENT: if (!this.#holding) { this.#drop(); this.#holding = true; this.#say({ kind: 'hold' }); } return;
      case E.LONG_PRESS_RELEASE_EVENT: if (this.#holding) { this.#holding = false; this.#tapAt = now; this.#say({ kind: 'release' }); } return;
      // The menu of the system, a notification, the question whether to leave: they lie over the page, and it goes on beneath.
      // The tap with which the menu was opened was not for us.
      case E.FOREGROUND_ENTER_EVENT: if (!this.#drop() && now - this.#tapAt < 1500) { this.#tapAt = now; this.#say({ kind: 'undo' }); } this.#say({ kind: 'over', on: true }); return;
      case E.FOREGROUND_EXIT_EVENT: this.#say({ kind: 'over', on: false }); return;
      case E.SYSTEM_EXIT_EVENT: case E.ABNORMAL_EXIT_EVENT: this.#drop(); this.#holding = false; this.#say({ kind: 'gone' }); return;
      default:
    }
  }
  #commit(): void { clearTimeout(this.#waiting); this.#waiting = 0; this.#say({ kind: 'tap' }); }
  /** A tap that was not sure yet was none. */
  #drop(): boolean {
    if (!this.#waiting) return false;
    clearTimeout(this.#waiting);
    this.#waiting = 0;
    this.#say({ kind: 'undo' });
    return true;
  }
  /** The press is over even if nobody said so. */
  letGo(): void { this.#holding = false; }
}
