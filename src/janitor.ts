import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunCli } from './agents'

// Settled states `orca orchestration worker-release` accepts.
const SETTLED = new Set(['succeeded', 'failed'])
// Every terminal worker state (Orca's own `worker_state NOT IN (...)` set for unfinished workers).
const FINISHED = new Set(['succeeded', 'failed', 'stopped', 'abandoned'])

export type WorkerRow = {
  dispatchId: string
  handle: string
  workerState: string
  terminalState: string
  liveness: string
  autoReleaseAt: unknown
  retainedReason: unknown
}

export type LedgerEntry = { file: string; browserPageId: string; handle: string }

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/** Reads one `worker-list --json --full` page. */
export function parseWorkerPage(stdout: string): { workers: WorkerRow[]; nextCursor: string } {
  const output = obj(JSON.parse(stdout))
  if (!output.ok) throw new Error('worker-list returned no result')
  const result = obj(output.result)
  const workers = (Array.isArray(result.workers) ? result.workers : []).map((raw) => {
    const w = obj(raw)
    const resource = obj(w.resource)
    const projection = obj(w.projection)
    return {
      dispatchId: str(w.dispatchId),
      handle: str(w.agentTerminalHandle) || str(resource.terminalHandle) || str(w.terminal),
      workerState: str(w.workerState) || str(w.state),
      terminalState: str(w.terminalState),
      liveness: str(obj(projection.liveness).verdict) || str(w.liveness),
      autoReleaseAt: resource.autoReleaseAt ?? w.autoReleaseAt ?? null,
      retainedReason: resource.retainedReason ?? null
    }
  })
  // `--full` nests the cursor under `result.page`; the concise form puts it on `result`.
  return { workers, nextCursor: str(obj(result.page).nextCursor) || str(result.nextCursor) }
}

const releasable = (w: WorkerRow): boolean => /^ctx_[\w-]+$/.test(w.dispatchId) && SETTLED.has(w.workerState)
const keptByRequest = (w: WorkerRow): boolean => w.terminalState === 'retained' && w.retainedReason === 'user_requested'

/**
 * Settled workers whose terminal exited but that Orca will not release on its own: reclaimable ones
 * without autoReleaseAt, and ones kept open by `--keep-open`, `worker-keep-open` or a start in a new
 * worktree (`retainedReason` exactly `user_requested`). The chat's Keep open button stores `user_kept`,
 * which is never released here.
 */
export function workersToRelease(workers: WorkerRow[]): WorkerRow[] {
  return workers.filter(
    (w) =>
      releasable(w) &&
      w.liveness === 'exited' &&
      ((w.terminalState === 'reclaimable' && !w.autoReleaseAt && !w.retainedReason) || keptByRequest(w))
  )
}

/**
 * Settled `user_requested` workers whose chat is still live. A kept-open chat stays live after it
 * reports, so these are released only when `worker-show` says the worker is idle.
 */
export const liveKeptWorkers = (workers: WorkerRow[]): WorkerRow[] =>
  workers.filter((w) => releasable(w) && w.liveness === 'live' && keptByRequest(w))

/** Whether a `worker-show --json` answer reports `activity` exactly `idle` (not a background task). */
export const workerIdle = (stdout: string): boolean => {
  try {
    const output = obj(JSON.parse(stdout))
    return output.ok === true && obj(output.result).activity === 'idle'
  } catch {
    return false
  }
}

/**
 * Ledger tabs whose worker is done: every listed row for its handle has finished or is released,
 * the handle is not listed at all, or this run released it. Closing does not wait for the release.
 */
export function tabsToClose(ledger: LedgerEntry[], workers: WorkerRow[], released: Set<string>): LedgerEntry[] {
  const done = new Map<string, boolean>()
  for (const w of workers) {
    if (!w.handle) continue
    const finished = FINISHED.has(w.workerState) || w.terminalState === 'released'
    done.set(w.handle, (done.get(w.handle) ?? true) && finished)
  }
  return ledger.filter((entry) => released.has(entry.handle) || (done.get(entry.handle) ?? true))
}

/** Whether a `tab close --json` answer says the tab was closed. */
export const tabClosed = (stdout: string): boolean => {
  try {
    const output = obj(JSON.parse(stdout))
    return output.ok === true && obj(output.result).closed === true
  } catch {
    return false
  }
}

/** `browserPageId`s in a `tab list --worktree all --json` result; throws unless the list succeeded. */
export function listedPages(stdout: string): Set<string> {
  const output = obj(JSON.parse(stdout))
  const tabs = obj(output.result).tabs
  if (!output.ok || !Array.isArray(tabs)) throw new Error('tab list returned no result')
  return new Set(tabs.map((t) => str(obj(t).browserPageId)).filter(Boolean))
}

export async function readLedger(dir: string): Promise<LedgerEntry[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const entries: LedgerEntry[] = []
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const file = join(dir, name)
    try {
      const value = obj(JSON.parse(await readFile(file, 'utf8')))
      const browserPageId = str(value.browserPageId)
      const handle = str(value.handle)
      if (/^[\w-]+$/.test(browserPageId) && handle.startsWith('structworker_')) {
        entries.push({ file, browserPageId, handle })
      }
    } catch {
      // A half-written or foreign file: leave it alone.
    }
  }
  return entries
}

async function listWorkers(run: RunCli): Promise<WorkerRow[]> {
  const all: WorkerRow[] = []
  let cursor = ''
  for (let page = 0; page < 100; page++) {
    const { workers, nextCursor } = parseWorkerPage(
      await run(`orchestration worker-list --json --full --limit 100${cursor ? ` --cursor "${cursor}"` : ''}`)
    )
    all.push(...workers)
    // Base64 cursors may hold `+`, `/` and `=`; this set is safe inside double quotes in sh and cmd.
    if (!nextCursor || !/^[\w+/=-]+$/.test(nextCursor)) {
      if (nextCursor) throw new Error(`worker-list returned an unexpected cursor: ${nextCursor}`)
      break
    }
    cursor = nextCursor
  }
  return all
}

/**
 * One janitor pass: release stranded workers, then close the ledger tabs of finished workers.
 * An entry is removed only when its tab is no longer listed or `tab close` answered closed; a tab
 * that stays listed keeps its entry and is logged once per entry (`warned` carries that across passes).
 */
export async function sweep(
  run: RunCli,
  ledgerDir: string,
  log: (message: string) => void,
  warned: Set<string> = new Set()
): Promise<void> {
  const workers = await listWorkers(run)
  const released = new Set<string>()
  const toRelease = workersToRelease(workers)
  for (const w of liveKeptWorkers(workers)) {
    try {
      if (workerIdle(await run(`orchestration worker-show --dispatch ${w.dispatchId} --json`))) toRelease.push(w)
    } catch (error) {
      log(`could not read ${w.dispatchId}, not releasing it: ${String(error)}`)
    }
  }
  for (const w of toRelease) {
    try {
      await run(`orchestration worker-release --dispatch ${w.dispatchId} --json`)
      released.add(w.handle)
      log(`released worker ${w.dispatchId}`)
    } catch (error) {
      log(`could not release ${w.dispatchId}: ${String(error)}`)
    }
  }
  const candidates = tabsToClose(await readLedger(ledgerDir), workers, released)
  if (candidates.length === 0) return
  let open: Set<string>
  try {
    open = listedPages(await run('tab list --worktree all --json'))
  } catch (error) {
    log(`could not list tabs, skipping tab cleanup: ${String(error)}`)
    return
  }
  for (const entry of candidates) {
    if (!open.has(entry.browserPageId)) {
      await rm(entry.file, { force: true })
      warned.delete(entry.file)
      log(`dropped ledger entry ${entry.browserPageId} of ${entry.handle}: tab no longer listed`)
      continue
    }
    let answer: string
    try {
      answer = await run(`tab close --page ${entry.browserPageId} --json`)
    } catch (error) {
      answer = String(error)
    }
    if (tabClosed(answer)) {
      await rm(entry.file, { force: true })
      warned.delete(entry.file)
      log(`closed tab ${entry.browserPageId} of ${entry.handle}`)
    } else if (!warned.has(entry.file)) {
      warned.add(entry.file)
      log(`could not close tab ${entry.browserPageId} of ${entry.handle}; it is still listed, keeping its ledger entry: ${answer}`)
    }
  }
}

/** Runs `sweep` every `ms`, never overlapping, logging instead of throwing. */
export function startJanitor(run: RunCli, ledgerDir: string, log: (message: string) => void, ms = 60_000) {
  let running = false
  const warned = new Set<string>()
  const tick = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      await sweep(run, ledgerDir, log, warned)
    } catch (error) {
      log(`janitor: ${String(error)}`)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), ms)
  return { tick, stop: () => clearInterval(timer) }
}
