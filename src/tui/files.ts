// File index for @-mention completion (respects .gitignore via ripgrep when available).
import { spawn } from 'node:child_process';
import fg from 'fast-glob';
import { ripgrep } from '../tools/search.js';
import { fuzzyScore } from './widgets.js';

export class FileIndex {
  private files: string[] = [];
  private dirs: string[] = [];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(private cwd: string) {}

  setCwd(cwd: string): void {
    if (cwd === this.cwd) return;
    this.cwd = cwd;
    this.files = [];
    this.dirs = [];
    this.loadedAt = 0;
  }

  refresh(): Promise<void> {
    if (this.loading) return this.loading;
    if (Date.now() - this.loadedAt < 15_000 && this.files.length) return Promise.resolve();
    this.loading = this.load().finally(() => {
      this.loading = null;
      this.loadedAt = Date.now();
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    let files: string[] = [];
    const rg = ripgrep();
    if (rg) {
      files = await new Promise<string[]>((resolve) => {
        const child = spawn(rg, ['--files', '--hidden', '--glob', '!.git'], { cwd: this.cwd, stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString('utf8');
          if (out.length > 8 * 1024 * 1024) child.kill();
        });
        child.on('close', () => resolve(out.split('\n').filter(Boolean)));
        child.on('error', () => resolve([]));
      });
    } else {
      files = await fg('**/*', { cwd: this.cwd, dot: true, ignore: ['**/node_modules/**', '**/.git/**', '**/dist/**'], onlyFiles: true, suppressErrors: true }).catch(() => []);
    }
    files = files.slice(0, 60_000).sort();
    const dirs = new Set<string>();
    for (const f of files) {
      let i = f.lastIndexOf('/');
      while (i > 0) {
        const d = f.slice(0, i);
        if (dirs.has(d)) break;
        dirs.add(d);
        i = d.lastIndexOf('/');
      }
    }
    this.files = files;
    this.dirs = [...dirs].sort().map((d) => d + '/');
  }

  search(query: string, limit = 12): string[] {
    const q = query.replace(/^\.\//, '');
    const pool = [...this.dirs, ...this.files];
    if (!q) return pool.filter((p) => !p.slice(0, -1).includes('/')).slice(0, limit);
    const scored: Array<{ p: string; s: number }> = [];
    for (const p of pool) {
      // Prefer matches on the file name.
      const base = p.replace(/\/$/, '').split('/').pop() ?? p;
      const s1 = fuzzyScore(q, base);
      const s2 = fuzzyScore(q, p);
      const s = Math.max(s1 === null ? -Infinity : s1 + 50, s2 === null ? -Infinity : s2);
      if (s > -Infinity) scored.push({ p, s: s - p.length / 50 });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, limit).map((x) => x.p);
  }
}
