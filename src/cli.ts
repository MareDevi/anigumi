import { loadConfig } from './config'
import { createConsoleReporter } from './logger'
import { runSync } from './sync'

const reporter = createConsoleReporter()

try {
  const config = loadConfig(process.env)
  const report = await runSync(config, { reporter })
  console.log(JSON.stringify(report.counts))
  if (report.counts.errors > 0) process.exitCode = 1
} catch (error) {
  reporter.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
