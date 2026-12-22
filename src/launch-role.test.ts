import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { roleTable, rewriteLaunch } from './roles'
// @ts-ignore -- ESM entry point shared with dotfiles
import { launchRole } from '../launch-role.mjs'

function fixture(agent: string, speed: string, active = true, supported = true) {
  const dir = mkdtempSync(join(tmpdir(), 'role-launch-'))
  const settings = { implementAgent: agent, implementModel: 'model', implementEffort: 'low', implementFast: speed }
  const file = join(dir, 'task')
  writeFileSync(file, 'Review the diff')
  writeFileSync(join(dir, 'roles.json'), JSON.stringify(roleTable(settings)))
  const paths = { on: join(dir, 'claude-fast-on.json'), off: join(dir, 'claude-fast-off.json') }
  for (const s of ['on', 'off'] as const) writeFileSync(paths[s], JSON.stringify({ fastMode: s === 'on' }))
  const run = (args: string[]) => args[0] === 'plugin'
    ? { result: { plugins: active ? [{ pluginKey: 'local.agent-roles', status: 'running', hooks: ['agent.launch.before'] }] : [] } }
    : args[1] === 'models' ? { result: { models: [{ id: 'model', supportsFastMode: supported }] } } : args
  return { paths, settings, start: (): string[] => launchRole({ role: 'implement', worktree: 'current', title: 'task', dir, file, run }) }
}

for (const agent of ['codex', 'claude']) {
  for (const speed of ['on', 'off']) {
    test(agent + ' ' + speed + ' goes through the role hook', () => {
      const { start, paths, settings } = fixture(agent, speed)
      const args = start()
      assert.deepEqual(args.slice(0, 2), ['agent', 'launch'])
      assert.equal(args[args.indexOf('--surface') + 1], 'terminal')
      assert.ok(!args.includes('--focus') && !args.includes('--effort'))
      const marker = args[args.indexOf('--model') + 1]
      const rewrite = rewriteLaunch(agent, agent + ' --model ' + marker, settings, paths)
      const flags = agent === 'codex' ? '-c model_reasoning_effort=low -c service_tier=' + (speed === 'on' ? 'priority' : 'default') : '--effort low --settings ' + paths[speed as 'on' | 'off']
      assert.deepEqual(rewrite, { command: agent + ' --model model ' + flags })
    })
  }
}
test('default speed keeps supervised dispatch', () => {
  const args = fixture('codex', 'default').start()
  assert.deepEqual(args.slice(0, 2), ['orchestration', 'worker-start'])
  assert.equal(args[args.indexOf('--effort') + 1], 'low')
})
test('no fallback to inherited speed without a running hook', () => {
  assert.throws(fixture('codex', 'off', false).start, /unavailable/)
})

test('an unconfirmed fast model cannot silently run at standard speed', () => {
  assert.throws(fixture('claude', 'on', true, false).start, /unavailable or unconfirmed/)
})
test('a stale Claude settings file prevents launch', () => {
  const { paths, start } = fixture('claude', 'off')
  writeFileSync(paths.off, '{"fastMode":true}')
  assert.throws(start, /do not match/)
})
