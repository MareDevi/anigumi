import type {
  AniListEntry,
  BangumiEntry,
  Direction,
  Service,
  Status,
  Strategy,
  WatchEntry,
} from '../types'
import {
  clampProgress,
  DEFAULT_SCORE_FORMAT,
  type ScoreFormat,
  toAniListFormatScore,
  toBangumiRate,
} from './score'

export interface PairIds {
  bangumiId: number
  anilistId: number
  title: string
}

export interface EntryPair extends PairIds {
  bangumi?: BangumiEntry
  anilist?: AniListEntry
}

export interface Patch {
  status?: Status
  /** Canonical 0-10 score; each client converts it to its own scale. */
  score?: number
  /** Absolute watched-episode count after this sync. */
  progress?: number
}

export interface Action {
  kind: 'create' | 'update'
  target: Service
  ids: PairIds
  patch: Patch
}

export interface MergeOptions {
  direction: Direction
  strategy: Strategy
  syncScore: boolean
  anilistScoreFormat?: ScoreFormat
}

export function directionAllows(direction: Direction, target: Service): boolean {
  if (direction === 'both') return true
  return direction === 'bangumi-to-anilist' ? target === 'anilist' : target === 'bangumi'
}

function statusSourceSide(
  bangumi: BangumiEntry,
  anilist: AniListEntry,
  options: MergeOptions,
): Service {
  if (options.direction === 'bangumi-to-anilist') return 'bangumi'
  if (options.direction === 'anilist-to-bangumi') return 'anilist'
  if (options.strategy === 'bangumi') return 'bangumi'
  if (options.strategy === 'anilist') return 'anilist'
  return anilist.updatedAt > bangumi.updatedAt ? 'anilist' : 'bangumi'
}

function scoreSourceSide(
  bangumi: BangumiEntry,
  anilist: AniListEntry,
  options: MergeOptions,
): Service | null {
  if (options.direction === 'bangumi-to-anilist') return bangumi.score > 0 ? 'bangumi' : null
  if (options.direction === 'anilist-to-bangumi') return anilist.score > 0 ? 'anilist' : null
  if (bangumi.score > 0 && anilist.score > 0) return statusSourceSide(bangumi, anilist, options)
  if (bangumi.score > 0) return 'bangumi'
  if (anilist.score > 0) return 'anilist'
  return null
}

function idsOf(pair: EntryPair): PairIds {
  return { bangumiId: pair.bangumiId, anilistId: pair.anilistId, title: pair.title }
}

function createAction(
  pair: EntryPair,
  target: Service,
  source: WatchEntry,
  options: MergeOptions,
): Action[] {
  if (!directionAllows(options.direction, target)) return []

  const patch: Patch = { status: source.status }
  if (source.progress > 0) patch.progress = source.progress
  if (options.syncScore && source.score > 0) {
    if (target === 'anilist' || toBangumiRate(source.score) > 0) {
      patch.score = source.score
    }
  }

  return [{ kind: 'create', target, ids: idsOf(pair), patch }]
}

function planBoth(
  pair: EntryPair,
  bangumi: BangumiEntry,
  anilist: AniListEntry,
  options: MergeOptions,
): Action[] {
  const patches: Record<Service, Patch> = { bangumi: {}, anilist: {} }

  // Status and score follow one authoritative side.
  const sourceSide = statusSourceSide(bangumi, anilist, options)
  const source = sourceSide === 'bangumi' ? bangumi : anilist
  const target: Service = sourceSide === 'bangumi' ? 'anilist' : 'bangumi'
  const targetEntry = target === 'bangumi' ? bangumi : anilist

  if (source.status !== targetEntry.status) {
    patches[target].status = source.status
  }

  const scoreSide = scoreSourceSide(bangumi, anilist, options)
  if (scoreSide && options.syncScore) {
    const scoreSource = scoreSide === 'bangumi' ? bangumi : anilist
    const scoreTarget: Service = scoreSide === 'bangumi' ? 'anilist' : 'bangumi'
    const anilistFormat = options.anilistScoreFormat ?? DEFAULT_SCORE_FORMAT

    if (scoreTarget === 'bangumi') {
      // Never round a tiny AniList score (< 0.5) down to 0 and clear Bangumi's rating.
      const nextRate = toBangumiRate(scoreSource.score)
      if (nextRate > 0 && nextRate !== bangumi.score) {
        patches.bangumi.score = scoreSource.score
      }
    } else {
      // Compare at the coarser of Bangumi's 10-point integer precision and AniList's
      // configured score format so neither decimal AniList scores nor POINT_5/POINT_3
      // buckets trigger repeated no-op writes.
      const differs =
        anilistFormat === 'POINT_5' || anilistFormat === 'POINT_3'
          ? toAniListFormatScore(anilist.score, anilistFormat) !==
            toAniListFormatScore(scoreSource.score, anilistFormat)
          : toBangumiRate(anilist.score) !== toBangumiRate(scoreSource.score)
      if (differs) patches.anilist.score = scoreSource.score
    }
  }

  // Progress is monotonic: the side that watched more is the source, regardless of timestamps.
  // Bangumi's collection timestamp is documented as unreliable for episode changes, so this
  // avoids losing progress instead of trusting a stale clock.
  const progressTarget: Service | undefined =
    options.direction === 'anilist-to-bangumi'
      ? 'bangumi'
      : options.direction === 'bangumi-to-anilist'
        ? 'anilist'
        : bangumi.progress > anilist.progress
          ? 'anilist'
          : anilist.progress > bangumi.progress
            ? 'bangumi'
            : undefined

  if (progressTarget) {
    const sourceProgress = progressTarget === 'anilist' ? bangumi.progress : anilist.progress
    const targetEntryForProgress = progressTarget === 'anilist' ? anilist : bangumi
    const advances =
      progressTarget === 'anilist'
        ? bangumi.progress > anilist.progress
        : anilist.progress > bangumi.progress

    if (advances) {
      const progress = clampProgress(sourceProgress, targetEntryForProgress.totalEpisodes)
      if (progress > targetEntryForProgress.progress) {
        patches[progressTarget].progress = progress
      }
    }
  }

  const actions: Action[] = []
  for (const service of ['bangumi', 'anilist'] as const) {
    if (Object.keys(patches[service]).length > 0) {
      actions.push({
        kind: 'update',
        target: service,
        ids: idsOf(pair),
        patch: patches[service],
      })
    }
  }
  return actions
}

/**
 * Computes the minimal writes needed to reconcile one matched pair.
 * Returns zero actions when the pair is already consistent, or when the configured
 * direction forbids the only possible write.
 */
export function planPair(pair: EntryPair, options: MergeOptions): Action[] {
  const { bangumi, anilist } = pair
  if (bangumi && anilist) return planBoth(pair, bangumi, anilist, options)
  if (bangumi) return createAction(pair, 'anilist', bangumi, options)
  if (anilist) return createAction(pair, 'bangumi', anilist, options)
  return []
}
