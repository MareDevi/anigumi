export type ScoreFormat = 'POINT_100' | 'POINT_10_DECIMAL' | 'POINT_10' | 'POINT_5' | 'POINT_3'

export const DEFAULT_SCORE_FORMAT: ScoreFormat = 'POINT_10'

export function isScoreFormat(value: string): value is ScoreFormat {
  return (
    value === 'POINT_100' ||
    value === 'POINT_10_DECIMAL' ||
    value === 'POINT_10' ||
    value === 'POINT_5' ||
    value === 'POINT_3'
  )
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** AniList scores are always fetched with `score(format: POINT_100)`. */
export function canonicalScoreFromAniList(score100: number | null | undefined): number {
  if (!score100 || score100 <= 0) return 0
  return clamp(score100 / 10, 0, 10)
}

/** AniList accepts raw scores on a 100-point scale for writes. */
export function aniListScoreRaw(score10: number): number {
  return Math.round(clamp(score10, 0, 10) * 10)
}

/** Bangumi only stores whole-number ratings from 0 to 10. */
export function toBangumiRate(score10: number): number {
  return Math.round(clamp(score10, 0, 10))
}

/**
 * Projects a canonical 0-10 score onto AniList's lossy display scales so comparing
 * Bangumi ratings against POINT_5 / POINT_3 lists does not trigger repeated writes.
 */
export function toAniListFormatScore(score10: number, format: ScoreFormat): number {
  const raw = aniListScoreRaw(score10)
  if (raw <= 0) return 0
  switch (format) {
    case 'POINT_100':
      return raw
    case 'POINT_10_DECIMAL':
      return raw / 10
    case 'POINT_10':
      return toBangumiRate(score10)
    case 'POINT_5':
      if (raw < 30) return 1
      if (raw < 50) return 2
      if (raw < 70) return 3
      if (raw < 90) return 4
      return 5
    case 'POINT_3':
      if (raw <= 47) return 1
      if (raw <= 72) return 2
      return 3
  }
}

export function clampProgress(progress: number, totalEpisodes: number): number {
  const safe = Math.max(0, Math.floor(progress))
  return totalEpisodes > 0 ? Math.min(safe, totalEpisodes) : safe
}
