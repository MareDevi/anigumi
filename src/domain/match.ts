import type { BookKind } from '../types'

export interface MatchSource {
  titles: readonly string[]
  year?: number | null
  episodes?: number | null
  volumes?: number | null
  bookKind?: BookKind | null
  /** True when the candidate represents a series container rather than an individual volume. */
  series?: boolean | null
}

export interface MatchCandidate extends MatchSource {
  id: number
}

export interface MatchOptions {
  /**
   * Maximum allowed year difference between services.
   * Anime uses 0 (air years match); books allow a small gap because Bangumi often records
   * the first tankobon release date while AniList records serialization start.
   */
  yearTolerance?: number
  /** Prefer series container entries over standalone volumes when both match. */
  preferSeries?: boolean
}

/** Folds width, case, punctuation and spacing so Japanese/English variants compare safely. */
export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function bigrams(value: string): Map<string, number> {
  const grams = new Map<string, number>()
  for (let index = 0; index < value.length - 1; index++) {
    const gram = value.slice(index, index + 2)
    grams.set(gram, (grams.get(gram) ?? 0) + 1)
  }
  return grams
}

function diceCoefficient(left: string, right: string): number {
  if (left === right) return 1
  if (left.length < 2 || right.length < 2) return 0

  const a = bigrams(left)
  const b = bigrams(right)
  const totalA = left.length - 1
  const totalB = right.length - 1

  let shared = 0
  for (const [gram, countA] of a) {
    const countB = b.get(gram)
    if (countB !== undefined) shared += Math.min(countA, countB)
  }
  return (2 * shared) / (totalA + totalB)
}

interface SimilarityResult {
  similarity: number
  exact: boolean
}

function normalizedTitles(titles: readonly string[]): string[] {
  return titles.map(normalizeTitle).filter((value) => value.length > 0)
}

function compareNormalizedTitles(a: readonly string[], b: readonly string[]): SimilarityResult {
  let best = 0
  for (const one of a) {
    for (const other of b) {
      if (one === other) return { similarity: 1, exact: true }
      best = Math.max(best, diceCoefficient(one, other))
    }
  }
  return { similarity: best, exact: false }
}

/** Highest title similarity in [0, 1] across all title variants. */
export function titleSimilarity(left: readonly string[], right: readonly string[]): number {
  return compareNormalizedTitles(normalizedTitles(left), normalizedTitles(right)).similarity
}

function bookKindCompatible(source: MatchSource, candidate: MatchSource): boolean {
  if (source.bookKind == null || candidate.bookKind == null) return true
  return source.bookKind === candidate.bookKind
}

function yearDistance(source: MatchSource, candidate: MatchSource): number | null {
  if (source.year == null || candidate.year == null) return null
  return Math.abs(source.year - candidate.year)
}

function yearsCompatible(
  source: MatchSource,
  candidate: MatchSource,
  yearTolerance: number,
): boolean {
  const distance = yearDistance(source, candidate)
  return distance === null || distance <= yearTolerance
}

function bookCountsAgree(source: MatchSource, candidate: MatchSource): boolean {
  if (source.volumes != null && candidate.volumes != null) {
    return source.volumes === candidate.volumes
  }
  if (source.episodes != null && candidate.episodes != null) {
    return source.episodes === candidate.episodes
  }
  return false
}

function acceptable(
  source: MatchSource,
  candidate: MatchSource,
  match: SimilarityResult,
  yearTolerance: number,
): boolean {
  if (!bookKindCompatible(source, candidate)) return false
  if (!yearsCompatible(source, candidate, yearTolerance)) return false

  if (match.exact) {
    if (source.year == null || candidate.year == null) {
      if (yearTolerance > 0) {
        if (source.volumes != null && candidate.volumes != null) {
          return source.volumes === candidate.volumes
        }
        if (source.episodes != null && candidate.episodes != null) {
          return source.episodes === candidate.episodes
        }
      } else if (source.episodes != null && candidate.episodes != null) {
        // With no year on either side, episode count is the only remaining discriminator.
        return source.episodes === candidate.episodes
      }
    }
    return true
  }

  // Fuzzy titles are only trusted when both services agree on year and volume/episode count.
  if (match.similarity < 0.9 || source.year == null || candidate.year == null) return false
  if (yearTolerance > 0) return bookCountsAgree(source, candidate)

  return (
    source.episodes != null && candidate.episodes != null && source.episodes === candidate.episodes
  )
}

/**
 * Picks a single confident candidate. Multiple near-equal candidates are treated as ambiguous
 * because attaching the wrong media is worse than skipping an entry.
 */
export function pickTitleMatch(
  source: MatchSource,
  candidates: readonly MatchCandidate[],
  options: MatchOptions = {},
): MatchCandidate | null {
  const yearTolerance = options.yearTolerance ?? 0
  const preferSeries = options.preferSeries ?? false
  const sourceTitles = normalizedTitles(source.titles)

  const ranked = candidates
    .map((candidate) => {
      const match = compareNormalizedTitles(sourceTitles, normalizedTitles(candidate.titles))
      return { candidate, yearDiff: yearDistance(source, candidate), ...match }
    })
    .filter(({ candidate, similarity, exact }) =>
      acceptable(source, candidate, { similarity, exact }, yearTolerance),
    )
    .sort((left, right) => {
      if (left.exact !== right.exact) return left.exact ? -1 : 1
      if (preferSeries) {
        const leftSeries = left.candidate.series === true
        const rightSeries = right.candidate.series === true
        if (leftSeries !== rightSeries) return leftSeries ? -1 : 1
      }
      if (left.yearDiff !== null && right.yearDiff !== null && left.yearDiff !== right.yearDiff) {
        return left.yearDiff - right.yearDiff
      }
      return right.similarity - left.similarity
    })

  const best = ranked[0]
  if (!best) return null

  const runnerUp = ranked[1]
  if (runnerUp) {
    if (best.exact && !runnerUp.exact) return best.candidate
    if (preferSeries && best.candidate.series === true && runnerUp.candidate.series !== true) {
      return best.candidate
    }
    if (best.yearDiff !== null && runnerUp.yearDiff !== null && best.yearDiff < runnerUp.yearDiff) {
      return best.candidate
    }
    if (best.similarity - runnerUp.similarity < 0.05) return null
  }

  return best.candidate
}
