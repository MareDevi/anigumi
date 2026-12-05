export const STATUSES = ['wish', 'doing', 'done', 'onhold', 'dropped'] as const

/** Service-neutral watch status. AniList's REPEATING collapses into `doing`. */
export type Status = (typeof STATUSES)[number]

export type Direction = 'both' | 'bangumi-to-anilist' | 'anilist-to-bangumi'
export type Strategy = 'newest' | 'bangumi' | 'anilist'
export type Service = 'bangumi' | 'anilist'

export const MEDIA_TYPES = ['anime', 'book'] as const
export type MediaType = (typeof MEDIA_TYPES)[number]

/** Separates manga/one-shots from light/web novels so same-title adaptations never cross-match. */
export type BookKind = 'manga' | 'novel'

export interface WatchEntry {
  status: Status
  /** Watched episodes (anime) or read chapters (book). */
  progress: number
  /** Read volumes (book only). */
  volumeProgress?: number
  /** Rating on a 0-10 scale, 0 meaning unrated. */
  score: number
  /** Epoch milliseconds, 0 when the service does not provide one. */
  updatedAt: number
  /** Known total episode (anime) or chapter (book) count, 0 when unknown. */
  totalEpisodes: number
  /** Known total volume count (book only), 0 when unknown. */
  totalVolumes?: number
}

export interface BangumiEntry extends WatchEntry {
  subjectId: number
  mediaType?: MediaType
  bookKind?: BookKind
  /** True when the Bangumi book entry is a series container rather than a single tankobon. */
  series?: boolean
  title: string
  titleCn: string
  /** Air or release date in YYYY-MM-DD form, empty when unknown. */
  date: string
}

export interface AniListEntry extends WatchEntry {
  mediaId: number
  mediaType?: MediaType
  bookKind?: BookKind
  /** True for AniList ONE_SHOT entries, which map to non-series Bangumi entries. */
  isOneShot?: boolean
  titles: string[]
  /** Alternate titles used for local matching without fanning out search queries. */
  synonyms?: string[]
  year: number | null
}
