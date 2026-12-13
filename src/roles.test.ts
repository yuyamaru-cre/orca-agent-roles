import { assert, test } from 'orca/testing'
import { rewriteLaunch, roleTable } from './roles'

const settings = {
  implementAgent: 'codex',
  implementModel: 'gpt-6.3-astra',
  implementEffort: 'high',
  implementFast: 'off',
  verifyUiAgent: 'claude',
  verifyUiModel: 'claude-opus-5-5',
  verifyUiEffort: 'medium',
  verifyUiFast: 'on',
  envSetupAgent: 'codex',
  envSetupModel: '',
  envSetupEffort: 'default',
  envSetupFast: 'default'
}

const FAST = { on: '/cfg/claude-fast-on.json', off: '/cfg/claude-fast-off.json' }
const CODEX = "codex '-c' 'disable_paste_burst=true' '--dangerously-bypass-approvals-and-sandbox'"

test('a launch without a role marker is left alone', () => {
  assert.equal(rewriteLaunch('codex', `${CODEX} '-m' 'gpt-6.2-sol'`, settings, FAST), null)
  assert.equal(rewriteLaunch('claude', "claude '--dangerously-skip-permissions'", settings, FAST), null)
})

test('a codex role gets its model, effort and fast setting', () => {
  assert.deepEqual(rewriteLaunch('codex', `${CODEX} '-m' 'role:implement'`, settings, FAST), {
    command: `${CODEX} '-m' 'gpt-6.3-astra' '-c' 'model_reasoning_effort=high' '-c' 'service_tier=default'`
  })
})

test('a claude role gets its model, effort and fast settings file', () => {
  assert.deepEqual(
    rewriteLaunch('claude', "claude '--dangerously-skip-permissions' '--model' 'role:verify-ui'", settings, FAST),
    { command: "claude '--dangerously-skip-permissions' '--model' 'claude-opus-5-5' '--effort' 'medium' '--settings' '/cfg/claude-fast-on.json'" }
  )
})

test('a role left on its defaults only loses the marker', () => {
  assert.deepEqual(rewriteLaunch('codex', `${CODEX} '-m' 'role:env-setup'`, settings, FAST), {
    command: CODEX
  })
})

test('unquoted arguments stay unquoted', () => {
  assert.deepEqual(rewriteLaunch('codex', 'codex -m role:implement', settings, FAST), {
    command: 'codex -m gpt-6.3-astra -c model_reasoning_effort=high -c service_tier=default'
  })
})

test('a wrong agent, an unknown role or an unsafe model is refused', () => {
  assert.ok('deny' in (rewriteLaunch('claude', "claude '--model' 'role:implement'", settings, FAST) ?? {}))
  assert.ok('deny' in (rewriteLaunch('codex', "codex '-m' 'role:review'", settings, FAST) ?? {}))
  const spaced = { on: '/my cfg/on.json', off: '/my cfg/off.json' }
  assert.ok('deny' in (rewriteLaunch('claude', 'claude --model role:verify-ui', settings, spaced) ?? {}))
  const unsafe = { ...settings, implementModel: "x'; rm -rf ~" }
  assert.ok('deny' in (rewriteLaunch('codex', "codex '-m' 'role:implement'", unsafe, FAST) ?? {}))
})

test('the role table lists every role with its launch marker', () => {
  assert.deepEqual(roleTable(settings).roles['verify-ui'], {
    agent: 'claude',
    model: 'claude-opus-5-5',
    effort: 'medium',
    fast: 'on',
    launchModel: 'role:verify-ui'
  })
  assert.deepEqual(Object.keys(roleTable({}).roles), ['implement', 'verify-ui', 'env-setup', 'research'])
})

test('an antigravity role gets its model and effort but no fast flag', () => {
  for (const fast of ['on', 'off']) {
    const ag = { researchAgent: 'antigravity', researchModel: 'gemini-4-neon', researchEffort: 'high', researchFast: fast }
    assert.deepEqual(rewriteLaunch('antigravity', "antigravity '--model' 'role:research'", ag, FAST), {
      command: "antigravity '--model' 'gemini-4-neon' '--effort' 'high'"
    })
  }
})
