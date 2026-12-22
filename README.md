# Agent Roles

An Orca plugin that starts workers with the agent, model, reasoning effort and fast setting chosen per role in Orca's Settings.

- Roles: `implement`, `verify-ui`, `env-setup`, `research`.
- A coordinator launches a terminal agent with `--model role:<id>`; the `agent.launch.before` hook replaces that marker with the role's settings. Chat launches are not hooked.
- The worker writes `~/.config/orca-agent-roles/roles.json` (the role table coordinators read) and two Claude Code settings files used to switch fast mode.
- Every 60 seconds the worker cleans up what finished workers leave open (see [Cleanup](#cleanup)).

## Install

Requires Orca 1.4.248 or later.

Install directly from GitHub.

```sh
orca plugin install yuyamaru-cre/orca-agent-roles
```

Review the requested permissions. If you accept them, run the command Orca prints with the approval fingerprint. Open **Agent Roles** in the sidebar and choose the settings for each role.

Direct Git installs require manual updates. Find the plugin key with `orca plugin list`, then run `orca plugin update <plugin-key>`.

## Coordinator instructions

Use the role launcher from this checkout with an existing local workspace. It reads the current role table and sends one self-contained assignment.

```sh
node launch-role.mjs implement "path:$PWD" ./task.txt "Implement the change"
```

For explicit Claude or Codex speed, the launcher requires a running Agent Roles hook and uses `orca agent launch --surface terminal --model role:<id>`. Orca's structured dispatch cannot carry a speed override. The launcher checks fast support in the model catalog before requesting fast mode. Missing support stops the launch without changing the selected model. Provider restrictions and usage limits can still affect speed.

This opens a background terminal without requesting focus. Read it with `orca terminal read --terminal <result.outcome.handle> --screen` and close that terminal when the assignment is complete. These terminals have no Dispatch ID, worker mailbox, structured-worker hook guarantees or automatic release. Do not start nested workers or switch the user's view.

Default speed and other agents use `orca orchestration worker-start` with the role's model and effort. Read results with `orca orchestration worker-read --dispatch <result.dispatchId> --source transcript`. The cleanup section below applies to supervised dispatches.

For development, load a local checkout with `orca plugin dev load <this folder>`; test with `orca plugin test <this folder>`.

The agent choices in Settings come from the agents configured in Orca. To refresh them, run `node sync-agents.mjs` (it reads `orca agent installed --json`, or `$ORCA_CLI_COMMAND` if set, and updates `orca-plugin.json`), then `orca plugin dev reload`.

## Sidebar panel

The plugin adds an **Agent Roles** sidebar panel (bot icon in Orca's sidebar). Open it from the sidebar, or with `orca plugin open local.agent-roles --panel roles` (see `orca plugin open --help`). For each role it offers:

- the agent, from `orca agent installed --json`;
- the model, from `orca agent models --agent <id> --json` for the chosen agent, with a search box (the worker caches each agent's list);
- the reasoning effort (the model's own efforts when known, otherwise the standard list) and fast (Claude / Codex only).

Changes save to the plugin's settings at once, and the worker rewrites `roles.json`. "一覧を再読み込み" refetches the agent and model lists. An agent the panel lists but the manifest's `enum` does not is refused on save; run `node sync-agents.mjs` to add it.

## Cleanup

Orca leaves these things open after a worker finishes:

- A worker that sends `worker_done` while a background command it started is still running loses its automatic release. Once the command ends, it stays `reclaimable` with no `autoReleaseAt` for good.
- A worker started with `--keep-open`, kept with `worker-keep-open`, or started in a new worktree (`worker-start --worktree new-child` or `new-top-level`, which keeps it open by default) stays `retained` with the reason `user_requested` until someone releases it, so its chat tab never closes.
- Tabs a worker opens in Orca's built-in browser (`orca tab create`, or a click that opens a popup) are not closed on release, and Orca does not record which worker opened a tab.
- A tab created in a worktree Orca hides (one not in `orca worktree list`) never loads, and after an Orca restart `tab close` answers `browser_tab_not_found` while `tab list` still shows it.

To keep a worker's chat, press **Keep open** in that chat. Orca stores that as `user_kept`, and the plugin never releases it. A coordinator's `--keep-open` and the automatic keep-open of a new-worktree start are released once the worker finishes.

Every 60 seconds (one pass at a time; errors go to `orca plugin logs`, nothing is thrown) the worker:

1. Pages through `orca orchestration worker-list --json --full` (all Runs) and runs `orca orchestration worker-release --dispatch <id> --json` for each worker that is `succeeded` or `failed` and either `reclaimable` with no `autoReleaseAt` and no retained reason and a process that has `exited`, or `retained` with the reason exactly `user_requested` and a process that has `exited` or is `live` while `orca orchestration worker-show --dispatch <id> --json` reports `activity` exactly `idle` (a kept-open chat stays live after it reports). A worker that is still running a background task (for example a dev server), whose `worker-show` fails, that is unsettled, or that is retained for any other reason (`user_kept`, `external_terminal`, …) is never touched.
2. Reads the tab ledger and picks the entries whose worker has finished: every listed row for its handle is `succeeded`, `failed`, `stopped` or `abandoned` or has a released terminal, the handle is no longer listed, or this pass released it. It does not wait for the release. For those it reads `orca tab list --worktree all --json` once. An entry whose tab is not listed (for example a popup Orca closed with its parent) is removed without a close; for a listed one it runs `orca tab close --page <browserPageId> --json` and removes the entry only when Orca answers `closed: true`. A tab that is still listed but cannot be closed keeps its entry, so a later pass retries it, and is logged once. If the tab list fails, the pass leaves every entry alone. A tab that is not in the ledger is never closed.

### Tab ledger hook

`hooks/tab-ledger.mjs` is a Claude Code / Codex `PreToolUse` + `PostToolUse` hook (Node.js) that writes the ledger. It records tabs only inside an Orca chat worker (`ORCA_TERMINAL_HANDLE` starts with `structworker_`) and only for a shell command that runs `orca` (or `$ORCA_CLI_COMMAND`) with a browser verb that can open a tab (`tab create`, `goto`, `click`, `keypress`, `exec`, `eval`, …). For those it snapshots `orca tab list --worktree all --json` before the command, compares after it, also takes `browserPageId`s from the command output (`tab create`, `effects.newTabs`), and writes one file per tab to `~/.config/orca-agent-roles/tab-ledger/<browserPageId>.json` (`$ORCA_AGENT_ROLES_DIR` overrides the directory) with the worker handle, `ORCA_AGENT_SESSION_ID`, worktree and time.

It also keeps tabs out of hidden worktrees:

- `PreToolUse` denies `orca tab create` or `orca tab profile clone` whose `--worktree path:<path>` resolves (through `orca worktree show`) to a worktree that `orca worktree list --json` does not show, and a `tab create` without `--worktree` whose working directory (`cwd` in the hook input) is inside such a worktree, because the CLI defaults to that worktree. The deny reason tells the agent to use a visible worktree, such as the repository's main checkout. It prints `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}`, which both Claude Code and Codex accept. Other selector kinds (`id:`, `name:`, `branch:`, `active`, …), and any case where a lookup fails, are allowed.
- `PostToolUse` closes any newly recorded tab whose worktree is not in `orca worktree list` right away, while Orca can still close it, and removes its entry once closed.

It also enforces two rules of the coordinator instructions, reading only shell segments that start with `orca`:

- In any session whose wrapper runs the hook, `PreToolUse` denies `orca orchestration worker-start` with `--keep-open` or `--terminal`.
- Inside a worker, `PreToolUse` denies commands that switch the user's view: `orca worktree activate`, `orca terminal switch`, and any `orca` command with `--focus` or `--activate`. A coordinator may still run them when the user asks.

Apart from those denies it prints nothing, exits 0 on every error, and gives up after 15 seconds, so it never blocks other tool calls.

Copy `hooks/tab-ledger.mjs` somewhere stable (for example `~/.claude/hooks/orca_tab_ledger.mjs`) and register it for both events. The `case` wrapper keeps sessions that have nothing for the hook from starting Node. The Claude Code wrapper below runs it in every Orca session, so the `worker-start` deny reaches coordinators. The Codex wrapper runs it only in workers: Codex trusts a hook by the hash of its command and Orca copies the hook into its Codex account homes without that trust, so a changed command stops the hook there until it is trusted again.

Claude Code (`~/.claude/settings.json`):

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "timeout": 20, "command": "case \"${ORCA_TERMINAL_HANDLE-}${ORCA_AGENT_SESSION_ID-}${ORCA_PANE_KEY-}\" in ?*) exec node \"$HOME/.claude/hooks/orca_tab_ledger.mjs\";; *) cat >/dev/null;; esac" }] }],
    "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "timeout": 20, "command": "case \"${ORCA_TERMINAL_HANDLE-}${ORCA_AGENT_SESSION_ID-}${ORCA_PANE_KEY-}\" in ?*) exec node \"$HOME/.claude/hooks/orca_tab_ledger.mjs\";; *) cat >/dev/null;; esac" }] }]
  }
}
```

Codex (`~/.codex/config.toml`; Orca copies these hooks into the Codex home it runs chat workers with):

```toml
[[hooks.PreToolUse]]
[[hooks.PreToolUse.hooks]]
type = "command"
command = '''case "${ORCA_TERMINAL_HANDLE-}" in structworker_*) exec node "$HOME/.claude/hooks/orca_tab_ledger.mjs";; *) cat >/dev/null;; esac'''
timeout = 20

[[hooks.PostToolUse]]
[[hooks.PostToolUse.hooks]]
type = "command"
command = '''case "${ORCA_TERMINAL_HANDLE-}" in structworker_*) exec node "$HOME/.claude/hooks/orca_tab_ledger.mjs";; *) cat >/dev/null;; esac'''
timeout = 20
```

Codex runs a new hook only after it is trusted: approve both in Codex's `/hooks`, or write the hash Codex reports (`codex app-server` method `hooks/list`, field `currentHash`) to `hooks.state."<key>".trusted_hash`. The wrapper is POSIX `sh`; on Windows leave the hook unregistered (cleanup then only releases workers).
