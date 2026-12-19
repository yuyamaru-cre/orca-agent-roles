import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
// @ts-ignore -- plain ESM hook without type declarations
import { denyReason, newlyNamed, orcaCalls, policyDenial, tabClosed, tabTargets, tabsToRecord, targetPath, worktreePathOf } from '../hooks/tab-ledger.mjs'

const tabs = new Map<string, unknown>([
  ['user-tab', { worktreeId: 'w' }],
  ['new-tab', { worktreeId: 'w' }]
])

test('a pre-existing tab named in the output is not recorded', () => {
  const before = new Set(['user-tab'])
  const named = newlyNamed(['user-tab'], before, 'orca goto --page user-tab --url about:blank')
  assert.deepEqual(named, [])
  assert.deepEqual([...tabsToRecord(before, new Map([['user-tab', {}]]), named).keys()], [])
})

test('a tab absent from the snapshot is recorded', () => {
  const before = new Set(['user-tab'])
  const named = newlyNamed(['new-tab'], before, 'orca tab create --json')
  assert.deepEqual([...tabsToRecord(before, tabs, named).keys()], ['new-tab'])
})

test('without a snapshot only a tab create result is trusted', () => {
  assert.deepEqual(newlyNamed(['user-tab'], null, 'orca click --page user-tab'), [])
  assert.deepEqual(newlyNamed(['new-tab'], null, 'orca tab create --url about:blank'), ['new-tab'])
  assert.deepEqual([...tabsToRecord(null, tabs, []).keys()], [])
  assert.deepEqual([...tabsToRecord(null, tabs, ['new-tab']).keys()], ['new-tab'])
})

test('tab create and tab profile clone are found with their --worktree selector', () => {
  assert.deepEqual(
    tabTargets(
      `orca tab create --worktree "path:/Users/u/wt a" --url about:blank --json && $ORCA_CLI_COMMAND tab create --json; orca tab profile clone --profile p --worktree=name:x`
    ),
    [
      { verb: 'create', selector: 'path:/Users/u/wt a' },
      { verb: 'create', selector: null },
      { verb: 'clone', selector: 'name:x' }
    ]
  )
  assert.deepEqual(tabTargets("orca tab create --worktree 'path:/w' --url x"), [{ verb: 'create', selector: 'path:/w' }])
  assert.deepEqual(tabTargets('orca tab list --worktree path:/w; orca goto --url x'), [])
})

test('only path: selectors and a create without --worktree are checked', () => {
  assert.equal(targetPath({ verb: 'create', selector: 'path:/Users/u/wt/' }, '/c', null), '/Users/u/wt')
  assert.equal(targetPath({ verb: 'create', selector: 'path:rel' }, '/c', null), '/c/rel')
  assert.equal(targetPath({ verb: 'clone', selector: 'path:/w' }, '/c', null), '/w')
  assert.equal(targetPath({ verb: 'create', selector: 'id:r::/w' }, '/c', null), null)
  assert.equal(targetPath({ verb: 'create', selector: 'branch:main' }, '/c', null), null)
  assert.equal(targetPath({ verb: 'create', selector: null }, '/c/sub', '/c'), '/c')
  assert.equal(targetPath({ verb: 'create', selector: null }, '/c', null), null)
  assert.equal(targetPath({ verb: 'clone', selector: null }, '/c', '/c'), null)
})

test('the deny reason names the hidden worktree and the way out', () => {
  const reason = denyReason('/Users/u/dfe-wt/x')
  assert.match(reason, /\/Users\/u\/dfe-wt\/x/)
  assert.match(reason, /never loads/)
  assert.match(reason, /orca worktree list/)
})

test('a tab worktreeId maps to its worktree path, and only closed:true counts as closed', () => {
  assert.equal(worktreePathOf('repo::/Users/u/wt/'), '/Users/u/wt')
  assert.equal(worktreePathOf(null), null)
  assert.equal(tabClosed('{"ok":true,"result":{"closed":true}}'), true)
  assert.equal(tabClosed('{"ok":false,"error":{"code":"browser_tab_not_found"}}'), false)
  assert.equal(tabClosed(null), false)
})

// Runs the real hook against a fake `orca` that knows one visible and one hidden worktree.
const runHook = (input: unknown, handle = 'structworker_t') => {
  const dir = mkdtempSync(join(tmpdir(), 'tab-ledger-hook-'))
  const calls = join(dir, 'calls.log')
  const cli = join(dir, 'fake-orca')
  writeFileSync(
    cli,
    `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in
  "worktree list --json") echo '{"ok":true,"result":{"worktrees":[{"path":"/vis"}]}}' ;;
  "worktree show --worktree path:/hid --json") echo '{"ok":true,"result":{"worktree":{"path":"/hid"}}}' ;;
  "worktree show --worktree path:/vis --json") echo '{"ok":true,"result":{"worktree":{"path":"/vis"}}}' ;;
  "tab list --worktree all --json") echo '{"ok":true,"result":{"tabs":[{"browserPageId":"p-hid","worktreeId":"r::/hid"},{"browserPageId":"p-vis","worktreeId":"r::/vis"}]}}' ;;
  "tab close --page p-hid --json") echo '{"ok":true,"result":{"closed":true}}' ;;
  *) echo '{"ok":false}'; exit 1 ;;
esac
`
  )
  chmodSync(cli, 0o755)
  const stdout = execFileSync(process.execPath, [fileURLToPath(new URL('../hooks/tab-ledger.mjs', import.meta.url))], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ORCA_TERMINAL_HANDLE: handle, ORCA_CLI_COMMAND: cli, ORCA_AGENT_ROLES_DIR: dir }
  })
  return { stdout, dir, calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' }
}

test('PreToolUse denies tab create into a hidden worktree and allows a visible one', () => {
  const deny = runHook({
    hook_event_name: 'PreToolUse',
    tool_use_id: 't1',
    cwd: '/vis',
    tool_input: { command: 'orca tab create --worktree "path:/hid" --url about:blank --json' }
  })
  const out = JSON.parse(deny.stdout).hookSpecificOutput
  assert.equal(out.hookEventName, 'PreToolUse')
  assert.equal(out.permissionDecision, 'deny')
  assert.match(out.permissionDecisionReason, /\/hid/)
  assert.doesNotMatch(deny.calls, /tab list/)
  const allow = runHook({
    hook_event_name: 'PreToolUse',
    tool_use_id: 't2',
    cwd: '/vis',
    tool_input: { command: 'orca tab create --worktree path:/vis --url about:blank --json' }
  })
  assert.equal(allow.stdout, '')
  assert.match(allow.calls, /tab list/)
})

test('PostToolUse closes a recorded tab in a hidden worktree and keeps the visible one', () => {
  const { stdout, dir, calls } = runHook({
    hook_event_name: 'PostToolUse',
    tool_use_id: 't3',
    tool_input: { command: 'orca tab create --json' },
    tool_response: { stdout: '{"browserPageId":"p-hid"} {"browserPageId":"p-vis"}' }
  })
  assert.equal(stdout, '')
  assert.match(calls, /tab close --page p-hid --json/)
  assert.doesNotMatch(calls, /tab close --page p-vis/)
  assert.equal(existsSync(join(dir, 'tab-ledger', 'p-hid.json')), false)
  assert.equal(existsSync(join(dir, 'tab-ledger', 'p-vis.json')), true)
})

test('orca calls are read per shell segment, not from quoted text', () => {
  assert.deepEqual(orcaCalls('cd /x && FOO=1 "$ORCA_CLI_COMMAND" tab list --json | head'), ['tab list --json'])
  assert.deepEqual(orcaCalls('/Applications/Orca.app/Contents/Resources/bin/orca worktree activate'), ['worktree activate'])
  assert.deepEqual(orcaCalls('git commit -m "stop orca worktree activate"'), [])
  assert.deepEqual(orcaCalls('grep -rn activate ai/orca-plugins'), [])
})

test('worker-start with --keep-open or --terminal is denied in any session', () => {
  const start = 'orca orchestration worker-start --environment local --worktree current --agent claude --spec-file /tmp/t.md'
  assert.equal(policyDenial(`${start} --json`, ''), null)
  assert.match(policyDenial(`${start} --keep-open --json`, '') ?? '', /Keep open/)
  assert.match(policyDenial(`orca orchestration worker-start --terminal term_1 --spec x`, 'structworker_t') ?? '', /--agent/)
  assert.equal(policyDenial('orca orchestration worker-keep-open --dispatch ctx_1', ''), null)
})

test('view-switching commands are denied inside a worker only', () => {
  for (const command of [
    'orca worktree activate --worktree "path:$PWD"',
    'orca --environment local terminal switch --terminal t1',
    'orca tab create --url about:blank --activate',
    'cd /x; orca terminal create --focus'
  ]) {
    assert.match(policyDenial(command, 'structworker_t') ?? '', /switches the view/, command)
    assert.equal(policyDenial(command, ''), null, command)
  }
  assert.equal(policyDenial('orca tab switch --page p1', 'structworker_t'), null)
  assert.equal(policyDenial('orca orchestration send --subject done --body "the hook denied --activate"', 'structworker_t'), null)
  assert.equal(policyDenial("orca orchestration worker-start --agent claude --spec 'do not pass --keep-open'", ''), null)
  assert.match(policyDenial('orca tab create --url "about:blank" --activate', 'structworker_t') ?? '', /switches the view/)
  assert.equal(policyDenial('orca worktree list --json', 'structworker_t'), null)
})

test('the hook denies a view switch in a worker and a kept-open start in a coordinator', () => {
  const worker = runHook({ hook_event_name: 'PreToolUse', tool_use_id: 't4', tool_input: { command: 'orca worktree activate --worktree path:/vis' } })
  assert.equal(JSON.parse(worker.stdout).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(worker.calls, '')
  const start = 'orca orchestration worker-start --agent claude --spec x'
  const coordinator = runHook({ hook_event_name: 'PreToolUse', tool_use_id: 't5', tool_input: { command: `${start} --keep-open` } }, '')
  assert.equal(JSON.parse(coordinator.stdout).hookSpecificOutput.permissionDecision, 'deny')
  const plain = runHook({ hook_event_name: 'PreToolUse', tool_use_id: 't6', tool_input: { command: `${start}; orca tab create --json` } }, '')
  assert.equal(plain.stdout, '')
  assert.equal(plain.calls, '')
})
