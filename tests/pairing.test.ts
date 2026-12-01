import { describe, expect, it } from 'vitest'
import { buildMappingIndexFromPairs } from '../src/clients/mapping'
import { pairByMapping } from '../src/sync'
import type { AniListEntry, BangumiEntry } from '../src/types'

function bangumi(id: number): BangumiEntry {
  return {
    subjectId: id,
    title: `Bangumi ${id}`,
    titleCn: '',
    date: '2020-01-01',
    status: 'doing',
    progress: 0,
    score: 0,
    updatedAt: 0,
    totalEpisodes: 12,
  }
}

function anilist(id: number): AniListEntry {
  return {
    mediaId: id,
    titles: [`AniList ${id}`],
    year: 2020,
    status: 'doing',
    progress: 0,
    score: 0,
    updatedAt: 0,
    totalEpisodes: 12,
  }
}

describe('pairByMapping', () => {
  it('pairs entries linked by the dataset', () => {
    const result = pairByMapping([bangumi(1)], [anilist(10)], buildMappingIndexFromPairs([[1, 10]]))

    expect(result.pairs).toHaveLength(1)
    expect(result.pairs[0]?.bangumi?.subjectId).toBe(1)
    expect(result.pairs[0]?.anilist?.mediaId).toBe(10)
    expect(result.unmatchedBangumi).toEqual([])
    expect(result.unmatchedAniList).toEqual([])
  })

  it('pairs a known id whose target entry is missing so it can be created', () => {
    const result = pairByMapping([bangumi(1)], [], buildMappingIndexFromPairs([[1, 10]]))

    expect(result.pairs).toHaveLength(1)
    expect(result.pairs[0]?.bangumi?.subjectId).toBe(1)
    expect(result.pairs[0]?.anilist).toBeUndefined()
  })

  it('maps an AniList entry to an uncollected Bangumi subject', () => {
    const result = pairByMapping([], [anilist(10)], buildMappingIndexFromPairs([[1, 10]]))

    expect(result.pairs).toHaveLength(1)
    expect(result.pairs[0]?.anilist?.mediaId).toBe(10)
    expect(result.pairs[0]?.bangumi).toBeUndefined()
  })

  it('uses a split AniList entry only once', () => {
    const result = pairByMapping(
      [bangumi(1), bangumi(2)],
      [anilist(10)],
      buildMappingIndexFromPairs([
        [1, 10],
        [2, 10],
      ]),
    )

    expect(result.pairs).toHaveLength(1)
    expect(result.pairs[0]?.bangumi?.subjectId).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.unmatchedBangumi).toHaveLength(0)
    expect(result.unmatchedAniList).toHaveLength(0)
  })

  it('leaves entries without a mapping for the search fallback', () => {
    const result = pairByMapping([bangumi(1)], [anilist(10)], buildMappingIndexFromPairs([]))

    expect(result.pairs).toEqual([])
    expect(result.unmatchedBangumi).toHaveLength(1)
    expect(result.unmatchedAniList).toHaveLength(1)
  })
})
