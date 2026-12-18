import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunCli } from './agents'

// Settled states `orca orchestration worker-release` accepts.
const SETTLED = new Set(['succeeded', 'failed'])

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

/** Settled workers whose terminal exited but that Orca will never release on its own. */
export function workersToRelease(workers: WorkerRow[]): WorkerRow[] {
  return workers.filter(
    (w) =>
      /^ctx_[\w-]+$/.test(w.dispatchId) &&
      w.terminalState === 'reclaimable' &&
      !w.autoReleaseAt &&
      !w.retainedReason &&
      SETTLED.has(w.workerState) &&
      w.liveness === 'exited'
  )
}

/**
 * Ledger tabs whose worker is gone: its handle is released, or no longer listed at all.
 * `handles` maps each listed handle to its terminal state; `released` are handles this run released.
 */
export function tabsToClose(
  ledger: LedgerEntry[],
  handles: Map<string, string>,
  released: Set<string>
): LedgerEntry[] {
  return ledger.filter((entry) => {
    if (released.has(entry.handle)) return true
    const state = handles.get(entry.handle)
    return state === undefined || state === 'released'
  })
}

/** `browserPageId`s in a `tab list --worktree all --json` result; throws unless the list succeeded. */
export function listedPages(stdout: string): Set<string> {
  const output = obj(JSON.parse(stdout))
  const tabs = obj(output.result).tabs
  if (!output.ok || !Array.isArray(tabs)) throw new Error('tab list returned no result')
  return new Set(tabs.map((t) => str(obj(t).browserPageId)).filter(Boolean))
}

/** Whether a failed `tab close` means the tab is already gone. */
export const tabGone = (message: string): boolean => /browser_tab_not_found|not.found/i.test(message)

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

/** One janitor pass: release stranded workers, then close the ledger tabs of released workers. */
export async function sweep(run: RunCli, ledgerDir: string, log: (message: string) => void): Promise<void> {
  const workers = await listWorkers(run)
  const released = new Set<string>()
  for (const w of workersToRelease(workers)) {
    try {
      await run(`orchestration worker-release --dispatch ${w.dispatchId} --json`)
      released.add(w.handle)
      log(`released worker ${w.dispatchId}`)
    } catch (error) {
      log(`could not release ${w.dispatchId}: ${String(error)}`)
    }
  }
  const handles = new Map<string, string>()
  for (const w of workers) if (w.handle && !handles.has(w.handle)) handles.set(w.handle, w.terminalState)
  const candidates = tabsToClose(await readLedger(ledgerDir), handles, released)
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
      log(`dropped ledger entry ${entry.browserPageId} of ${entry.handle}: tab no longer listed`)
      continue
    }
    try {
      await run(`tab close --page ${entry.browserPageId} --json`)
      log(`closed tab ${entry.browserPageId} of ${entry.handle}`)
    } catch (error) {
      if (!tabGone(String(error))) {
        log(`could not close tab ${entry.browserPageId}: ${String(error)}`)
        continue
      }
    }
    await rm(entry.file, { force: true })
  }
}

/** Runs `sweep` every `ms`, never overlapping, logging instead of throwing. */
export function startJanitor(run: RunCli, ledgerDir: string, log: (message: string) => void, ms = 60_000) {
  let running = false
  const tick = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      await sweep(run, ledgerDir, log)
    } catch (error) {
      log(`janitor: ${String(error)}`)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), ms)
  return { tick, stop: () => clearInterval(timer) }
}
