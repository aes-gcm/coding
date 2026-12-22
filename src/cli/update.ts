// `coding update`: install the newest release now, and say what is going on. Otherwise it happens by itself.
import { loadConfig } from '../config/config.js';
import { paths } from '../config/paths.js';
import { compareVersions } from '../update/release.js';
import { current, install, installation, latest } from '../update/installed.js';

export async function updateCommand(version: string): Promise<number> {
  const out = (s: string) => void process.stdout.write(s + '\n');
  const here = installation();
  if (!here) {
    out(`coding ${version}, from a clone of the repository. Update it there:\n  git pull && npm install`);
    return 0;
  }
  try {
    const { proxy } = loadConfig(paths.home).config;
    const source = proxy ? { proxy } : {};
    const r = await latest(source);
    const now = current(here.root) ?? here.version;
    if (compareVersions(r.version, now) <= 0) {
      out(`coding ${now} is the newest version.`);
      return 0;
    }
    out(`Installing coding ${r.version}…`);
    await install(here.root, r, source);
    out(`coding ${r.version} is installed. Open sessions go on with the old version until: /restart`);
    return 0;
  } catch (e) {
    process.stderr.write(`coding update: ${(e as Error).message}\n`);
    return 1;
  }
}
