# Agent Roles

An Orca plugin that starts workers with the agent, model, reasoning effort and fast setting chosen per role in Orca's Settings.

- Roles: `implement`, `verify-ui`, `env-setup`, `research`.
- A coordinator launches a terminal agent with `--model role:<id>`; the `agent.launch.before` hook replaces that marker with the role's settings. Chat launches are not hooked.
- The worker writes `~/.config/orca-agent-roles/roles.json` (the role table coordinators read) and two Claude Code settings files used to switch fast mode.

Load on a machine with `orca plugin dev load <this folder>`; test with `orca plugin test <this folder>`.

The agent choices in Settings come from the agents configured in Orca. To refresh them, run `node sync-agents.mjs` (it reads `orca agent installed --json`, or `$ORCA_CLI_COMMAND` if set, and updates `orca-plugin.json`), then `orca plugin dev reload`.

## Sidebar panel

The plugin adds an **Agent Roles** sidebar panel (bot icon in Orca's sidebar). Open it from the sidebar, or with `orca plugin open local.agent-roles --panel roles` (see `orca plugin open --help`). For each role it offers:

- the agent, from `orca agent installed --json`;
- the model, from `orca agent models --agent <id> --json` for the chosen agent, with a search box (the worker caches each agent's list);
- the reasoning effort (the model's own efforts when known, otherwise the standard list) and fast (Claude / Codex only).

Changes save to the plugin's settings at once, and the worker rewrites `roles.json`. "一覧を再読み込み" refetches the agent and model lists. An agent the panel lists but the manifest's `enum` does not is refused on save; run `node sync-agents.mjs` to add it.
