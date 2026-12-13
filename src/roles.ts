export const ROLES = {
  implement: 'implement',
  'verify-ui': 'verifyUi',
  'env-setup': 'envSetup',
  research: 'research'
} as const

export type RoleId = keyof typeof ROLES
export type Fast = 'default' | 'on' | 'off'
export type RoleConfig = { agent: string; model: string; effort: string; fast: Fast }
export type Settings = Record<string, unknown>
export type Rewrite = { command: string } | { deny: string } | null
/** Settings files that switch Claude Code's fast mode, passed with `--settings <path>`. */
export type ClaudeFastFiles = { on: string; off: string }

const MARKER = /(['"]?)(-m|--model)\1(\s+)(['"]?)role:([A-Za-z-]+)\4/
const SAFE_VALUE = /^[A-Za-z0-9._:/@[\]-]+$/

const text = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback

export function roleConfig(settings: Settings, role: RoleId): RoleConfig {
  const key = ROLES[role]
  const fast = text(settings[`${key}Fast`], 'default')
  return {
    agent: text(settings[`${key}Agent`], ''),
    model: text(settings[`${key}Model`], ''),
    effort: text(settings[`${key}Effort`], 'default'),
    fast: fast === 'on' || fast === 'off' ? fast : 'default'
  }
}

export function roleTable(settings: Settings) {
  const roles: Record<string, RoleConfig & { launchModel: string }> = {}
  for (const role of Object.keys(ROLES) as RoleId[]) {
    roles[role] = { ...roleConfig(settings, role), launchModel: `role:${role}` }
  }
  return { roles }
}

function launchArgs(
  agent: string,
  modelFlag: string,
  config: RoleConfig,
  claudeFast: ClaudeFastFiles
): { args: string[]; paths: string[] } {
  const paths: string[] = []
  const args: string[] = []
  if (config.model) args.push(modelFlag, config.model)
  if (config.effort !== 'default') {
    if (agent === 'codex') args.push('-c', `model_reasoning_effort=${config.effort}`)
    else args.push('--effort', config.effort)
  }
  if (config.fast !== 'default') {
    if (agent === 'codex') {
      args.push('-c', `service_tier=${config.fast === 'on' ? 'priority' : 'default'}`)
    } else if (agent === 'claude') {
      args.push('--settings')
      paths.push(claudeFast[config.fast])
    }
  }
  return { args, paths }
}

/** Replaces a `--model role:<id>` marker with that role's settings; null when there is no marker. */
export function rewriteLaunch(
  agent: string,
  command: string,
  settings: Settings,
  claudeFast: ClaudeFastFiles
): Rewrite {
  const match = MARKER.exec(command)
  if (!match) return null
  const [marker, flagQuote, modelFlag, gap, valueQuote, role] = match
  if (!(role in ROLES)) {
    return { deny: `Agent Roles: unknown role "${role}" (use ${Object.keys(ROLES).join(', ')})` }
  }
  const config = roleConfig(settings, role as RoleId)
  if (config.agent !== agent) {
    return {
      deny: `Agent Roles: role "${role}" is set to agent "${config.agent}", but "${agent}" was launched`
    }
  }
  const quote = valueQuote || flagQuote
  const { args, paths } = launchArgs(agent, modelFlag, config, claudeFast)
  const unsafe =
    args.find((arg) => !SAFE_VALUE.test(arg.replace('=', ':'))) ??
    paths.find((path) => (quote ? path.includes(quote) : /\s/.test(path)))
  if (unsafe) return { deny: `Agent Roles: role "${role}" has an unsupported value "${unsafe}"` }
  const replacement = [...args, ...paths].map((arg) => `${quote}${arg}${quote}`).join(gap)
  const before = command.slice(0, match.index)
  const after = command.slice(match.index + marker.length)
  const rewritten = replacement ? `${before}${replacement}${after}` : `${before.trimEnd()}${after}`
  return { command: rewritten.trim() }
}
