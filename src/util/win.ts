// Windows: the system's own tools, and what stands in for Unix file modes.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** A tool of the system by its full path: PATH may hold another program with its name (Git Bash's whoami). */
export const system32 = (exe: string): string => join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);

/** The user's id: the same in every language, and for names Windows writes in several ways. */
export function userSid(): string {
  const sid = /S-1-[\d-]+/.exec(execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'latin1', windowsHide: true, timeout: 20_000 }))?.[0];
  if (!sid) throw new Error('Windows did not say who the user is (whoami /user).');
  return sid;
}

/**
 * What mode 0700 is elsewhere, for a folder just made: only the user can open it (and the system and administrators,
 * whom nothing keeps out). Otherwise it has the access list of the folder it is in: closed in the user's own folder,
 * unless a program gave others access there, and open to every user of the computer elsewhere on a disk.
 */
export function closeToOthers(dir: string): void {
  try {
    const grant = [userSid(), 'S-1-5-18', 'S-1-5-32-544'].map((sid) => `*${sid}:(OI)(CI)F`);
    execFileSync(system32('icacls.exe'), [dir, '/inheritance:r', '/grant:r', ...grant], { stdio: 'ignore', windowsHide: true, timeout: 20_000 });
  } catch { /* a disk without access lists (FAT) */ }
}

/**
 * The environment for powershell.exe. PowerShell 7 leaves its own PSModulePath to everything started from it, and Windows
 * PowerShell then finds modules there that it cannot load: Get-Acl, Get-CimInstance and others fail.
 */
export const forPowerShell = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => !/^psmodulepath$/i.test(k)));
