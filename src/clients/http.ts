import { sleep } from '../util/sleep'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
    readonly headers?: Headers,
  ) {
    super(`HTTP ${status} for ${url}: ${body.slice(0, 300)}`)
    this.name = 'HttpError'
  }
}

export interface JsonResult<T> {
  data: T
  headers: Headers
}

const MAX_ATTEMPTS = 5
const MAX_RETRY_DELAY_MS = 120_000
const REQUEST_TIMEOUT_MS = 60_000

function backoff(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 30_000) + Math.floor(Math.random() * 250)
}

function retryDelay(response: Response, attempt: number): number {
  const retryAfterHeader = response.headers.get('retry-after')?.trim()
  if (retryAfterHeader) {
    const retryAfterSeconds = Number(retryAfterHeader)
    if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      return Math.min(retryAfterSeconds * 1000, MAX_RETRY_DELAY_MS)
    }
    const retryAfterDate = Date.parse(retryAfterHeader)
    if (Number.isFinite(retryAfterDate)) {
      const wait = retryAfterDate - Date.now()
      if (wait > 0) return Math.min(wait, MAX_RETRY_DELAY_MS)
    }
  }

  const reset = Number(response.headers.get('x-ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0) {
    const wait = reset * 1000 - Date.now()
    if (wait > 0) return Math.min(wait + 250, MAX_RETRY_DELAY_MS)
  }

  return backoff(attempt)
}

/**
 * Performs a JSON request with retries for rate limits, transient server failures and network errors.
 * Empty bodies (204) yield `undefined` because both APIs return them on successful writes.
 */
export async function requestJson<T>(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<JsonResult<T>> {
  for (let attempt = 0; ; attempt++) {
    let response: Response
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      response = await fetchImpl(url, { ...init, signal: controller.signal })
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS - 1) throw error
      await sleep(backoff(attempt))
      continue
    } finally {
      clearTimeout(timer)
    }

    const retryable = response.status === 429 || response.status >= 500
    if (retryable && attempt < MAX_ATTEMPTS - 1) {
      const delay = retryDelay(response, attempt)
      await response.body?.cancel()
      await sleep(delay)
      continue
    }

    if (!response.ok) {
      throw new HttpError(response.status, url, await response.text(), response.headers)
    }

    if (response.status === 204) {
      return { data: undefined as T, headers: response.headers }
    }

    const text = await response.text()
    if (text.length === 0) {
      return { data: undefined as T, headers: response.headers }
    }

    return { data: JSON.parse(text) as T, headers: response.headers }
  }
}
