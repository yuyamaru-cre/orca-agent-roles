# Agent Roles

An Orca plugin that starts workers with the agent, model, reasoning effort and fast setting chosen per role in Orca's Settings.

- Roles: `implement`, `verify-ui`, `env-setup`, `research`.
- A coordinator launches a terminal agent with `--model role:<id>`; the `agent.launch.before` hook replaces that marker with the role's settings. Chat launches are not hooked.
- The worker writes `~/.config/orca-agent-roles/roles.json` (the role table coordinators read) and two Claude Code settings files used to switch fast mode.

Load on a machine with `orca plugin dev load <this folder>`; test with `orca plugin test <this folder>`.
