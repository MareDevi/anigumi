import { sleep } from '../util/sleep'

function headerNumber(headers: Headers, name: string): number {
  const value = headers.get(name)
  if (value === null || value.trim().length === 0) return Number.NaN
  return Number(value)
}

/**
 * Serializes requests and adapts the minimum spacing from the service's advertised rate limit.
 * Without headers it keeps the conservative initial interval.
 */
export class Pacer {
  private lastRequest = 0
  private nextAllowed = 0
  private intervalMs: number
  private queue: Promise<void> = Promise.resolve()

  constructor(initialIntervalMs: number) {
    this.intervalMs = initialIntervalMs
  }

  wait(): Promise<void> {
    const turn = this.queue.then(async () => {
      const now = Date.now()
      const target = Math.max(now, this.lastRequest + this.intervalMs, this.nextAllowed)
      if (target > now) await sleep(target - now)
      this.lastRequest = Date.now()
    })
    this.queue = turn.catch(() => {})
    return turn
  }

  observe(headers: Headers): void {
    const limit = headerNumber(headers, 'x-ratelimit-limit')
    if (Number.isFinite(limit) && limit > 0) {
      this.intervalMs = Math.max(600, Math.ceil(60_000 / limit) + 100)
    }

    const remaining = headerNumber(headers, 'x-ratelimit-remaining')
    const reset = headerNumber(headers, 'x-ratelimit-reset')
    if (remaining === 0 && Number.isFinite(reset) && reset > 0) {
      this.nextAllowed = Math.max(this.nextAllowed, reset * 1000 + 250)
    }
  }
}
