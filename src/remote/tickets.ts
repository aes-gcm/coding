// After Face ID a device gets a ticket, so that a short break (another app, a lost connection) does not ask again.
// Tickets live in memory only: here, and in the page while it is open.
import { randomBytes } from 'node:crypto';

export class Tickets {
  private all = new Map<string, { device: string; since: number; last: number }>();

  constructor(private limits: () => { idleMinutes: number; maxHours: number }, private now: () => number = Date.now) {}

  issue(device: string): string {
    const now = this.now();
    for (const [t, x] of this.all) if (!this.alive(x)) this.all.delete(t);
    const t = randomBytes(32).toString('base64url');
    this.all.set(t, { device, since: now, last: now });
    return t;
  }

  private alive(x: { since: number; last: number }): boolean {
    const { idleMinutes, maxHours } = this.limits();
    const now = this.now();
    return now - x.last <= idleMinutes * 60_000 && now - x.since <= maxHours * 3600_000;
  }

  /** The key is 256 random bits, so looking it up gives nothing away. */
  valid(ticket: string, device: string): boolean {
    const x = this.all.get(ticket);
    return !!x && x.device === device && this.alive(x);
  }

  /** The user did something. */
  use(ticket: string): void {
    const x = this.all.get(ticket);
    if (x && this.alive(x)) x.last = this.now();
  }

  revoke(device: string): void {
    for (const [t, x] of this.all) if (x.device === device) this.all.delete(t);
  }
}
