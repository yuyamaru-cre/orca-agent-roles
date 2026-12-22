import { assert, test } from 'orca/testing'
import { listAgents, listModels, modelCache, type RunCli } from './agents'

const reply = (result: unknown) => JSON.stringify({ ok: true, result })
const agentsOut = reply({
  agents: [
    { id: 'claude', name: 'Claude', default: false },
    { id: 'bad id', name: 'Bad', default: false },
    { id: 'antigravity', name: 'Antigravity', default: true }
  ]
})
const modelsOut = reply({
  agent: 'claude',
  models: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true, supportsFastMode: true, efforts: [{ value: 'high', label: 'High' }] },
    { id: 'plain', efforts: [] }
  ]
})

test('installed agents keep only safe ids', async () => {
  assert.deepEqual(await listAgents(async () => agentsOut), [
    { id: 'claude', name: 'Claude', default: false },
    { id: 'antigravity', name: 'Antigravity', default: true }
  ])
})

test('models come back with their efforts and a label', async () => {
  let asked = ''
  const run: RunCli = async (args) => ((asked = args), modelsOut)
  assert.deepEqual(await listModels(run, 'claude'), [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true, supportsFastMode: true, efforts: [{ value: 'high', label: 'High' }] },
    { id: 'plain', label: 'plain', isDefault: false, efforts: [] }
  ])
  assert.equal(asked, 'agent models --agent claude --json')
})

test('an unsafe agent id is refused before the CLI runs', async () => {
  await assert.rejects(() => listModels(async () => modelsOut, 'claude; rm -rf ~'))
})

test('model lists are cached per agent until refresh', async () => {
  let calls = 0
  const models = modelCache(async () => (calls++, modelsOut))
  await models('claude')
  await models('claude')
  assert.equal(calls, 1)
  await models('claude', true)
  assert.equal(calls, 2)
  await models('codex')
  assert.equal(calls, 3)
})
