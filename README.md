# Agent Roles

An Orca plugin that starts workers with the agent, model, reasoning effort and fast setting chosen per role in Orca's Settings.

- Roles: `implement`, `verify-ui`, `env-setup`, `research`.
- A coordinator launches a terminal agent with `--model role:<id>`; the `agent.launch.before` hook replaces that marker with the role's settings. Chat launches are not hooked.
- The worker writes `~/.config/orca-agent-roles/roles.json` (the role table coordinators read) and two Claude Code settings files used to switch fast mode.
- Every 60 seconds the worker cleans up what finished workers leave open (see [Cleanup](#cleanup)).

## Install

Requires Orca 1.4.248 or later.

1. Add the catalog:

   ```sh
   orca plugin catalog add yuyamaru-cre/orca-plugin-catalog
   ```

   Orca prints the catalog's fingerprint and the same command with `--approve <fingerprint>`. Run that command.
2. Install the plugin:

   ```sh
   orca plugin install yuyamaru-cre.agent-roles
   ```

   The plugin runs code, so the first run stops with `approval_required`. It lists what the plugin is granted and prints the same command with `--approve <fingerprint>`. Review it, then run that command.
3. Open the **Agent Roles** panel from Orca's sidebar (bot icon) and choose the agent, model, reasoning effort and fast setting for each role.

A catalog install updates automatically, and Orca shows a notice when it does. A direct Git install (`orca plugin install yuyamaru-cre/orca-agent-roles`) gets no notice and updates only when you run `orca plugin update <plugin-key>` (the key is shown by `orca plugin list`). To move from a Git install to the catalog, run `orca plugin uninstall <plugin-key>`, then install from the catalog as above. To remove the plugin, run `orca plugin uninstall <plugin-key>`.

## Coordinator instructions

Coordinators read the role table and pass each role's agent, model and reasoning effort to Orca when they start a worker; the worker starts without a terminal tab. Add the block below to the instructions file of the agent you use as coordinator (for example `CLAUDE.md` for Claude Code or `AGENTS.md` for Codex).

````markdown
## Orca Worker Roles

The role table `~/.config/orca-agent-roles/roles.json` holds the agent, model, reasoning effort, and fast setting the user chose in Orca's Settings (Agent Roles plugin) for four roles: `implement`, `verify-ui`, `env-setup`, and `research`. Its values are the user's explicit approval of those settings for that role.

When you run in Orca and the role table exists, do small work yourself and hand work to an Orca worker of its role when the worker earns its cost: independent pieces that can run in parallel, work whose output would crowd your context (a broad investigation, a long browser session), or a review by an agent that has not seen your reasoning. A worker starts without your context and its report needs verifying, so a change that takes a few edits is faster done yourself.

- `implement`: creating or changing files in a project.
- `verify-ui`: checking behavior by operating a browser, app, or simulator.
- `env-setup`: building, starting, or repairing a development environment.
- `research`: an investigation the user asked for, or one that reads beyond the files the task names (other code areas, logs, tickets, the web).

A dispatched worker (its prompt carries Task and Dispatch IDs) does its task itself and starts no further workers. Without Orca or the role table, do the work yourself.

To start a role's worker:

1. Read the role's `agent`, `model`, and `effort` from the role table.
2. Write the task to a file and run `orca orchestration worker-start --environment local --worktree <selector> --agent <agent> --model <model> --effort <effort> --spec-file <file> --task-title "<short title>" --json`. Leave out `--model` when the role's `model` is empty, and leave out `--effort` when it is `default` or when `--model` is left out. Start it with `--agent`, not `--terminal` or the role's `launchModel` (`role:<id>`): the plugin applies `launchModel` only to terminal launches.
3. The worker runs without a terminal tab. Read its output with `orca orchestration worker-read --dispatch <dispatch_id> --source transcript`; `orca terminal` commands do not work on it.
4. The worker closes on its own after it reports, even in a new worktree, so start it without `--keep-open`. To keep a worker's chat, the user presses Keep open in it.

The role's `fast` setting is not applied this way: the worker takes fast from Orca's chat defaults for its agent and model.

Switch the user's view in Orca only when the user asked for it: `orca worktree activate`, `orca terminal switch`, and any command with `--focus` or `--activate` switch it, and the Agent Roles hook denies them inside a worker, so leave them out of a worker's task. Drive Orca's built-in browser with `orca tab create` and `--page <browserPageId>`, which leave the user's visible tab alone.

Run these `orca` commands as ordinary commands; request escalated permissions only after a command fails with `runtime_access_denied`.
````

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
