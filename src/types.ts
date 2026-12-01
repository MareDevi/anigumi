export const STATUSES = ['wish', 'doing', 'done', 'onhold', 'dropped'] as const

/** Service-neutral watch status. AniList's REPEATING collapses into `doing`. */
export type Status = (typeof STATUSES)[number]

export type Direction = 'both' | 'bangumi-to-anilist' | 'anilist-to-bangumi'
export type Strategy = 'newest' | 'bangumi' | 'anilist'
export type Service = 'bangumi' | 'anilist'

export interface WatchEntry {
  status: Status
  /** Watched episodes. Always a plain count; neither service exposes per-episode timestamps here. */
  progress: number
  /** Rating on a 0-10 scale, 0 meaning unrated. */
  score: number
  /** Epoch milliseconds, 0 when the service does not provide one. */
  updatedAt: number
  /** Known total episode count, 0 when unknown. */
  totalEpisodes: number
}

export interface BangumiEntry extends WatchEntry {
  subjectId: number
  title: string
  titleCn: string
  /** Air date in YYYY-MM-DD form, empty when unknown. */
  date: string
}

export interface AniListEntry extends WatchEntry {
  mediaId: number
  titles: string[]
  year: number | null
}
