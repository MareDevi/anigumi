import { buildMappingIndexFromPairs, type MappingIndex } from './clients/mapping'
import { loadConfig } from './config'
import compactMapping from './generated/mapping.json'
import { createConsoleReporter } from './logger'
import { runSync, type SyncReport } from './sync'

type Env = Record<string, string | undefined>

interface ScheduledController {
  scheduledTime: number
  cron: string
}

interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void
}

const reporter = createConsoleReporter('[anigumi]')
let cachedMapping: MappingIndex | undefined

function getMapping(): MappingIndex {
  cachedMapping ??= buildMappingIndexFromPairs(
    compactMapping as unknown as ReadonlyArray<readonly [number, number]>,
  )
  return cachedMapping
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

async function isAuthorized(request: Request, token: string | undefined): Promise<boolean> {
  const trimmed = token?.trim()
  if (!trimmed) return false
  const provided = request.headers.get('authorization') ?? ''
  const expected = `Bearer ${trimmed}`

  const encoder = new TextEncoder()
  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ])
  const left = new Uint8Array(providedDigest)
  const right = new Uint8Array(expectedDigest)

  let difference = 0
  for (let index = 0; index < left.length; index++) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}

async function run(env: Env): Promise<SyncReport> {
  const config = loadConfig(env)
  return runSync(config, { reporter, mapping: getMapping() })
}

export default {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    context: WorkerContext,
  ): Promise<void> {
    context.waitUntil(
      run(env)
        .then((report) => {
          const summary = `Cron sync completed: ${JSON.stringify(report.counts)}`
          if (report.counts.errors > 0) reporter.warn(summary)
          else reporter.info(summary)
        })
        .catch((error) => {
          reporter.error(
            `Cron sync failed: ${error instanceof Error ? error.message : String(error)}`,
          )
          throw error
        }),
    )
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url)

    if (pathname === '/' || pathname === '/health') {
      return json({ ok: true, service: 'anigumi' })
    }

    if (pathname === '/sync') {
      if (request.method !== 'POST') {
        return json({ error: 'method not allowed' }, 405)
      }
      if (!env.TRIGGER_TOKEN?.trim()) {
        return json({ error: 'TRIGGER_TOKEN is not configured' }, 403)
      }
      if (!(await isAuthorized(request, env.TRIGGER_TOKEN))) {
        return json({ error: 'unauthorized' }, 401)
      }

      try {
        return json(await run(env))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        reporter.error(`Manual sync failed: ${message}`)
        return json({ error: message }, 500)
      }
    }

    return json({ error: 'not found' }, 404)
  },
}
