// What the firmware's font cannot do: the mark, large digits, the level of the voice. All of it is made of squares, as the mark is.
import { type Gray, fill, gray, stamp } from './gray.ts';

/** design/icons/mark.txt: a terminal with its prompt. */
export const MARK = ['..########..', '.##########.', '##.#......##', '##..#.....##', '##..#.....##', '##.#..###.##', '.##########.', '..##....##..'] as const;
/** The same, with nothing on its screen. */
const FRAME = ['..########..', '.##########.', '##........##', '##........##', '##........##', '##........##', '.##########.', '..##....##..'] as const;

/** What the mark shows: ready, the cursor away for a moment, thinking (three places), writing, done with an error, nothing set up. */
export type Face = 'ready' | 'blink' | 'think0' | 'think1' | 'think2' | 'write0' | 'write1' | 'write2' | 'wrong' | 'ask';

const SCREEN: Record<Face, readonly string[]> = {
  ready: ['.#......', '..#.....', '..#.....', '.#..###.'],
  blink: ['.#......', '..#.....', '..#.....', '.#......'],
  think0: ['........', '.##.....', '.##.....', '........'],
  think1: ['........', '...##...', '...##...', '........'],
  think2: ['........', '.....##.', '.....##.', '........'],
  write0: ['.###....', '........', '........', '........'],
  write1: ['.######.', '........', '.##.....', '........'],
  write2: ['.######.', '........', '.#####..', '........'],
  wrong: ['...##...', '...##...', '........', '...##...'],
  ask: ['..###...', '....##..', '........', '...##...'],
};

export function mark(g: Gray, x: number, y: number, cell: number, face: Face = 'ready', level = 15): void {
  stamp(g, FRAME, x, y, cell, level);
  stamp(g, SCREEN[face], x + 2 * cell, y + 2 * cell, cell, level);
}

const DIGITS: Record<string, readonly string[]> = {
  '0': ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'], '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'], '3': ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'], '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'], '7': ['#####', '....#', '...#.', '...#.', '..#..', '..#..', '..#..'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'], '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  ':': ['.', '.', '#', '.', '#', '.', '.'], '.': ['.', '.', '.', '.', '.', '.', '#'], ',': ['..', '..', '..', '..', '..', '.#', '#.'],
  '-': ['....', '....', '....', '####', '....', '....', '....'], '−': ['....', '....', '....', '####', '....', '....', '....'], '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '%': ['##..#', '##..#', '...#.', '..#..', '.#...', '#..##', '#..##'], '°': ['.##.', '#..#', '#..#', '.##.', '....', '....', '....'], '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '=': ['....', '....', '####', '....', '####', '....', '....'], '×': ['.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '.....'], ' ': ['..', '..', '..', '..', '..', '..', '..'],
  '€': ['..###', '.#...', '####.', '.#...', '####.', '.#...', '..###'], '$': ['..#..', '.####', '#.#..', '.###.', '..#.#', '####.', '..#..'], '£': ['..##.', '.#..#', '.#...', '###..', '.#...', '.#...', '#####'],
  '¥': ['#...#', '.#.#.', '..#..', '#####', '..#..', '#####', '..#..'], '₽': ['.###.', '.#..#', '.#..#', '.###.', '####.', '.#...', '####.'], '₴': ['.###.', '#...#', '#####', '..#..', '#####', '#...#', '.###.'], '₩': ['#.#.#', '#####', '#.#.#', '#####', '.#.#.', '.#.#.', '.#.#.'],
};

/** Can this be written with large digits? */
export const canBeLarge = (s: string): boolean => s.length > 0 && [...s].every((c) => c in DIGITS);
/** In squares, with one free between two characters. */
export const largeWidth = (s: string): number => [...s].reduce((n, c) => n + (DIGITS[c]?.[0].length ?? 0) + 1, -1);

export function large(g: Gray, s: string, x: number, y: number, cell: number, level = 15): void {
  let at = x;
  for (const c of s) { const d = DIGITS[c]; if (!d) continue; stamp(g, d, at, y, cell, level); at += (d[0].length + 1) * cell; }
}

/** The voice, newest at the right: columns of squares that grow from the middle. `levels` are 0 to 1. */
export function wave(g: Gray, levels: readonly number[], x: number, y: number, w: number, h: number, cell: number, gap: number, level = 15): void {
  const step = cell + gap, n = Math.floor((w + gap) / step), rows = Math.floor((h + gap) / step) | 1, mid = rows >> 1;
  for (let i = 0; i < n; i++) {
    const v = levels[levels.length - n + i], reach = v === undefined ? 0 : Math.round(v * mid);
    for (let r = mid - reach; r <= mid + reach; r++) fill(g, x + i * step, y + r * step, cell, cell, v === undefined ? 3 : level);
  }
}

/** The prompt, as large as a sign. */
export const PROMPT = ['#...', '.#..', '..#.', '.#..', '#...'] as const;
export const KEY = ['.###..........', '#...#.........', '#...##########', '#...#....#..#.', '.###.....#..#.'] as const;
export const PHONE = ['#######', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '#..#..#', '#######'] as const;

export const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

export const picture = (w: number, h: number, draw: (g: Gray) => void): Gray => { const g = gray(w, h); draw(g); return g; };
