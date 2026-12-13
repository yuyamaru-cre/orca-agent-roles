import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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

test('panel requests list agents and models through the orca CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-roles-cli-'))
  process.env.ORCA_AGENT_ROLES_DIR = dir
  const fake = join(dir, 'fake-orca.mjs')
  writeFileSync(
    fake,
    `const a = process.argv.slice(2).join(' ')
const result = a.startsWith('agent installed') ? { agents: [{ id: 'codex', name: 'Codex', default: true }] }
  : { agent: process.argv[4], models: [{ id: 'gpt-x', label: 'GPT X', isDefault: true, efforts: [] }] }
console.log(JSON.stringify({ ok: true, result }))
`
  )
  process.env.ORCA_CLI_COMMAND = `"${process.execPath}" "${fake}"`
  const worker = await mountWorker(main)
  try {
    assert.deepEqual(await worker.request('getAgents'), [{ id: 'codex', name: 'Codex', default: true }])
    assert.deepEqual(await worker.request('getModels', { agent: 'codex' }), [
      { id: 'gpt-x', label: 'GPT X', isDefault: true, efforts: [] }
    ])
    await assert.rejects(() => worker.request('getModels', {}))
  } finally {
    delete process.env.ORCA_CLI_COMMAND
    await worker.deactivate()
  }
})
