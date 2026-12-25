import { exec } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type Agent = { id: string; name: string; default: boolean }
export type Effort = { value: string; label: string }
export type Model = { id: string; label: string; isDefault: boolean; supportsFastMode?: boolean; efforts: Effort[] }
/** Runs an `orca` CLI argument string and resolves with its stdout. */
export type RunCli = (args: string) => Promise<string>

const SAFE_ID = /^[A-Za-z0-9._-]+$/

export const runCli: RunCli = (args) =>
  new Promise((resolve, reject) => {
    const cli = resolveCli()
    // Inherited from the plugin worker, it would make an Electron `orca.exe` run its arguments as a Node script.
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    exec(
      `${cli} ${args}`,
      { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        // `--json` errors such as browser_tab_not_found arrive on stdout.
        const detail = [stderr, stdout].map((s) => (s || '').trim()).filter(Boolean).join('\n').slice(0, 2000)
        reject(new Error(`${cli} ${args} failed: ${detail || error.message}`))
      }
    )
  })

export function resolveCli(execPath = process.execPath): string {
  // ORCA_CLI_COMMAND is a shell command line that may carry its own arguments.
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  // The worker runs in the app executable or, since Orca 1.4.321, in resources/runtime/bun-aot/orca-runtime.
  // On Windows a bare `orca` can start the app itself, so the bundled CLI must be found in both layouts.
  const bundled = ['.', '../../..']
    .map((up) => join(dirname(execPath), up, 'resources', 'bin', process.platform === 'win32' ? 'orca.exe' : 'orca'))
    .find((path) => existsSync(path))
  return bundled ? `"${bundled}"` : 'orca'
}

const resultOf = (stdout: string): Record<string, unknown> => {
  const output = JSON.parse(stdout)
  if (!output?.ok || typeof output.result !== 'object') throw new Error('orca returned no result')
  return output.result
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

export async function listAgents(run: RunCli): Promise<Agent[]> {
  const agents = resultOf(await run('agent installed --json')).agents
  if (!Array.isArray(agents)) throw new Error('orca agent installed returned no agents')
  return agents
    .filter((a) => SAFE_ID.test(str(a?.id)))
    .map((a) => ({ id: a.id, name: str(a.name) || a.id, default: a.default === true }))
}

export async function listModels(run: RunCli, agent: string): Promise<Model[]> {
  if (!SAFE_ID.test(agent)) throw Object.assign(new Error(`invalid agent "${agent}"`), { code: 'invalid_params' })
  const models = resultOf(await run(`agent models --agent ${agent} --json`)).models
  if (!Array.isArray(models)) return []
  return models
    .filter((m) => str(m?.id) !== '')
    .map((m) => ({
      id: m.id,
      label: str(m.label) || m.id,
      isDefault: m.isDefault === true,
      ...(m.supportsFastMode === true ? { supportsFastMode: true } : {}),
      efforts: Array.isArray(m.efforts)
        ? m.efforts
            .filter((e: unknown) => str((e as Effort)?.value) !== '')
            .map((e: Effort) => ({ value: e.value, label: str(e.label) || e.value }))
        : []
    }))
}

/** Per-agent model lists, kept until `refresh`. */
export function modelCache(run: RunCli) {
  const cache = new Map<string, Promise<Model[]>>()
  return (agent: string, refresh = false): Promise<Model[]> => {
    let entry = refresh ? undefined : cache.get(agent)
    if (!entry) {
      entry = listModels(run, agent)
      cache.set(agent, entry)
      entry.catch(() => cache.delete(agent))
    }
    return entry
  }
}
