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

The plugin only applies a role's settings when a coordinator agent launches a worker with that role's marker. Add the block below to the instructions file of the agent you use as coordinator (for example `CLAUDE.md` for Claude Code or `AGENTS.md` for Codex).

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

1. Read the role's `agent` and `launchModel` from the role table.
2. Run `orca agent launch --environment local --agent <agent> --worktree <selector> --surface terminal --model <launchModel> --json` and take `outcome.handle`. The plugin swaps `<launchModel>` for the role's settings, and only on a terminal launch; pass `--model` exactly as read and leave `--effort` out.
3. Run `orca terminal wait --terminal <handle> --for tui-idle`.
4. Run `orca orchestration worker-start --environment local --spec-file <file> --terminal <handle>`.
5. Once you have verified the worker's report, run `orca terminal close --terminal <handle> --tab`. Orca keeps a terminal started this way open until you close it, and without `--tab` the command closes only the pane, not its tab.

Run these `orca` commands as ordinary commands; request escalated permissions only after a command fails with `runtime_access_denied`.

If the launch fails with `agent_session_operation_unknown`, the plugin may have refused it; Orca does not pass the plugin's reason on, and `--retry-launch` only repeats the same failure. Run `orca plugin logs <plugin-key>` (the key `orca plugin list` shows for Agent Roles) and read the last line starting `Agent Roles:`. If that line says the role is set to another agent, the role table changed after you read it: read it again and launch once more with its current values. For any other refusal, report that line to the user and stop.
````

For development, load a local checkout with `orca plugin dev load <this folder>`; test with `orca plugin test <this folder>`.

The agent choices in Settings come from the agents configured in Orca. To refresh them, run `node sync-agents.mjs` (it reads `orca agent installed --json`, or `$ORCA_CLI_COMMAND` if set, and updates `orca-plugin.json`), then `orca plugin dev reload`.

## Sidebar panel

The plugin adds an **Agent Roles** sidebar panel (bot icon in Orca's sidebar). Open it from the sidebar, or with `orca plugin open local.agent-roles --panel roles` (see `orca plugin open --help`). For each role it offers:

- the agent, from `orca agent installed --json`;
- the model, from `orca agent models --agent <id> --json` for the chosen agent, with a search box (the worker caches each agent's list);
- the reasoning effort (the model's own efforts when known, otherwise the standard list) and fast (Claude / Codex only).

Changes save to the plugin's settings at once, and the worker rewrites `roles.json`. "一覧を再読み込み" refetches the agent and model lists. An agent the panel lists but the manifest's `enum` does not is refused on save; run `node sync-agents.mjs` to add it.
