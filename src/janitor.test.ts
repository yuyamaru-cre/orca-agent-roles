import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { runCli, type RunCli } from './agents'
import { listedPages, parseWorkerPage, startJanitor, sweep, tabGone, tabsToClose, workersToRelease, type WorkerRow } from './janitor'

const full = (
  id: string,
  workerState: string,
  terminalState: string,
  liveness: string,
  autoReleaseAt: string | null = null,
  retainedReason: string | null = null
) => ({
  dispatchId: id,
  workerState,
  terminalState,
  agentTerminalHandle: `structworker_${id}`,
  resource: { terminalHandle: `structworker_${id}`, autoReleaseAt, retainedReason },
  projection: { liveness: { verdict: liveness } }
})
// Real `worker-list --json --full` shape: the cursor sits under `result.page`.
const page = (workers: unknown[], nextCursor?: string) =>
  JSON.stringify({
    ok: true,
    result: {
      workers,
      scope: { source: 'all' },
      page: { limit: 100, total: 896, hasMore: !!nextCursor, ...(nextCursor ? { nextCursor } : {}) }
    }
  })

test('only settled, exited, reclaimable workers without autoReleaseAt are released', () => {
  const { workers } = parseWorkerPage(
    page([
      full('ctx_a', 'succeeded', 'reclaimable', 'exited'),
      full('ctx_b', 'failed', 'reclaimable', 'exited'),
      full('ctx_live', 'succeeded', 'reclaimable', 'live'),
      full('ctx_auto', 'succeeded', 'reclaimable', 'exited', '2026-12-18T10:00:00Z'),
      full('ctx_kept', 'succeeded', 'retained', 'exited'),
      full('ctx_reason', 'succeeded', 'reclaimable', 'exited', null, 'keep_open'),
      full('ctx_ready', 'ready', 'reclaimable', 'exited'),
      full('ctx_done', 'succeeded', 'released', 'exited')
    ])
  )
  assert.deepEqual(
    workersToRelease(workers).map((w) => w.dispatchId),
    ['ctx_a', 'ctx_b']
  )
})

test('concise rows are understood too', () => {
  const { workers } = parseWorkerPage(
    page([{ dispatchId: 'ctx_c', state: 'succeeded', liveness: 'exited', terminal: 'structworker_c', terminalState: 'reclaimable' }])
  )
  assert.deepEqual(workers[0], {
    dispatchId: 'ctx_c',
    handle: 'structworker_c',
    workerState: 'succeeded',
    terminalState: 'reclaimable',
    liveness: 'exited',
    autoReleaseAt: null,
    retainedReason: null
  })
})

test('the cursor is read from result.page (--full) and from result (concise)', () => {
  assert.equal(parseWorkerPage(page([], 'eyJ2ZXJz+/=')).nextCursor, 'eyJ2ZXJz+/=')
  assert.equal(
    parseWorkerPage(JSON.stringify({ ok: true, result: { workers: [], nextCursor: 'abc=' } })).nextCursor,
    'abc='
  )
  assert.equal(parseWorkerPage(page([])).nextCursor, '')
})

test('a cursor with shell metacharacters stops the sweep instead of reaching the shell', async () => {
  const calls: string[] = []
  const run: RunCli = async (args) => {
    calls.push(args)
    return page([], 'abc"; rm -rf /')
  }
  const dir = mkdtempSync(join(tmpdir(), 'janitor-'))
  await assert.rejects(sweep(run, dir, () => {}))
  assert.deepEqual(calls, ['orchestration worker-list --json --full --limit 100'])
})

test('ledger tabs close only when their worker is released or gone', () => {
  const entry = (handle: string) => ({ file: handle, browserPageId: `p-${handle}`, handle })
  const handles = new Map([
    ['structworker_active', 'active'],
    ['structworker_rec', 'reclaimable'],
    ['structworker_rel', 'released'],
    ['structworker_kept', 'retained']
  ])
  const ledger = ['structworker_active', 'structworker_rec', 'structworker_rel', 'structworker_kept', 'structworker_gone'].map(entry)
  assert.deepEqual(
    tabsToClose(ledger, handles, new Set(['structworker_rec'])).map((e) => e.handle),
    ['structworker_rec', 'structworker_rel', 'structworker_gone']
  )
})

const tabs = (ids: string[]) =>
  JSON.stringify({ ok: true, result: { tabs: ids.map((browserPageId) => ({ browserPageId, worktreeId: 'w' })) } })

const ledgerDir = (entries: Record<string, string>) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'agent-roles-ledger-')), 'tab-ledger')
  mkdirSync(dir)
  for (const [page, handle] of Object.entries(entries)) {
    writeFileSync(join(dir, `${page}.json`), JSON.stringify({ browserPageId: page, handle }))
  }
  return dir
}

test('a sweep pages through workers, releases, closes tabs and drops closed or missing entries', async () => {
  const dir = ledgerDir({
    'page-a': 'structworker_ctx_a',
    'page-gone': 'structworker_ctx_old',
    'page-live': 'structworker_ctx_live',
    'page-err': 'structworker_ctx_done'
  })
  writeFileSync(join(dir, 'broken.json'), '{')
  const calls: string[] = []
  const run: RunCli = async (args) => {
    calls.push(args)
    if (args.includes('worker-list') && !args.includes('--cursor')) {
      return page([full('ctx_a', 'succeeded', 'reclaimable', 'exited'), full('ctx_live', 'succeeded', 'reclaimable', 'live')], 'eyJ2+a/b==')
    }
    if (args.includes('worker-list')) return page([full('ctx_done', 'succeeded', 'released', 'exited')])
    if (args.startsWith('tab list')) return tabs(['page-a', 'page-gone', 'page-err', 'page-live'])
    if (args.includes('page-gone')) throw new Error('{"ok":false,"error":{"code":"browser_tab_not_found"}}')
    if (args.includes('page-err')) throw new Error('runtime_unavailable')
    return JSON.stringify({ ok: true, result: {} })
  }
  const logs: string[] = []
  await sweep(run, dir, (m) => logs.push(m))
  assert.deepEqual(calls.filter((c) => !c.startsWith('tab close')), [
    'orchestration worker-list --json --full --limit 100',
    'orchestration worker-list --json --full --limit 100 --cursor "eyJ2+a/b=="',
    'orchestration worker-release --dispatch ctx_a --json',
    'tab list --worktree all --json'
  ])
  assert.deepEqual(calls.filter((c) => c.startsWith('tab close')).sort(), [
    'tab close --page page-a --json',
    'tab close --page page-err --json',
    'tab close --page page-gone --json'
  ])
  assert.equal(existsSync(join(dir, 'page-a.json')), false)
  assert.equal(existsSync(join(dir, 'page-gone.json')), false)
  assert.equal(existsSync(join(dir, 'page-err.json')), true)
  assert.equal(existsSync(join(dir, 'page-live.json')), true)
  assert.equal(existsSync(join(dir, 'broken.json')), true)
})

test('ticks never overlap and errors are logged, not thrown', async () => {
  let calls = 0
  let finish: () => void = () => {}
  const run: RunCli = async () => {
    calls++
    await new Promise<void>((r) => (finish = r))
    throw new Error('boom')
  }
  const logs: string[] = []
  const janitor = startJanitor(run, ledgerDir({}), (m) => logs.push(m), 1_000_000)
  const first = janitor.tick()
  await janitor.tick()
  finish()
  await first
  janitor.stop()
  assert.equal(calls, 1)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /janitor: .*boom/)
})

test('workers missing a dispatch id are never released', () => {
  const row: WorkerRow = {
    dispatchId: '',
    handle: '',
    workerState: 'succeeded',
    terminalState: 'reclaimable',
    liveness: 'exited',
    autoReleaseAt: null,
    retainedReason: null
  }
  assert.deepEqual(workersToRelease([row]), [])
})

const goneWorkerRun =
  (calls: string[], tabList: () => string): RunCli =>
  async (args) => {
    calls.push(args)
    if (args.includes('worker-list')) return page([full('ctx_old', 'succeeded', 'released', 'exited')])
    if (args.startsWith('tab list')) return tabList()
    return JSON.stringify({ ok: true, result: {} })
  }

test('an entry whose tab is no longer listed is dropped without tab close', async () => {
  const dir = ledgerDir({ 'popup-102': 'structworker_ctx_old' })
  const calls: string[] = []
  await sweep(goneWorkerRun(calls, () => tabs(['other'])), dir, () => {})
  assert.equal(existsSync(join(dir, 'popup-102.json')), false)
  assert.equal(calls.some((c) => c.startsWith('tab close')), false)
})

test('an entry whose tab is listed is closed', async () => {
  const dir = ledgerDir({ 'page-x': 'structworker_ctx_old' })
  const calls: string[] = []
  await sweep(goneWorkerRun(calls, () => tabs(['page-x'])), dir, () => {})
  assert.deepEqual(calls.filter((c) => c.startsWith('tab close')), ['tab close --page page-x --json'])
  assert.equal(existsSync(join(dir, 'page-x.json')), false)
})

test('a failed tab list keeps every entry and closes nothing', async () => {
  for (const tabList of [
    () => {
      throw new Error('runtime_unavailable')
    },
    () => JSON.stringify({ ok: false, error: { code: 'x' } })
  ]) {
    const dir = ledgerDir({ 'page-x': 'structworker_ctx_old' })
    const calls: string[] = []
    const logs: string[] = []
    await sweep(goneWorkerRun(calls, tabList), dir, (m) => logs.push(m))
    assert.equal(existsSync(join(dir, 'page-x.json')), true)
    assert.equal(calls.some((c) => c.startsWith('tab close')), false)
    assert.match(logs.join('\n'), /could not list tabs/)
  }
  assert.throws(() => listedPages('{"ok":true,"result":{}}'))
})

test('runCli puts stdout in its error so browser_tab_not_found is seen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-roles-cli-'))
  const cli = join(dir, 'fake-orca')
  writeFileSync(cli, '#!/bin/sh\necho \'{"ok":false,"error":{"code":"browser_tab_not_found"}}\'\nexit 1\n')
  chmodSync(cli, 0o755)
  const saved = process.env.ORCA_CLI_COMMAND
  process.env.ORCA_CLI_COMMAND = `"${cli}"`
  try {
    await assert.rejects(runCli('tab close --page popup-1 --json'), (error: unknown) => tabGone(String(error)))
  } finally {
    if (saved === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = saved
  }
})
