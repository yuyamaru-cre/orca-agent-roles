import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function launchRole({ role, worktree, file, title, dir, run }) {
  const read = name => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  const { roles } = read('roles.json')
  const config = Object.hasOwn(roles, role) && roles[role]
  if (!config?.agent || !file || !worktree || !title) {
    throw Error('Expected: launch-role.mjs <role> <worktree> <spec-file> <title>')
  }
  const { agent, model, effort, fast, launchModel } = config
  const target = ['--environment', 'local', '--worktree', worktree, '--agent', agent]
  if (fast === 'default' || !['claude', 'codex'].includes(agent)) {
    return run(['orchestration', 'worker-start', ...target,
      ...(model ? ['--model', model] : []),
      ...(model && effort !== 'default' ? ['--effort', effort] : []),
      '--spec-file', file, '--task-title', title, '--json'])
  }

  // Structured dispatch has no per-launch speed option. Only a terminal launch
  // fires the hook that resolves the marker against the plugin's settings.
  if (!['on', 'off'].includes(fast) || launchModel !== 'role:' + role) {
    throw Error('Invalid role speed or marker')
  }
  const plugins = run(['plugin', 'list', '--environment', 'local', '--json']).result.plugins
  if (!plugins.some(p => p.pluginKey.split('.').pop() === 'agent-roles' &&
      p.status === 'running' && !p.needsReconsent && p.hooks.includes('agent.launch.before'))) {
    throw Error('Agent Roles launch hook unavailable')
  }
  if (agent === 'claude' && read('claude-fast-' + fast + '.json').fastMode !== (fast === 'on')) {
    throw Error('Claude speed settings do not match the role')
  }
  if (fast === 'on') {
    const { models } = run(['agent', 'models', '--agent', agent, '--environment', 'local', '--json']).result
    const selected = models.find(m => model ? m.id === model : m.isDefault)
    if (selected?.supportsFastMode !== true) {
      throw Error('Fast mode unavailable or unconfirmed for ' + (model || agent) + '. Role settings were not changed.')
    }
  }
  const task = readFileSync(file, 'utf8').trim()
  if (!task) throw Error('Empty assignment')
  const prompt = 'Orca role worker (' + role + '). Complete this assignment yourself. Do not delegate, switch the user’s view, or leave browser tabs you created open. Report results and evidence in your final answer.\n\n' + task
  return run(['agent', 'launch', ...target, '--surface', 'terminal', '--model', launchModel,
    '--prompt', prompt, '--json'])
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [role, worktree, file, title] = process.argv.slice(2)
  const dir = process.env.ORCA_AGENT_ROLES_DIR || join(homedir(), '.config', 'orca-agent-roles')
  const run = args => {
    const raw = execFileSync(process.env.ORCA_CLI_COMMAND || 'orca', args, { encoding: 'utf8' })
    const reply = JSON.parse(raw)
    if (!reply.ok) throw Error(raw)
    return reply
  }
  console.log(JSON.stringify(launchRole({ role, worktree, file, title, dir, run })))
}
