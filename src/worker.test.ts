import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const launch = (command: string) => ({
  agent: 'codex',
  workspaceId: null,
  workspaceKind: null,
  command,
  env: {}
})

test('publishes the role table and passes unmarked launches through', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-roles-'))
  process.env.ORCA_AGENT_ROLES_DIR = dir
  const file = join(dir, 'roles.json')
  const worker = await mountWorker(main)
  assert.deepEqual(await worker.hooks.fire('agent.launch.before', launch('codex')), {
    kind: 'continue',
    event: launch('codex')
  })
  for (let i = 0; i < 50 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).roles), [
    'implement',
    'verify-ui',
    'env-setup',
    'research'
  ])
  await worker.deactivate()
})
