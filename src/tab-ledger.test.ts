import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
// @ts-ignore -- plain ESM hook without type declarations
import { denyReason, newlyNamed, tabClosed, tabTargets, tabsToRecord, targetPath, worktreePathOf } from '../hooks/tab-ledger.mjs'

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
const runHook = (input: unknown) => {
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
    env: { ...process.env, ORCA_TERMINAL_HANDLE: 'structworker_t', ORCA_CLI_COMMAND: cli, ORCA_AGENT_ROLES_DIR: dir }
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
