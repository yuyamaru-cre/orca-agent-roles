# Agent Roles

An Orca plugin that starts workers with the agent, model, reasoning effort and fast setting chosen per role in Orca's Settings.

- Roles: `implement`, `verify-ui`, `env-setup`, `research`.
- A coordinator launches a terminal agent with `--model role:<id>`; the `agent.launch.before` hook replaces that marker with the role's settings. Chat launches are not hooked.
- The worker writes `~/.config/orca-agent-roles/roles.json` (the role table coordinators read) and two Claude Code settings files used to switch fast mode.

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

When you run in Orca and the role table exists, you are the coordinator: hand every piece of work below to an Orca worker of its role, and keep for yourself only planning, writing each worker's task, and verifying each report.

- `implement`: creating or changing files in a project.
- `verify-ui`: checking behavior by operating a browser, app, or simulator.
- `env-setup`: building, starting, or repairing a development environment.
- `research`: an investigation the user asked for, or one that reads beyond the files the task names (other code areas, logs, tickets, the web).

A dispatched worker (its prompt carries Task and Dispatch IDs) does its task itself and starts no further workers. Without Orca or the role table, do the work yourself.

To start a role's worker:

1. Read the role's `agent`, `model`, and `effort` from the role table.
2. Write the task to a file and run `orca orchestration worker-start --environment local --worktree <selector> --agent <agent> --model <model> --effort <effort> --spec-file <file> --task-title "<short title>" --json`. Leave out `--model` when the role's `model` is empty, and leave out `--effort` when it is `default` or when `--model` is left out. Never pass `--terminal` or the role's `launchModel` (`role:<id>`); the plugin applies `launchModel` only to terminal launches.
3. The worker runs without a terminal tab. Read its output with `orca orchestration worker-read --dispatch <dispatch_id> --source transcript`; `orca terminal` commands do not work on it.
4. The worker closes on its own after it reports. Add `--keep-open` only when the user will keep talking to it.

The role's `fast` setting is not applied this way: the worker takes fast from Orca's chat defaults for its agent and model.

Never switch the user's view in Orca unless the user asked for it: do not run `orca worktree activate`, `orca terminal switch`, or any command with `--focus` or `--activate`, and do not tell a worker to. Drive Orca's built-in browser with `orca tab create` and `--page <browserPageId>`, which leave the user's visible tab alone.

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
