import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { listAgents, modelCache, runCli } from './agents'
import { rewriteLaunch, roleTable, type Settings } from './roles'

// `roles.json` is what coordinators read to pick the agent for a role before they launch it.
const outputDir = (): string =>
  process.env.ORCA_AGENT_ROLES_DIR || join(homedir(), '.config', 'orca-agent-roles')

export default function activate(orca: OrcaWorkerApi): void {
  const dir = outputDir()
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
      await write(claudeFast.on, { fastMode: true })
      await write(claudeFast.off, { fastMode: false })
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
