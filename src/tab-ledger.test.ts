import { assert, test } from 'orca/testing'
// @ts-ignore -- plain ESM hook without type declarations
import { newlyNamed, tabsToRecord } from '../hooks/tab-ledger.mjs'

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
