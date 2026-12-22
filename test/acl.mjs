// Windows: who has access to a file or folder, for tests of what only the user may read.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { forPowerShell } from '../build-test/util/win.js';

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8', env: forPowerShell() }).split(/\r?\n/).filter(Boolean);

/** Nobody but the user, the system and its administrators is on the access lists of these. */
export function closed(files) {
  const list = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(',');
  const [me, ...others] = ps(`[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; foreach ($f in ${list}) { (Get-Acl -LiteralPath $f).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value + ' ' + $f } }`);
  assert.ok(others.length >= files.length, 'no access lists');
  assert.deepEqual(others.filter((l) => ![me, 'S-1-5-18', 'S-1-5-32-544'].includes(l.split(' ')[0])), []);
}
