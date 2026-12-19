#!/usr/bin/env node
// Claude Code / Codex PreToolUse + PostToolUse hook: records which Orca chat worker opened which
// built-in browser tab, so the Agent Roles plugin can close the tab once the worker finishes.
// It also denies `tab create` / `tab profile clone` into a worktree Orca hides from its worktree list
// (such tabs never load and later cannot be closed), and closes any recorded tab that landed in one.
// Wherever its wrapper runs it, it denies `worker-start` with --keep-open or --terminal, and in a worker it
// denies commands that switch the user's view. Apart from those denies it never blocks or fails the
// tool call: it prints nothing and always exits 0.
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const handle = process.env.ORCA_TERMINAL_HANDLE || ''

// Browser verbs that can open a tab or navigate a page into a popup.
const VERBS = [
  'tab create', 'tab profile clone', 'goto', 'open', 'click', 'dblclick', 'mouse click', 'mouse up',
  'press', 'keypress', 'type', 'fill', 'select', 'check', 'uncheck', 'eval', 'exec', 'back', 'forward',
  'reload', 'dialog accept', 'submit', 'drag', 'upload', 'inserttext'
]
// `orca`, a path ending in orca, or $ORCA_CLI_COMMAND / ${ORCA_CLI_COMMAND:-orca}, then optional global flags.
const ORCA = /(?:^|[\s;&|(`"'])(?:\$\{?ORCA_CLI_COMMAND(?::-[^}\s]*)?\}?|[^\s;&|()`"']*\borca(?:\.exe)?)["']?/.source
const FLAGS = /(?:\s+-\S+(?:\s+[^-\s]\S*)?)*?/.source
const VERB = new RegExp(`${ORCA}${FLAGS}\\s+(?:${VERBS.map((v) => v.replace(' ', '\\s+')).join('|')})(?=$|[\\s;&|)"'])`)

export const opensTabs = (command) => typeof command === 'string' && VERB.test(command)

// The arguments of each `orca` call in a command: one entry per shell segment that starts with orca.
export const orcaCalls = (command) => {
  if (typeof command !== 'string') return []
  const calls = []
  for (const segment of command.split(/\n|;|&&|\|\||\||\$\(|`/)) {
    const m = segment
      .trim()
      .replace(/^(?:\w+=\S*\s+)*/, '')
      .match(/^["']?(?:\$\{?ORCA_CLI_COMMAND(?::-[^}\s]*)?\}?|[^\s"']*\borca(?:\.exe)?)["']?\s+(.*)$/s)
    if (m) calls.push(m[1])
  }
  return calls
}

// Flags are read outside quoted text, so a flag named in a message body or title does not count.
const unquoted = (call) => call.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
const flagIn = (call, names) => unquoted(call).match(new RegExp(`(?:^|\\s)--(${names})(?=$|[\\s=])`))?.[1] ?? null
const SWITCH = /^(?:-\S+(?:\s+[^-\s]\S*)?\s+)*?(?:worktree\s+activate|terminal\s+switch)(?=$|\s)/
const WORKER_START = /(?:^|\s)orchestration\s+worker-start(?=$|\s)/

const DENY = {
  switch:
    'This command switches the view the user is looking at in Orca, and a worker runs in the background while ' +
    'the user works elsewhere. Drive the built-in browser with `orca tab create` and `--page <browserPageId>`, which ' +
    "leave the user's visible tab alone. If the task cannot be done without switching the view, report that to the " +
    'coordinator instead.',
  'keep-open':
    'A worker started with --keep-open leaves its chat tab behind after it reports. Start it without --keep-open: ' +
    "it closes on its own, and the user presses Keep open in the worker's chat to keep it.",
  terminal:
    'A role worker starts as a new chat worker so the model and effort of its role apply. Pass --agent (with ' +
    "the role's --model and --effort) instead of --terminal."
}

// Why a command must not run, or null: `worker-start` with --keep-open or --terminal in any session,
// and a view-switching command inside a worker.
export const policyDenial = (command, terminalHandle) => {
  for (const call of orcaCalls(command)) {
    if (WORKER_START.test(call)) {
      const flag = flagIn(call, 'keep-open|terminal')
      if (flag) return DENY[flag]
    }
    if (String(terminalHandle).startsWith('structworker_') && (SWITCH.test(call) || flagIn(call, 'focus|activate'))) return DENY.switch
  }
  return null
}

const dir = join(process.env.ORCA_AGENT_ROLES_DIR || join(homedir(), '.config', 'orca-agent-roles'), 'tab-ledger')
const pending = join(dir, 'pending')
const safe = (s) => String(s).replace(/[^\w.-]/g, '_').slice(0, 120)

const orca = (args) =>
  new Promise((done) => {
    const cli = process.env.ORCA_CLI_COMMAND || 'orca'
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    execFile(cli, args, { encoding: 'utf8', env, timeout: 5000, maxBuffer: 8 << 20, windowsHide: true }, (error, stdout) =>
      done(error ? null : stdout)
    )
  })

const git = (cwd, args) =>
  new Promise((done) =>
    execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 3000, windowsHide: true }, (error, stdout) =>
      done(error ? null : stdout.trim())
    )
  )

const trimPath = (p) => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p)

// Paths of the worktrees `orca worktree list --json` shows, or null when the list failed.
const listedWorktreePaths = async () => {
  try {
    const rows = JSON.parse(await orca(['worktree', 'list', '--json'])).result.worktrees
    return new Set(rows.map((w) => trimPath(String(w.path))))
  } catch {
    return null
  }
}

// Path Orca resolves a `path:` selector to (hidden worktrees included), or null when it does not.
const resolvedWorktreePath = async (selector) => {
  try {
    const path = JSON.parse(await orca(['worktree', 'show', '--worktree', selector, '--json'])).result.worktree.path
    return typeof path === 'string' && path ? trimPath(path) : null
  } catch {
    return null
  }
}

// The worktree path of a tab's `worktreeId` (`<repoId>::<path>`).
export const worktreePathOf = (worktreeId) => {
  const id = String(worktreeId ?? '')
  const at = id.indexOf('::')
  return at < 0 ? null : trimPath(id.slice(at + 2))
}

const TARGET = new RegExp(String.raw`${ORCA}${FLAGS}\s+tab\s+(create|profile\s+clone)(?=$|[\s;&|)"'])`, 'g')
const WORKTREE_FLAG = /--worktree(?:=|\s+)(?:"([^"]*)"|'([^']*)'|([^\s;&|)]+))/

// Each `tab create` / `tab profile clone` in a command with its --worktree selector (null when absent).
export const tabTargets = (command) => {
  if (typeof command !== 'string') return []
  const targets = []
  for (const m of command.matchAll(TARGET)) {
    const rest = command.slice(m.index).split(/\n|;|&&|\|\||\|/)[0]
    const flag = rest.match(WORKTREE_FLAG)
    targets.push({ verb: m[1].startsWith('create') ? 'create' : 'clone', selector: flag ? (flag[1] ?? flag[2] ?? flag[3]) : null })
  }
  return targets
}

// The path a target must be checked against: a `path:` selector resolved against cwd, or, for a
// `tab create` without --worktree, the cwd's git top level (the CLI defaults to the cwd's worktree).
// Any other selector kind yields null and is allowed.
export const targetPath = (target, cwd, gitTop) => {
  if (target.selector === null) return target.verb === 'create' && gitTop ? trimPath(gitTop) : null
  if (!target.selector.startsWith('path:')) return null
  return trimPath(resolve(cwd || process.cwd(), target.selector.slice(5)))
}

export const denyReason = (path) =>
  `Orca hides the worktree ${path}: it is not in \`orca worktree list\`. A browser tab created there never loads, ` +
  'cannot be used by you, and later cannot be closed. Create the tab in a visible worktree instead, for example ' +
  "the repository's main checkout shown in `orca worktree list` (`--worktree path:<that path>`)."

// The hidden worktree path a command would create a tab in, or null to allow it.
const hiddenTarget = async (command, cwd) => {
  const targets = tabTargets(command)
  if (!targets.length) return null
  const listed = await listedWorktreePaths()
  if (!listed) return null
  for (const target of targets) {
    const top = target.selector === null && target.verb === 'create' && cwd ? await git(cwd, ['rev-parse', '--show-toplevel']) : null
    const path = targetPath(target, cwd, top)
    if (!path || listed.has(path)) continue
    const resolved = await resolvedWorktreePath(`path:${path}`)
    if (resolved && !listed.has(resolved)) return resolved
  }
  return null
}

const print = (text) => new Promise((done) => process.stdout.write(text, () => done()))

const listTabs = async () => {
  const out = await orca(['tab', 'list', '--worktree', 'all', '--json'])
  try {
    const tabs = JSON.parse(out).result.tabs
    return new Map(tabs.map((t) => [t.browserPageId, t]))
  } catch {
    return null
  }
}

// browserPageIds named in a command result: `tab create` output and `effects.newTabs`.
export const pageIdsIn = (text) => {
  const ids = new Set()
  for (const m of String(text ?? '').matchAll(/\\?"browserPageId\\?"\s*:\s*\\?"([\w-]+)\\?"/g)) ids.add(m[1])
  return [...ids]
}

const CREATE = new RegExp(`${ORCA}${FLAGS}\\s+tab\\s+create(?=$|[\\s;&|)"'])`)

// Named tabs worth recording: only those absent from the PreToolUse snapshot, since a command
// may name a tab that already existed (e.g. the user's tab passed with --page). Without a
// snapshot, trust only the tab a `tab create` command reports.
export const newlyNamed = (named, before, command) => {
  if (before) return named.filter((p) => !before.has(p))
  return typeof command === 'string' && CREATE.test(command) ? named : []
}

// Listed tabs to record: tabs absent from the snapshot, plus the newly named ones.
export const tabsToRecord = (before, tabs, named) => {
  const found = new Map()
  if (before) for (const [pageId, tab] of tabs) if (!before.has(pageId)) found.set(pageId, tab)
  for (const pageId of named) if (tabs.has(pageId)) found.set(pageId, tabs.get(pageId))
  return found
}

const atomicWrite = async (file, value) => {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(value)}\n`)
  await rename(tmp, file)
}

const commandOf = (input) => {
  const c = input?.tool_input?.command ?? input?.tool_input?.cmd
  return Array.isArray(c) ? c.join(' ') : c
}

const main = async () => {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  const denial = input.hook_event_name === 'PreToolUse' ? policyDenial(commandOf(input), handle) : null
  if (denial) {
    await print(
      `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: denial } })}\n`
    )
    return
  }
  if (!handle.startsWith('structworker_') || !opensTabs(commandOf(input))) return
  const id = safe(input.tool_use_id || input.call_id || input.turn_id || 'unknown')
  const snapshot = join(pending, `${id}.json`)
  const event = input.hook_event_name
  if (event === 'PreToolUse') {
    const hidden = await hiddenTarget(commandOf(input), input.cwd)
    if (hidden) {
      const permissionDecisionReason = denyReason(hidden)
      await print(
        `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } })}\n`
      )
      return
    }
    const tabs = await listTabs()
    if (!tabs) return
    await mkdir(pending, { recursive: true })
    await atomicWrite(snapshot, [...tabs.keys()])
    return
  }
  if (event !== 'PostToolUse') return
  let before = null
  try {
    before = new Set(JSON.parse(await readFile(snapshot, 'utf8')))
  } catch {}
  await rm(snapshot, { force: true })
  const command = commandOf(input)
  const named = newlyNamed(pageIdsIn(JSON.stringify(input.tool_response ?? input.tool_output ?? '')), before, command)
  let found = new Map()
  // A tab named in the result may not be listed yet; retry briefly.
  for (let attempt = 0; attempt < 3; attempt++) {
    const tabs = await listTabs()
    if (tabs) {
      found = tabsToRecord(before, tabs, named)
      if (named.every((p) => found.has(p))) break
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  for (const pageId of named) if (!found.has(pageId)) found.set(pageId, {})
  if (!found.size) return
  await mkdir(dir, { recursive: true })
  for (const [pageId, tab] of found) {
    await atomicWrite(join(dir, `${safe(pageId)}.json`), {
      browserPageId: pageId,
      handle,
      agentSessionId: process.env.ORCA_AGENT_SESSION_ID || null,
      worktreeId: tab.worktreeId ?? null,
      recordedAt: new Date().toISOString()
    })
  }
  // Safety net: a tab that still landed in a hidden worktree is closed while Orca can still close it.
  const hidden = [...found].filter(([, tab]) => worktreePathOf(tab.worktreeId))
  if (!hidden.length) return
  const listed = await listedWorktreePaths()
  if (!listed) return
  for (const [pageId, tab] of hidden) {
    if (listed.has(worktreePathOf(tab.worktreeId))) continue
    if (tabClosed(await orca(['tab', 'close', '--page', pageId, '--json']))) await rm(join(dir, `${safe(pageId)}.json`), { force: true })
  }
}

export const tabClosed = (stdout) => {
  try {
    const output = JSON.parse(stdout)
    return output.ok === true && output.result?.closed === true
  } catch {
    return false
  }
}

const isEntry = process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())
if (isEntry) {
  const timer = setTimeout(() => process.exit(0), 15000)
  main()
    .catch(() => {})
    .finally(() => {
      clearTimeout(timer)
      process.exit(0)
    })
}
