import type { MatchCandidate } from '../domain/match'
import {
  aniListScoreRaw,
  canonicalScoreFromAniList,
  DEFAULT_SCORE_FORMAT,
  isScoreFormat,
  type ScoreFormat,
} from '../domain/score'
import { ANILIST_STATUS_VALUE, fromAniListStatus } from '../domain/status'
import type { AniListEntry, BookKind, Status } from '../types'
import { HttpError, type JsonResult, requestJson } from './http'
import { Pacer } from './pacer'

const API_URL = 'https://graphql.anilist.co'
const PAGE_SIZE = 50
const LIST_CHUNK_SIZE = 500

const VIEWER_QUERY = `
  query {
    Viewer {
      id
      name
      mediaListOptions { scoreFormat }
    }
  }
`

const LIST_QUERY = `
  query ($userId: Int!, $chunk: Int!, $perChunk: Int!) {
    MediaListCollection(
      userId: $userId
      type: ANIME
      forceSingleCompletedList: true
      chunk: $chunk
      perChunk: $perChunk
    ) {
      hasNextChunk
      lists {
        entries {
          mediaId
          status
          progress
          score(format: POINT_100)
          updatedAt
          media {
            id
            title { romaji english native }
            episodes
            startDate { year }
          }
        }
      }
    }
  }
`

const MANGA_LIST_QUERY = `
  query ($userId: Int!, $chunk: Int!, $perChunk: Int!) {
    MediaListCollection(
      userId: $userId
      type: MANGA
      forceSingleCompletedList: true
      chunk: $chunk
      perChunk: $perChunk
    ) {
      hasNextChunk
      lists {
        entries {
          mediaId
          status
          progress
          progressVolumes
          score(format: POINT_100)
          updatedAt
          media {
            id
            format
            title { romaji english native }
            synonyms
            chapters
            volumes
            startDate { year }
          }
        }
      }
    }
  }
`

const SEARCH_QUERY = `
  query ($search: String!) {
    Page(perPage: 10) {
      media(search: $search, type: ANIME) {
        id
        title { romaji english native }
        episodes
        startDate { year }
      }
    }
  }
`

const MANGA_SEARCH_QUERY = `
  query ($search: String!, $formats: [MediaFormat!]) {
    Page(perPage: 10) {
      media(search: $search, type: MANGA, format_in: $formats) {
        id
        format
        title { romaji english native }
        synonyms
        chapters
        volumes
        startDate { year }
      }
    }
  }
`

const MEDIA_QUERY = `
  query ($ids: [Int!]) {
    Page(perPage: 50) {
      media(id_in: $ids, type: ANIME) {
        id
        episodes
      }
    }
  }
`

const MANGA_LIMITS_QUERY = `
  query ($ids: [Int!]) {
    Page(perPage: 50) {
      media(id_in: $ids, type: MANGA) {
        id
        chapters
        volumes
      }
    }
  }
`

const SAVE_MUTATION = `
  mutation ($mediaId: Int!, $status: MediaListStatus, $progress: Int, $progressVolumes: Int, $scoreRaw: Int) {
    SaveMediaListEntry(
      mediaId: $mediaId
      status: $status
      progress: $progress
      progressVolumes: $progressVolumes
      scoreRaw: $scoreRaw
    ) {
      id
    }
  }
`

interface RawTitle {
  romaji?: string | null
  english?: string | null
  native?: string | null
}

interface RawListEntry {
  mediaId: number
  status: string
  progress?: number | null
  progressVolumes?: number | null
  score?: number | null
  updatedAt?: number | null
  media?: {
    format?: string | null
    episodes?: number | null
    chapters?: number | null
    volumes?: number | null
    title?: RawTitle | null
    synonyms?: Array<string | null> | null
    startDate?: { year?: number | null } | null
  } | null
}

interface RawMediaWithTitle {
  id: number
  format?: string | null
  title?: RawTitle | null
  synonyms?: Array<string | null> | null
  episodes?: number | null
  chapters?: number | null
  volumes?: number | null
  startDate?: { year?: number | null } | null
}

interface GraphQlEnvelope<T> {
  data?: T
  errors?: Array<{ message?: string; status?: number }>
}

export interface AniListViewer {
  id: number
  name: string
  scoreFormat: ScoreFormat
}

export interface AniListCandidate {
  id: number
  titles: string[]
  year: number | null
  episodes: number | null
}

function titlesOf(title: RawTitle | null | undefined): string[] {
  if (!title) return []
  return [title.native, title.romaji, title.english].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
}

function synonymsOf(synonyms: ReadonlyArray<string | null> | null | undefined): string[] {
  if (!synonyms) return []
  return synonyms.filter((value): value is string => typeof value === 'string' && value.length > 0)
}

export function parseAniListBookKind(format: string | null | undefined): BookKind | undefined {
  if (format === 'NOVEL') return 'novel'
  if (format === 'MANGA' || format === 'ONE_SHOT') return 'manga'
  return undefined
}

function formatsForBookKind(bookKind: BookKind | undefined): string[] {
  if (bookKind === 'novel') return ['NOVEL']
  if (bookKind === 'manga') return ['MANGA', 'ONE_SHOT']
  return ['MANGA', 'NOVEL', 'ONE_SHOT']
}

export class AniListClient {
  private readonly pacer = new Pacer(2200)

  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    await this.pacer.wait()
    let result: JsonResult<GraphQlEnvelope<T>>
    try {
      result = await requestJson(
        API_URL,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ query, variables }),
        },
        this.fetchImpl,
      )
    } catch (error) {
      if (error instanceof HttpError && error.headers) {
        this.pacer.observe(error.headers)
      }
      throw error
    }
    this.pacer.observe(result.headers)

    const payload = result.data
    if (!payload) throw new Error('AniList returned an empty response')
    const errors = payload.errors ?? []
    if (errors.length > 0) {
      const message = errors.map((error) => error.message ?? 'unknown error').join('; ')
      const status = errors.find((error) => error.status)?.status
      throw new Error(`AniList GraphQL error${status ? ` (${status})` : ''}: ${message}`)
    }
    if (payload.data === undefined) throw new Error('AniList returned no data')
    return payload.data
  }

  async viewer(): Promise<AniListViewer> {
    const data = await this.query<{
      Viewer: { id: number; name: string; mediaListOptions?: { scoreFormat?: string } }
    }>(VIEWER_QUERY)

    const rawFormat = data.Viewer.mediaListOptions?.scoreFormat ?? ''
    const scoreFormat = isScoreFormat(rawFormat) ? rawFormat : DEFAULT_SCORE_FORMAT
    return { id: data.Viewer.id, name: data.Viewer.name, scoreFormat }
  }

  async listAnime(userId: number): Promise<AniListEntry[]> {
    const entries = new Map<number, AniListEntry>()
    for (let chunk = 1; ; chunk++) {
      const data = await this.query<{
        MediaListCollection: {
          hasNextChunk?: boolean | null
          lists?: Array<{ entries?: RawListEntry[] }> | null
        } | null
      }>(LIST_QUERY, { userId, chunk, perChunk: LIST_CHUNK_SIZE })

      for (const list of data.MediaListCollection?.lists ?? []) {
        for (const raw of list.entries ?? []) {
          if (entries.has(raw.mediaId)) continue
          const status = fromAniListStatus(raw.status)
          if (!status) continue
          entries.set(raw.mediaId, {
            mediaId: raw.mediaId,
            mediaType: 'anime',
            titles: titlesOf(raw.media?.title),
            year: raw.media?.startDate?.year ?? null,
            status,
            progress: Math.max(0, raw.progress ?? 0),
            score: canonicalScoreFromAniList(raw.score),
            updatedAt: Math.max(0, raw.updatedAt ?? 0) * 1000,
            totalEpisodes: Math.max(0, raw.media?.episodes ?? 0),
          })
        }
      }

      if (!data.MediaListCollection?.hasNextChunk) break
    }
    return [...entries.values()]
  }

  async listManga(userId: number): Promise<AniListEntry[]> {
    const entries = new Map<number, AniListEntry>()
    for (let chunk = 1; ; chunk++) {
      const data = await this.query<{
        MediaListCollection: {
          hasNextChunk?: boolean | null
          lists?: Array<{ entries?: RawListEntry[] }> | null
        } | null
      }>(MANGA_LIST_QUERY, { userId, chunk, perChunk: LIST_CHUNK_SIZE })

      for (const list of data.MediaListCollection?.lists ?? []) {
        for (const raw of list.entries ?? []) {
          if (entries.has(raw.mediaId)) continue
          const status = fromAniListStatus(raw.status)
          if (!status) continue
          const bookKind = parseAniListBookKind(raw.media?.format)
          if (!bookKind) continue
          entries.set(raw.mediaId, {
            mediaId: raw.mediaId,
            mediaType: 'book',
            bookKind,
            isOneShot: raw.media?.format === 'ONE_SHOT',
            titles: titlesOf(raw.media?.title),
            synonyms: synonymsOf(raw.media?.synonyms),
            year: raw.media?.startDate?.year ?? null,
            status,
            progress: Math.max(0, raw.progress ?? 0),
            volumeProgress: Math.max(0, raw.progressVolumes ?? 0),
            score: canonicalScoreFromAniList(raw.score),
            updatedAt: Math.max(0, raw.updatedAt ?? 0) * 1000,
            totalEpisodes: Math.max(0, raw.media?.chapters ?? 0),
            totalVolumes: Math.max(0, raw.media?.volumes ?? 0),
          })
        }
      }

      if (!data.MediaListCollection?.hasNextChunk) break
    }
    return [...entries.values()]
  }

  async search(search: string): Promise<AniListCandidate[]> {
    const data = await this.query<{ Page: { media?: RawMediaWithTitle[] | null } | null }>(
      SEARCH_QUERY,
      { search },
    )

    return (data.Page?.media ?? []).map((media) => ({
      id: media.id,
      titles: titlesOf(media.title),
      year: media.startDate?.year ?? null,
      episodes: media.episodes ?? null,
    }))
  }

  async searchManga(search: string, bookKind?: BookKind): Promise<MatchCandidate[]> {
    const data = await this.query<{ Page: { media?: RawMediaWithTitle[] | null } | null }>(
      MANGA_SEARCH_QUERY,
      { search, formats: formatsForBookKind(bookKind) },
    )

    const candidates: MatchCandidate[] = []
    for (const media of data.Page?.media ?? []) {
      const candidateKind = parseAniListBookKind(media.format)
      if (!candidateKind) continue
      candidates.push({
        id: media.id,
        titles: [...titlesOf(media.title), ...synonymsOf(media.synonyms)],
        year: media.startDate?.year ?? null,
        episodes: media.chapters && media.chapters > 0 ? media.chapters : null,
        volumes: media.volumes && media.volumes > 0 ? media.volumes : null,
        bookKind: candidateKind,
      })
    }
    return candidates
  }

  /** Episode totals for media that are not in the user's list yet, keyed by media id. */
  async mediaEpisodes(mediaIds: readonly number[]): Promise<Map<number, number>> {
    const uniqueIds = [...new Set(mediaIds)]
    const totals = new Map<number, number>()
    for (let index = 0; index < uniqueIds.length; index += PAGE_SIZE) {
      const chunk = uniqueIds.slice(index, index + PAGE_SIZE)
      const data = await this.query<{
        Page: { media?: Array<{ id: number; episodes?: number | null }> | null } | null
      }>(MEDIA_QUERY, { ids: chunk })
      for (const media of data.Page?.media ?? []) {
        totals.set(media.id, Math.max(0, media.episodes ?? 0))
      }
    }
    return totals
  }

  /** Chapter and volume totals for manga/novel entries not yet in the user's list. */
  async mangaLimits(
    mediaIds: readonly number[],
  ): Promise<Map<number, { chapters: number; volumes: number }>> {
    const uniqueIds = [...new Set(mediaIds)]
    const totals = new Map<number, { chapters: number; volumes: number }>()
    for (let index = 0; index < uniqueIds.length; index += PAGE_SIZE) {
      const chunk = uniqueIds.slice(index, index + PAGE_SIZE)
      const data = await this.query<{
        Page: {
          media?: Array<{
            id: number
            chapters?: number | null
            volumes?: number | null
          }> | null
        } | null
      }>(MANGA_LIMITS_QUERY, { ids: chunk })
      for (const media of data.Page?.media ?? []) {
        totals.set(media.id, {
          chapters: Math.max(0, media.chapters ?? 0),
          volumes: Math.max(0, media.volumes ?? 0),
        })
      }
    }
    return totals
  }

  async save(input: {
    mediaId: number
    status?: Status
    progress?: number
    volumeProgress?: number
    score?: number
  }): Promise<void> {
    const variables: Record<string, unknown> = { mediaId: input.mediaId }
    if (input.status) variables.status = ANILIST_STATUS_VALUE[input.status]
    if (input.progress !== undefined) variables.progress = input.progress
    if (input.volumeProgress !== undefined) variables.progressVolumes = input.volumeProgress
    if (input.score !== undefined && input.score > 0) {
      variables.scoreRaw = aniListScoreRaw(input.score)
    }
    if (Object.keys(variables).length === 1) return
    await this.query(SAVE_MUTATION, variables)
  }
}
