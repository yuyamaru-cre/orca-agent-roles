import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const manifestPath = join(dirname(fileURLToPath(import.meta.url)), 'orca-plugin.json')
const cli = process.env.ORCA_CLI_COMMAND || 'orca'
const output = JSON.parse(execSync(`${cli} agent installed --json`, { encoding: 'utf8' }))
const agents = output?.result?.agents
if (!Array.isArray(agents) || agents.length === 0) {
  throw new Error('orca agent installed returned no agents')
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const keys = ['implementAgent', 'verifyUiAgent', 'envSetupAgent', 'researchAgent']
for (const setting of manifest.contributes.settings) {
  if (!keys.includes(setting.key)) continue
  setting.enum = agents.map((a) => a.id)
  setting.enumLabels = agents.map((a) => a.name)
}
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Synced agents: ${agents.map((a) => a.id).join(', ')}`)
