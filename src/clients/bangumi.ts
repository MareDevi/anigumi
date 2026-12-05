import type { MatchCandidate } from '../domain/match'
import { toBangumiRate } from '../domain/score'
import { fromBangumiStatus, toBangumiStatus } from '../domain/status'
import type { BangumiEntry, BookKind, MediaType, Status } from '../types'
import { HttpError, requestJson } from './http'
import { Pacer } from './pacer'

const API_URL = 'https://api.bgm.tv'
const PAGE_SIZE = 50
const BOOK_SEARCH_LIMIT = 20
const EPISODE_PAGE_SIZE = 1000
const EPISODE_PATCH_BATCH_SIZE = 200

interface RawSubject {
  id: number
  name?: string | null
  name_cn?: string | null
  date?: string | null
  eps?: number | null
  volumes?: number | null
  platform?: string | null
  series?: boolean | null
}

interface RawCollection {
  subject_id: number
  subject_type?: number
  type: number
  rate?: number | null
  ep_status?: number | null
  vol_status?: number | null
  updated_at?: string | null
  subject?: RawSubject | null
}

interface RawEpisodeCollection {
  type?: number | null
  episode?: { id: number; sort?: number | null; type?: number | null } | null
}

interface Page<T> {
  total?: number
  data?: T[]
}

export interface BangumiUser {
  id: number
  username: string
  nickname: string
}

function parseYear(date: string | null | undefined): number | null {
  if (!date) return null
  const year = Number.parseInt(date.slice(0, 4), 10)
  return Number.isFinite(year) ? year : null
}

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

export function parseBangumiBookKind(platform: string | null | undefined): BookKind | undefined {
  const normalized = platform?.trim()
  if (normalized === '漫画') return 'manga'
  if (normalized === '小说') return 'novel'
  return undefined
}

export class BangumiClient {
  private readonly pacer = new Pacer(150)
  private readonly episodeCache = new Map<
    number,
    Array<{ id: number; sort: number; state: number }>
  >()

  constructor(
    private readonly token: string,
    private readonly userAgent: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    await this.pacer.wait()
    try {
      const result = await requestJson<T>(
        `${API_URL}${path}`,
        {
          ...init,
          headers: {
            Authorization: `Bearer ${this.token}`,
            'User-Agent': this.userAgent,
            Accept: 'application/json',
            ...(init.headers as Record<string, string> | undefined),
          },
        },
        this.fetchImpl,
      )
      this.pacer.observe(result.headers)
      return result.data
    } catch (error) {
      if (error instanceof HttpError && error.headers) {
        this.pacer.observe(error.headers)
      }
      throw error
    }
  }

  async me(): Promise<BangumiUser> {
    const user = await this.request<{ id: number; username: string; nickname?: string }>('/v0/me')
    return { id: user.id, username: user.username, nickname: user.nickname ?? user.username }
  }

  async listAnime(username: string): Promise<BangumiEntry[]> {
    const entries = new Map<number, BangumiEntry>()
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await this.request<Page<RawCollection>>(
        `/v0/users/${encodeURIComponent(username)}/collections?subject_type=2&limit=${PAGE_SIZE}&offset=${offset}`,
      )
      const rows = page.data ?? []

      for (const row of rows) {
        if (entries.has(row.subject_id)) continue
        if (row.subject_type !== undefined && row.subject_type !== 2) continue
        const status = fromBangumiStatus(row.type)
        if (!status) continue
        entries.set(row.subject_id, {
          subjectId: row.subject_id,
          mediaType: 'anime',
          title: row.subject?.name ?? '',
          titleCn: row.subject?.name_cn ?? '',
          date: row.subject?.date ?? '',
          status,
          progress: Math.max(0, row.ep_status ?? 0),
          score: Math.max(0, Math.min(10, row.rate ?? 0)),
          updatedAt: parseTimestamp(row.updated_at),
          totalEpisodes: Math.max(0, row.subject?.eps ?? 0),
        })
      }

      if (rows.length < PAGE_SIZE) break
      if (page.total !== undefined && offset + rows.length >= page.total) break
    }
    return [...entries.values()]
  }

  /**
   * Lists book collections (`subject_type=1`) and enriches each with `/v0/subjects/{id}`
   * because collection responses use `SlimSubject` without `platform` or `series`.
   * Non-manga/novel books (e.g. artbooks) are excluded.
   */
  async listBooks(username: string): Promise<BangumiEntry[]> {
    const rawRows = new Map<number, { row: RawCollection; status: Status }>()
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await this.request<Page<RawCollection>>(
        `/v0/users/${encodeURIComponent(username)}/collections?subject_type=1&limit=${PAGE_SIZE}&offset=${offset}`,
      )
      const rows = page.data ?? []

      for (const row of rows) {
        if (rawRows.has(row.subject_id)) continue
        if (row.subject_type !== undefined && row.subject_type !== 1) continue
        const status = fromBangumiStatus(row.type)
        if (!status) continue
        rawRows.set(row.subject_id, { row, status })
      }

      if (rows.length < PAGE_SIZE) break
      if (page.total !== undefined && offset + rows.length >= page.total) break
    }

    const entries: BangumiEntry[] = []
    for (const { row, status } of rawRows.values()) {
      const subject = await this.request<RawSubject>(`/v0/subjects/${row.subject_id}`)
      const bookKind = parseBangumiBookKind(subject.platform)
      if (!bookKind) continue

      entries.push({
        subjectId: row.subject_id,
        mediaType: 'book',
        bookKind,
        series: Boolean(subject.series),
        title: subject.name ?? row.subject?.name ?? '',
        titleCn: subject.name_cn ?? row.subject?.name_cn ?? '',
        date: subject.date ?? row.subject?.date ?? '',
        status,
        progress: Math.max(0, row.ep_status ?? 0),
        volumeProgress: Math.max(0, row.vol_status ?? 0),
        score: Math.max(0, Math.min(10, row.rate ?? 0)),
        updatedAt: parseTimestamp(row.updated_at),
        totalEpisodes: Math.max(0, subject.eps ?? row.subject?.eps ?? 0),
        totalVolumes: Math.max(0, subject.volumes ?? row.subject?.volumes ?? 0),
      })
    }
    return entries
  }

  async search(keyword: string): Promise<MatchCandidate[]> {
    const page = await this.request<Page<RawSubject>>('/v0/search/subjects?limit=10', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword, filter: { type: [2] }, sort: 'match' }),
    })

    return (page.data ?? []).map((subject) => ({
      id: subject.id,
      titles: [subject.name, subject.name_cn].filter(
        (title): title is string => typeof title === 'string' && title.length > 0,
      ),
      year: parseYear(subject.date),
      episodes: subject.eps && subject.eps > 0 ? subject.eps : null,
    }))
  }

  async searchBook(keyword: string, bookKind?: BookKind): Promise<MatchCandidate[]> {
    const page = await this.request<Page<RawSubject>>(
      `/v0/search/subjects?limit=${BOOK_SEARCH_LIMIT}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyword, filter: { type: [1] }, sort: 'match' }),
      },
    )

    const candidates: MatchCandidate[] = []
    for (const subject of page.data ?? []) {
      const candidateKind = parseBangumiBookKind(subject.platform)
      if (!candidateKind) continue
      if (bookKind && candidateKind !== bookKind) continue

      candidates.push({
        id: subject.id,
        titles: [subject.name, subject.name_cn].filter(
          (title): title is string => typeof title === 'string' && title.length > 0,
        ),
        year: parseYear(subject.date),
        episodes: subject.eps && subject.eps > 0 ? subject.eps : null,
        volumes: subject.volumes && subject.volumes > 0 ? subject.volumes : null,
        bookKind: candidateKind,
        series: Boolean(subject.series),
      })
    }
    return candidates
  }

  async save(input: {
    subjectId: number
    create: boolean
    mediaType?: MediaType
    status?: Status
    progress?: number
    volumeProgress?: number
    score?: number
  }): Promise<void> {
    const body: Record<string, unknown> = {}
    if (input.create || input.status) {
      body.type = toBangumiStatus(input.status ?? 'wish')
    }
    if (input.score !== undefined && input.score > 0) {
      const rate = toBangumiRate(input.score)
      if (rate > 0) body.rate = rate
    }
    if (input.mediaType === 'book') {
      if (input.progress !== undefined && input.progress > 0) {
        body.ep_status = input.progress
      }
      if (input.volumeProgress !== undefined && input.volumeProgress > 0) {
        body.vol_status = input.volumeProgress
      }
    }

    if (Object.keys(body).length > 0) {
      await this.request(`/v0/users/-/collections/${input.subjectId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    }

    if (input.mediaType !== 'book' && input.progress !== undefined && input.progress > 0) {
      await this.markWatched(input.subjectId, input.progress)
    }
  }

  /** Number of main episodes Bangumi knows for a subject, used to cap progress. */
  async mainEpisodeCount(subjectId: number): Promise<number> {
    return (await this.listEpisodes(subjectId)).length
  }

  private async markWatched(subjectId: number, progress: number): Promise<void> {
    const episodes = await this.listEpisodes(subjectId)
    const episodeIds = episodes
      .slice(0, progress)
      .filter((episode) => episode.state !== 2)
      .map((episode) => episode.id)

    if (episodeIds.length === 0) return

    for (let index = 0; index < episodeIds.length; index += EPISODE_PATCH_BATCH_SIZE) {
      const batch = episodeIds.slice(index, index + EPISODE_PATCH_BATCH_SIZE)
      await this.request(`/v0/users/-/collections/${subjectId}/episodes`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episode_id: batch, type: 2 }),
      })
    }
  }

  private async listEpisodes(
    subjectId: number,
  ): Promise<Array<{ id: number; sort: number; state: number }>> {
    const cached = this.episodeCache.get(subjectId)
    if (cached) return cached

    const episodes: Array<{ id: number; sort: number; state: number }> = []
    for (let offset = 0; ; offset += EPISODE_PAGE_SIZE) {
      const page = await this.request<Page<RawEpisodeCollection>>(
        `/v0/users/-/collections/${subjectId}/episodes?episode_type=0&limit=${EPISODE_PAGE_SIZE}&offset=${offset}`,
      )
      const rows = page.data ?? []

      for (const row of rows) {
        const episode = row.episode
        if (episode?.type !== 0) continue
        episodes.push({
          id: episode.id,
          sort: episode.sort ?? 0,
          state: row.type ?? 0,
        })
      }

      if (rows.length < EPISODE_PAGE_SIZE) break
      if (page.total !== undefined && offset + rows.length >= page.total) break
    }

    const sorted = episodes.sort((left, right) => left.sort - right.sort || left.id - right.id)
    this.episodeCache.set(subjectId, sorted)
    return sorted
  }
}
