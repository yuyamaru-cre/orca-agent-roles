#!/usr/bin/env node
// Claude Code / Codex PreToolUse + PostToolUse hook: records which Orca chat worker opened which
// built-in browser tab, so the Agent Roles plugin can close the tab once the worker is released.
// It never blocks or fails the tool call: it prints nothing and always exits 0.
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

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

const dir = join(process.env.ORCA_AGENT_ROLES_DIR || join(homedir(), '.config', 'orca-agent-roles'), 'tab-ledger')
const pending = join(dir, 'pending')
const safe = (s) => String(s).replace(/[^\w.-]/g, '_').slice(0, 120)

const orca = (args) =>
  new Promise((resolve) => {
    const cli = process.env.ORCA_CLI_COMMAND || 'orca'
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    execFile(cli, args, { encoding: 'utf8', env, timeout: 5000, maxBuffer: 8 << 20, windowsHide: true }, (error, stdout) =>
      resolve(error ? null : stdout)
    )
  })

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
  if (!opensTabs(commandOf(input))) return
  const id = safe(input.tool_use_id || input.call_id || input.turn_id || 'unknown')
  const snapshot = join(pending, `${id}.json`)
  const event = input.hook_event_name
  if (event === 'PreToolUse') {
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
}

const isEntry = process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())
if (isEntry && !handle.startsWith('structworker_')) process.exit(0)
if (isEntry) {
  const timer = setTimeout(() => process.exit(0), 15000)
  main()
    .catch(() => {})
    .finally(() => {
      clearTimeout(timer)
      process.exit(0)
    })
}
