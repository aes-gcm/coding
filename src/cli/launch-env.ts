// Windows: the window that `coding spawn`, `coding restart` and sub-agent viewers open is started by the terminal
// (Windows Terminal, or cmd's start), and whether it gets the caller's environment depends on the terminal and its
// version. So the few variables the new process needs come on its command line, before anything else:
//   coding --env CODING_HOME=C:\… --env CODING_SPAWN=… [the usual arguments]
// They are taken off and put in process.env as soon as this module loads, which main.ts makes happen before any
// other module (paths.ts reads CODING_HOME when it loads). macOS and Linux pass them with `env` instead.

/** The variables that may be passed this way; anything else ends the --env list. */
export const LAUNCH_ENV = ['CODING_HOME', 'CODING_SPAWN', 'CODING_SPAWNED_BY', 'CODING_ADDRESS'];

/** --env NAME=value pairs for these variables. */
export function launchEnvArgs(env: Record<string, string>): string[] {
  return Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
}

/** Take leading --env NAME=value pairs off `argv` into `env`; returns the arguments that are left. */
export function takeLaunchEnv(argv: string[], env: NodeJS.ProcessEnv): string[] {
  let i = 0;
  while (argv[i] === '--env' && i + 1 < argv.length) {
    const m = /^([A-Z_]+)=([^]*)$/.exec(argv[i + 1]!);
    if (!m || !LAUNCH_ENV.includes(m[1]!)) break;
    env[m[1]!] = m[2]!;
    i += 2;
  }
  return i ? argv.slice(i) : argv;
}

if (process.platform === 'win32' && process.argv[2] === '--env') {
  const rest = takeLaunchEnv(process.argv.slice(2), process.env);
  process.argv.splice(2, process.argv.length - 2, ...rest);
}
