// The coding mark (from v1): a tiny CRT terminal with a prompt, drawn in half blocks so the
// terminal's own font decides the look. Four rows; name, model and folder sit beside it.
import { theme, dim, bold, width as strWidth, truncate } from './ansi.js';

export const ICON = [' ▄████████▄ ', '██ ▀▄     ██', '██ ▄▀ ▄▄▄ ██', ' ▀██▀▀▀▀██▀ '];

export interface LogoInfo {
  version: string;
  /** Model with its group/provider, e.g. "OpenRouter › DeepSeek V4.1 Flash". */
  model: string;
  effort: string;
  mode: string;
  cwd: string;
  tip?: string;
}

const INDENT = 2;
const GAP = 3;

export function renderLogo(info: LogoInfo, width: number): string[] {
  const iconW = strWidth(ICON[0]!);
  const side = [
    `${bold('coding')} ${dim(`v${info.version}`)}`,
    info.model + (info.effort ? dim(` · ${info.effort}`) : ''),
    dim(info.cwd),
    '',
  ];
  const out: string[] = [''];
  const room = width - INDENT - iconW - GAP;
  if (room >= 20) {
    ICON.forEach((row, i) => {
      const text = side[i] ? ' '.repeat(GAP) + truncate(side[i]!, room) : '';
      out.push(' '.repeat(INDENT) + theme.accent(row) + text);
    });
  } else {
    // Too narrow for the mark: the text alone.
    for (const s of side.slice(0, 3)) out.push(` ${truncate(s, Math.max(1, width - 1))}`);
  }
  out.push('');
  if (info.tip) out.push(`  ${dim(truncate(info.tip, width - 2))}`, '');
  return out;
}
