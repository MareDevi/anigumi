import { describe, expect, it, vi } from 'vitest'
import { AniListClient, parseAniListBookKind } from '../src/clients/anilist'
import { BangumiClient, parseBangumiBookKind } from '../src/clients/bangumi'
import { loadConfig } from '../src/config'
import { pairBooksLocally } from '../src/sync'
import type { AniListEntry, BangumiEntry } from '../src/types'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('book kind parsing and config', () => {
  it('maps Bangumi book platforms and excludes non-manga/novel books', () => {
    expect(parseBangumiBookKind('漫画')).toBe('manga')
    expect(parseBangumiBookKind('小说')).toBe('novel')
    expect(parseBangumiBookKind('画集')).toBeUndefined()
    expect(parseBangumiBookKind('其他')).toBeUndefined()
  })

  it('maps AniList manga formats to manga or novel', () => {
    expect(parseAniListBookKind('MANGA')).toBe('manga')
    expect(parseAniListBookKind('ONE_SHOT')).toBe('manga')
    expect(parseAniListBookKind('NOVEL')).toBe('novel')
    expect(parseAniListBookKind('TV')).toBeUndefined()
  })

  it('parses SYNC_MEDIA defaults and explicit values', () => {
    const base = { BANGUMI_TOKEN: 'b', ANILIST_TOKEN: 'a' }
    expect(loadConfig(base).mediaTypes).toEqual(['anime', 'book'])
    expect(loadConfig({ ...base, SYNC_MEDIA: 'anime' }).mediaTypes).toEqual(['anime'])
    expect(loadConfig({ ...base, SYNC_MEDIA: 'manga' }).mediaTypes).toEqual(['book'])
    expect(loadConfig({ ...base, SYNC_MEDIA: 'book,anime' }).mediaTypes).toEqual(['anime', 'book'])
    expect(() => loadConfig({ ...base, SYNC_MEDIA: 'music' })).toThrow(/SYNC_MEDIA/)
  })
})

describe('pairBooksLocally', () => {
  it('pairs books by normalized title and book kind without mixing manga and novels', () => {
    const bangumiBooks: BangumiEntry[] = [
      {
        subjectId: 361988,
        mediaType: 'book',
        bookKind: 'manga',
        series: true,
        title: 'タコピーの原罪',
        titleCn: '章鱼哔的原罪',
        date: '2022-03-04',
        status: 'done',
        progress: 0,
        volumeProgress: 0,
        score: 10,
        updatedAt: 0,
        totalEpisodes: 16,
        totalVolumes: 2,
      },
      {
        subjectId: 349274,
        mediaType: 'book',
        bookKind: 'manga',
        series: true,
        title: '佐々木とピーちゃん',
        titleCn: '佐佐木大叔与小哔',
        date: '2021-06-25',
        status: 'doing',
        progress: 5,
        volumeProgress: 1,
        score: 0,
        updatedAt: 0,
        totalEpisodes: 0,
        totalVolumes: 0,
      },
    ]

    const anilistBooks: AniListEntry[] = [
      {
        mediaId: 142568,
        mediaType: 'book',
        bookKind: 'manga',
        titles: ['タコピーの原罪', 'Takopii no Genzai'],
        year: 2021,
        status: 'done',
        progress: 16,
        volumeProgress: 2,
        score: 8,
        updatedAt: 0,
        totalEpisodes: 16,
        totalVolumes: 2,
      },
      {
        mediaId: 134500,
        mediaType: 'book',
        bookKind: 'novel',
        titles: ['佐々木とピーちゃん', 'Sasaki to Pii-chan'],
        year: 2021,
        status: 'doing',
        progress: 10,
        volumeProgress: 0,
        score: 7.5,
        updatedAt: 0,
        totalEpisodes: 0,
        totalVolumes: 0,
      },
    ]

    const result = pairBooksLocally(bangumiBooks, anilistBooks)
    expect(result.pairs).toHaveLength(1)
    expect(result.pairs[0]?.bangumiId).toBe(361988)
    expect(result.pairs[0]?.anilistId).toBe(142568)
    expect(result.unmatchedBangumi.map((entry) => entry.subjectId)).toEqual([349274])
    expect(result.unmatchedAniList.map((entry) => entry.mediaId)).toEqual([134500])
  })
})

describe('book client writes', () => {
  it('writes Bangumi book ep_status and vol_status directly without calling /episodes', async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = []
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      calls.push({
        url,
        method: init?.method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      })
      return jsonResponse(null, 204)
    })

    const client = new BangumiClient('token', 'agent', fetchMock as typeof fetch)
    await client.save({
      subjectId: 240256,
      create: false,
      mediaType: 'book',
      status: 'done',
      progress: 199,
      volumeProgress: 14,
      score: 8,
    })

    expect(calls).toEqual([
      {
        url: 'https://api.bgm.tv/v0/users/-/collections/240256',
        method: 'POST',
        body: { type: 2, rate: 8, ep_status: 199, vol_status: 14 },
      },
    ])
  })

  it('writes AniList progressVolumes alongside progress', async () => {
    let sentVariables: Record<string, unknown> | undefined
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as { variables: Record<string, unknown> }
      sentVariables = parsed.variables
      return jsonResponse({ data: { SaveMediaListEntry: { id: 1 } } })
    })

    const client = new AniListClient('token', fetchMock as typeof fetch)
    await client.save({
      mediaId: 101557,
      status: 'doing',
      progress: 120,
      volumeProgress: 11,
      score: 8,
    })

    expect(sentVariables).toEqual({
      mediaId: 101557,
      status: 'CURRENT',
      progress: 120,
      progressVolumes: 11,
      scoreRaw: 80,
    })
  })
})
