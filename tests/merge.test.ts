import { describe, expect, it } from 'vitest'
import { type EntryPair, type MergeOptions, planPair } from '../src/domain/merge'
import type { AniListEntry, BangumiEntry } from '../src/types'

function bangumi(overrides: Partial<BangumiEntry> = {}): BangumiEntry {
  return {
    subjectId: 1,
    title: 'Test Anime',
    titleCn: '测试动画',
    date: '2020-01-01',
    status: 'doing',
    progress: 0,
    score: 0,
    updatedAt: 0,
    totalEpisodes: 12,
    ...overrides,
  }
}

function anilist(overrides: Partial<AniListEntry> = {}): AniListEntry {
  return {
    mediaId: 2,
    titles: ['Test Anime'],
    year: 2020,
    status: 'doing',
    progress: 0,
    score: 0,
    updatedAt: 0,
    totalEpisodes: 12,
    ...overrides,
  }
}

function pair(b?: BangumiEntry, a?: AniListEntry): EntryPair {
  return {
    bangumiId: b?.subjectId ?? 1,
    anilistId: a?.mediaId ?? 2,
    title: b?.title ?? a?.titles[0] ?? 'Test Anime',
    bangumi: b,
    anilist: a,
  }
}

function options(overrides: Partial<MergeOptions> = {}): MergeOptions {
  return {
    direction: 'both',
    strategy: 'newest',
    syncScore: true,
    ...overrides,
  }
}

describe('planPair progress', () => {
  it('propagates the larger progress regardless of timestamps', () => {
    const actions = planPair(
      pair(bangumi({ progress: 5, updatedAt: 0 }), anilist({ progress: 2, updatedAt: 9_000 })),
      options(),
    )
    expect(actions).toEqual([
      {
        kind: 'update',
        target: 'anilist',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { progress: 5 },
      },
    ])
  })

  it('never lowers progress on the side that is ahead', () => {
    const actions = planPair(pair(bangumi({ progress: 3 }), anilist({ progress: 9 })), options())
    expect(actions).toEqual([
      {
        kind: 'update',
        target: 'bangumi',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { progress: 9 },
      },
    ])
  })

  it('clamps progress to the target episode count', () => {
    const actions = planPair(
      pair(bangumi({ progress: 20 }), anilist({ progress: 0, totalEpisodes: 12 })),
      options(),
    )
    expect(actions[0]?.patch.progress).toBe(12)
  })
})

describe('planPair status and score', () => {
  it('uses the newest collection for status', () => {
    const actions = planPair(
      pair(bangumi({ updatedAt: 100 }), anilist({ status: 'done', updatedAt: 200 })),
      options(),
    )
    expect(actions).toEqual([
      {
        kind: 'update',
        target: 'bangumi',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { status: 'done' },
      },
    ])
  })

  it('honors an explicit strategy over timestamps', () => {
    const actions = planPair(
      pair(bangumi({ updatedAt: 100 }), anilist({ status: 'done', updatedAt: 200 })),
      options({ strategy: 'bangumi' }),
    )
    expect(actions).toEqual([
      {
        kind: 'update',
        target: 'anilist',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { status: 'doing' },
      },
    ])
  })

  it('preserves AniList decimals that round to the Bangumi score', () => {
    const first = planPair(
      pair(bangumi({ score: 9, updatedAt: 300 }), anilist({ score: 8.5, updatedAt: 100 })),
      options(),
    )
    expect(first).toEqual([])

    const second = planPair(
      pair(bangumi({ score: 10, updatedAt: 300 }), anilist({ score: 8.5, updatedAt: 100 })),
      options(),
    )
    expect(second).toEqual([
      {
        kind: 'update',
        target: 'anilist',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { score: 10 },
      },
    ])
  })

  it('does not overwrite a decimal AniList score with its Bangumi rounded twin', () => {
    const actions = planPair(
      pair(bangumi({ score: 7, updatedAt: 400 }), anilist({ score: 7.1, updatedAt: 100 })),
      options(),
    )
    expect(actions).toEqual([])

    const changed = planPair(
      pair(bangumi({ score: 8, updatedAt: 400 }), anilist({ score: 7.1, updatedAt: 100 })),
      options(),
    )
    expect(changed).toEqual([
      {
        kind: 'update',
        target: 'anilist',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { score: 8 },
      },
    ])
  })

  it('propagates a rating from the only side that has one', () => {
    const actions = planPair(
      pair(bangumi({ score: 0, updatedAt: 200 }), anilist({ score: 8, updatedAt: 100 })),
      options(),
    )
    expect(actions).toEqual([
      {
        kind: 'update',
        target: 'bangumi',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { score: 8 },
      },
    ])
  })

  it('does not invent a rating when neither side has one', () => {
    const actions = planPair(
      pair(bangumi({ score: 0, updatedAt: 100 }), anilist({ score: 0, updatedAt: 200 })),
      options(),
    )
    expect(actions).toEqual([])
  })

  it('can update both services when each wins a different field', () => {
    const actions = planPair(
      pair(
        bangumi({ status: 'done', progress: 1, updatedAt: 300 }),
        anilist({ status: 'doing', progress: 5, updatedAt: 100 }),
      ),
      options(),
    )
    expect(actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'bangumi', patch: { progress: 5 } }),
        expect.objectContaining({ target: 'anilist', patch: { status: 'done' } }),
      ]),
    )
    expect(actions).toHaveLength(2)
  })
})

describe('planPair direction and creation', () => {
  it('creates the missing AniList entry', () => {
    const actions = planPair(pair(bangumi({ status: 'doing', progress: 3, score: 8 })), options())
    expect(actions).toEqual([
      {
        kind: 'create',
        target: 'anilist',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { status: 'doing', progress: 3, score: 8 },
      },
    ])
  })

  it('creates the missing Bangumi entry', () => {
    const actions = planPair(pair(undefined, anilist({ status: 'wish' })), options())
    expect(actions).toEqual([
      {
        kind: 'create',
        target: 'bangumi',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { status: 'wish' },
      },
    ])
  })

  it('does not write in the forbidden direction', () => {
    const actions = planPair(
      pair(bangumi({ progress: 4 })),
      options({ direction: 'anilist-to-bangumi' }),
    )
    expect(actions).toEqual([])
  })

  it('only flows forward in a one-way direction', () => {
    const actions = planPair(
      pair(bangumi({ progress: 3 }), anilist({ progress: 5, status: 'done' })),
      options({ direction: 'bangumi-to-anilist' }),
    )
    expect(actions).toEqual([
      {
        kind: 'update',
        target: 'anilist',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { status: 'doing' },
      },
    ])
  })
})

describe('planPair book volumes and chapters', () => {
  it('syncs chapters and volumes independently in both directions', () => {
    const actions = planPair(
      pair(
        bangumi({ progress: 0, volumeProgress: 11, totalEpisodes: 199, totalVolumes: 14 }),
        anilist({ progress: 150, volumeProgress: 0, totalEpisodes: 199, totalVolumes: 14 }),
      ),
      options(),
    )
    expect(actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'bangumi', patch: { progress: 150 } }),
        expect.objectContaining({ target: 'anilist', patch: { volumeProgress: 11 } }),
      ]),
    )
    expect(actions).toHaveLength(2)
  })

  it('clamps volume progress to the target known volume count', () => {
    const actions = planPair(
      pair(
        bangumi({ progress: 100, volumeProgress: 15, totalEpisodes: 0, totalVolumes: 15 }),
        anilist({ progress: 100, volumeProgress: 22, totalEpisodes: 130, totalVolumes: 15 }),
      ),
      options(),
    )
    expect(actions).toEqual([])
  })

  it('copies volumeProgress when creating a missing book entry', () => {
    const actions = planPair(
      pair(undefined, anilist({ status: 'doing', progress: 3, volumeProgress: 8, score: 9 })),
      options(),
    )
    expect(actions).toEqual([
      {
        kind: 'create',
        target: 'bangumi',
        ids: { bangumiId: 1, anilistId: 2, title: 'Test Anime' },
        patch: { status: 'doing', progress: 3, volumeProgress: 8, score: 9 },
      },
    ])
  })
})
