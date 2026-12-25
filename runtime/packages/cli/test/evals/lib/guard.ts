// The door in front of the real `claude` for the opt-in evals (CAW-108). A live file runs only when a person asked for it with
// `CAW_REAL_CLAUDE=1` and gave a Claude config folder of its own: never the real `~/.claude`, a folder inside it, or a folder
// that contains it. CAW-77 plans a helper with the same rules for the terminal probes; when it lands, one equality test must hold
// the two together (a deep import is forbidden by lint).
import { realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';

export type RefusalReason = 'not_enabled' | 'config_dir_unset' | 'config_dir_relative' | 'config_dir_real_home';

export type Env = Readonly<Record<string, string | undefined>>;

export interface GuardOptions {
  /** The home folders whose `.claude` is off limits. Default: the home of this process and the home of its user account. */
  readonly homes?: readonly string[];
  readonly platform?: NodeJS.Platform;
}

const MESSAGES: Record<RefusalReason, string> = {
  not_enabled: 'the real claude runs only with CAW_REAL_CLAUDE=1',
  config_dir_unset:
    'set CLAUDE_CONFIG_DIR to a dedicated Claude config folder: the real home is never used by accident',
  config_dir_relative: 'CLAUDE_CONFIG_DIR must be an absolute path: claude runs in a throw-away folder',
  config_dir_real_home: 'CLAUDE_CONFIG_DIR must not be the real Claude home, a folder inside it or a folder around it',
};

/** The path with its links resolved as far as it exists, in one spelling for hosts that ignore case. */
function canonical(target: string, platform: NodeJS.Platform): string {
  let head = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      head = realpathSync.native(head);
      break;
    } catch {
      const parent = path.dirname(head);
      if (parent === head) break;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
  const joined = path.join(head, ...tail);
  return platform === 'win32' || platform === 'darwin' ? joined.toLowerCase() : joined;
}

/** True when `inner` is `outer` or lies below it. */
function within(inner: string, outer: string): boolean {
  const relative = path.relative(outer, inner);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Why the real `claude` must not run with this environment, or null when it may. */
export function realClaudeRefusal(env: Env, options: GuardOptions = {}): RefusalReason | null {
  if (env['CAW_REAL_CLAUDE'] !== '1') return 'not_enabled';
  const configDir = env['CLAUDE_CONFIG_DIR']?.trim() ?? '';
  if (configDir === '') return 'config_dir_unset';
  if (!path.isAbsolute(configDir)) return 'config_dir_relative';
  const platform = options.platform ?? process.platform;
  const dir = canonical(configDir, platform);
  for (const home of options.homes ?? [homedir(), userInfo().homedir]) {
    const real = canonical(path.join(home, '.claude'), platform);
    if (within(dir, real) || within(real, dir)) return 'config_dir_real_home';
  }
  return null;
}

/** The dedicated config folder, or a throw that says what is missing. */
export function requireRealClaude(env: Env, options: GuardOptions = {}): string {
  const reason = realClaudeRefusal(env, options);
  if (reason !== null) throw new Error(MESSAGES[reason]);
  return env['CLAUDE_CONFIG_DIR']?.trim() ?? '';
}

/** Variables of the `CLAUDE_CODE_` family that are settings of the person, not markers of a running session. */
const KEPT = new Set(['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_GIT_BASH_PATH']);

/**
 * The environment of an eval `claude`: the caller's, without the markers of a Claude Code session the caller may run in (the rule
 * of the terminal service, `engine/src/terminal/env.ts`), with the dedicated config folder and the monitor's hooks switched off.
 */
export function claudeChildEnv(env: Env, configDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const key = name.toUpperCase();
    const marker = key === 'CLAUDECODE' || key === 'CLAUDE_SESSION_ID' || key.startsWith('CLAUDE_CODE_');
    if ((marker && !KEPT.has(key)) || key === 'CLAUDE_CONFIG_DIR') continue;
    out[name] = value;
  }
  out['CLAUDE_CONFIG_DIR'] = configDir;
  out['CAW_HOOK_DISABLE'] = '1';
  out['MCS_HOOK_DISABLE'] = '1';
  return out;
}
