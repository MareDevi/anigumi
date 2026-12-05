import { DEFAULT_MAPPING_URL } from './clients/mapping'
import { type Direction, MEDIA_TYPES, type MediaType, type Strategy } from './types'

export type Env = Record<string, string | undefined>

export interface SyncConfig {
  bangumiToken: string
  anilistToken: string
  mediaTypes: MediaType[]
  direction: Direction
  strategy: Strategy
  syncScore: boolean
  dryRun: boolean
  mappingUrl: string
  userAgent: string
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigurationError'
  }
}

const DEFAULT_USER_AGENT = 'anigumi/0.1 (Bangumi-AniList sync)'

function required(value: string | undefined, name: string): string {
  if (!value || value.trim().length === 0) {
    throw new ConfigurationError(`${name} is required`)
  }
  return value.trim()
}

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value.trim().length === 0) return fallback
  const normalized = value.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false
  throw new ConfigurationError(`${name} must be a boolean, got "${value}"`)
}

function parseDirection(value: string | undefined): Direction {
  const normalized = (value?.trim() || 'both').toLowerCase()
  if (
    normalized === 'both' ||
    normalized === 'bangumi-to-anilist' ||
    normalized === 'anilist-to-bangumi'
  ) {
    return normalized
  }
  throw new ConfigurationError(
    `SYNC_DIRECTION must be "both", "bangumi-to-anilist" or "anilist-to-bangumi", got "${value}"`,
  )
}

function parseStrategy(value: string | undefined): Strategy {
  const normalized = (value?.trim() || 'newest').toLowerCase()
  if (normalized === 'newest' || normalized === 'bangumi' || normalized === 'anilist') {
    return normalized
  }
  throw new ConfigurationError(
    `SYNC_STRATEGY must be "newest", "bangumi" or "anilist", got "${value}"`,
  )
}

function parseMediaTypes(value: string | undefined): MediaType[] {
  const raw = value?.trim().toLowerCase()
  if (!raw || raw === 'all') return [...MEDIA_TYPES]

  const selected = new Set<MediaType>()
  for (const part of raw.split(',')) {
    const token = part.trim()
    if (token.length === 0) continue
    if (token === 'anime') selected.add('anime')
    else if (token === 'book' || token === 'manga' || token === 'novel') selected.add('book')
    else {
      throw new ConfigurationError(
        `SYNC_MEDIA must be "all" or a comma-separated list of "anime", "book" ("manga"/"novel"), got "${value}"`,
      )
    }
  }
  if (selected.size === 0) {
    throw new ConfigurationError(`SYNC_MEDIA must select at least one media type, got "${value}"`)
  }
  return MEDIA_TYPES.filter((type) => selected.has(type))
}

export function loadConfig(env: Env): SyncConfig {
  // Read early so a missing token fails before any network request.
  const bangumiToken = required(env.BANGUMI_TOKEN, 'BANGUMI_TOKEN')
  const anilistToken = required(env.ANILIST_TOKEN, 'ANILIST_TOKEN')

  return {
    bangumiToken,
    anilistToken,
    mediaTypes: parseMediaTypes(env.SYNC_MEDIA),
    direction: parseDirection(env.SYNC_DIRECTION),
    strategy: parseStrategy(env.SYNC_STRATEGY),
    syncScore: parseBoolean(env.SYNC_SCORE, true, 'SYNC_SCORE'),
    dryRun: parseBoolean(env.DRY_RUN, false, 'DRY_RUN'),
    mappingUrl: env.MAPPING_URL?.trim() || DEFAULT_MAPPING_URL,
    userAgent: env.USER_AGENT?.trim() || DEFAULT_USER_AGENT,
  }
}
