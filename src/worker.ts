import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { listAgents, modelCache, runCli } from './agents'
import { startJanitor } from './janitor'
import { rewriteLaunch, roleTable, type Settings } from './roles'

// `roles.json` is what coordinators read to pick the agent for a role before they launch it.
const outputDir = (): string =>
  process.env.ORCA_AGENT_ROLES_DIR || join(homedir(), '.config', 'orca-agent-roles')

let stopJanitor: (() => void) | undefined

export default function activate(orca: OrcaWorkerApi): void {
  const dir = outputDir()
  // Releases settled workers Orca no longer auto-releases and closes the tabs they opened (see hooks/tab-ledger.mjs).
  stopJanitor = startJanitor(runCli, join(dir, 'tab-ledger'), (m) => orca.log(m)).stop
  const claudeFast = {
    on: join(dir, 'claude-fast-on.json'),
    off: join(dir, 'claude-fast-off.json')
  }
  const write = (path: string, value: unknown): Promise<void> =>
    writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
  const publish = async (): Promise<void> => {
    try {
      const settings: Settings = await orca.settings.get()
      await mkdir(dir, { recursive: true })
      // Workers rarely idle past five minutes, so the subscription's one-hour cache only raises write cost.
      const promptCacheTtl = '5m'
      await write(claudeFast.on, { fastMode: true, promptCacheTtl })
      await write(claudeFast.off, { fastMode: false, promptCacheTtl })
      await write(join(dir, 'roles.json'), roleTable(settings))
    } catch (error) {
      orca.log(`could not write ${dir}: ${String(error)}`)
    }
  }
  void publish()
  orca.settings.onDidChange(() => void publish())

  const models = modelCache(runCli)
  orca.panels.handle('getAgents', () => listAgents(runCli))
  orca.panels.handle('getModels', (input) => {
    const { agent, refresh } = (input ?? {}) as { agent?: unknown; refresh?: unknown }
    if (typeof agent !== 'string') {
      throw Object.assign(new Error('getModels needs { agent }'), { code: 'invalid_params' })
    }
    return models(agent, refresh === true)
  })

  orca.hooks.on('agent.launch.before', async (event, next) => {
    const result = rewriteLaunch(
      event.agent,
      event.command,
      await orca.settings.get(),
      claudeFast
    )
    if (!result) return undefined
    if ('deny' in result) {
      orca.log(result.deny)
      return result
    }
    orca.log(`${event.agent}: ${event.command} -> ${result.command}`)
    return next({ ...event, command: result.command })
  })
}

export function deactivate(): void {
  stopJanitor?.()
  stopJanitor = undefined
}
