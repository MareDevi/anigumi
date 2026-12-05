import { type AniListCandidate, AniListClient } from './clients/anilist'
import { BangumiClient } from './clients/bangumi'
import { loadMapping, type MappingIndex } from './clients/mapping'
import type { SyncConfig } from './config'
import { type MatchCandidate, type MatchSource, pickTitleMatch } from './domain/match'
import {
  type Action,
  directionAllows,
  type EntryPair,
  type PairIds,
  type Patch,
  planPair,
} from './domain/merge'
import { clampProgress } from './domain/score'
import type { Reporter } from './logger'
import type { AniListEntry, BangumiEntry, Direction, MediaType, Service, Strategy } from './types'

const SEARCH_CONCURRENCY = 4
/** Books often differ by 1-3 years between Bangumi (first tankobon) and AniList (serialization). */
const BOOK_YEAR_TOLERANCE = 3

export interface SyncCounts {
  pairs: number
  created: number
  updated: number
  unchanged: number
  skipped: number
  errors: number
}

export interface ActionReport {
  mediaType: MediaType
  target: Service
  kind: Action['kind']
  title: string
  patch: Patch
  error?: string
}

export interface SyncReport {
  startedAt: string
  finishedAt: string
  mediaTypes: MediaType[]
  direction: Direction
  strategy: Strategy
  dryRun: boolean
  counts: SyncCounts
  actions: ActionReport[]
}

export interface SyncDeps {
  reporter: Reporter
  fetch?: typeof fetch
  /** Preloaded mapping, used by the Worker to avoid parsing the remote dataset. */
  mapping?: MappingIndex
}

export interface PairingResult {
  pairs: EntryPair[]
  unmatchedBangumi: BangumiEntry[]
  unmatchedAniList: AniListEntry[]
  skipped: number
}

function titleFor(bangumi: BangumiEntry | undefined, anilist: AniListEntry | undefined): string {
  return (
    bangumi?.title ||
    bangumi?.titleCn ||
    anilist?.titles[0] ||
    `Bangumi ${bangumi?.subjectId ?? '?'} / AniList ${anilist?.mediaId ?? '?'}`
  )
}

function idsOf(
  bangumiId: number,
  anilistId: number,
  bangumi?: BangumiEntry,
  anilist?: AniListEntry,
): PairIds {
  return { bangumiId, anilistId, title: titleFor(bangumi, anilist) }
}

function pairBoth(bangumi: BangumiEntry, anilist: AniListEntry): EntryPair {
  return { ...idsOf(bangumi.subjectId, anilist.mediaId, bangumi, anilist), bangumi, anilist }
}

function pairFromBangumi(bangumi: BangumiEntry, anilistId: number): EntryPair {
  return { ...idsOf(bangumi.subjectId, anilistId, bangumi), bangumi }
}

function pairFromAniList(anilist: AniListEntry, bangumiId: number): EntryPair {
  return { ...idsOf(bangumiId, anilist.mediaId, undefined, anilist), anilist }
}

/** Joins lists using the bangumi-data id mapping first; no titles are guessed here. */
export function pairByMapping(
  bangumiEntries: readonly BangumiEntry[],
  anilistEntries: readonly AniListEntry[],
  mapping: MappingIndex,
): PairingResult {
  const bangumiById = new Map(bangumiEntries.map((entry) => [entry.subjectId, entry]))
  const anilistById = new Map(anilistEntries.map((entry) => [entry.mediaId, entry]))
  const usedBangumi = new Set<number>()
  const usedAniList = new Set<number>()
  const pairs: EntryPair[] = []
  let skipped = 0

  for (const bangumi of bangumiEntries) {
    const aniListId = mapping.bangumiToAniList.get(bangumi.subjectId)
    if (aniListId === undefined) continue

    if (usedAniList.has(aniListId)) {
      usedBangumi.add(bangumi.subjectId)
      skipped++
      continue
    }

    const anilist = anilistById.get(aniListId)
    if (anilist) {
      pairs.push(pairBoth(bangumi, anilist))
    } else {
      pairs.push(pairFromBangumi(bangumi, aniListId))
    }
    usedBangumi.add(bangumi.subjectId)
    usedAniList.add(aniListId)
  }

  for (const anilist of anilistEntries) {
    if (usedAniList.has(anilist.mediaId)) continue

    const candidates = mapping.aniListToBangumi.get(anilist.mediaId)
    if (!candidates || candidates.length === 0) continue

    const available = candidates.filter(
      (bangumiId) => bangumiById.has(bangumiId) && !usedBangumi.has(bangumiId),
    )

    if (available.length === 1) {
      const bangumi = bangumiById.get(available[0] as number)
      if (bangumi) {
        pairs.push(pairBoth(bangumi, anilist))
        usedBangumi.add(bangumi.subjectId)
        usedAniList.add(anilist.mediaId)
      }
    } else if (available.length === 0 && candidates.length === 1) {
      const bangumiId = candidates[0] as number
      if (bangumiById.has(bangumiId)) {
        usedAniList.add(anilist.mediaId)
        skipped++
      } else {
        pairs.push(pairFromAniList(anilist, bangumiId))
        usedAniList.add(anilist.mediaId)
      }
    } else {
      usedAniList.add(anilist.mediaId)
      skipped++
    }
  }

  return {
    pairs,
    unmatchedBangumi: bangumiEntries.filter((entry) => !usedBangumi.has(entry.subjectId)),
    unmatchedAniList: anilistEntries.filter((entry) => !usedAniList.has(entry.mediaId)),
    skipped,
  }
}

async function forEachConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++]
      if (item === undefined) return
      await work(item)
    }
  })
  await Promise.all(workers)
}

function yearOf(date: string): number | null {
  if (date.length < 4) return null
  const year = Number.parseInt(date.slice(0, 4), 10)
  return Number.isFinite(year) ? year : null
}

function uniqueTitles(titles: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const raw of titles) {
    const title = raw.trim()
    if (title.length === 0 || seen.has(title)) continue
    seen.add(title)
    unique.push(title)
  }
  return unique
}

async function findAniListMatch(
  client: AniListClient,
  bangumi: BangumiEntry,
): Promise<MatchCandidate | null> {
  const source = matchSourceForBangumi(bangumi)
  for (const title of uniqueTitles([bangumi.title, bangumi.titleCn])) {
    const candidates: AniListCandidate[] = await client.search(title)
    if (candidates.length === 0) continue
    const match = pickTitleMatch(source, candidates)
    if (match) return match
  }
  return null
}

async function findBangumiMatch(
  client: BangumiClient,
  anilist: AniListEntry,
): Promise<MatchCandidate | null> {
  const source = matchSourceForAniList(anilist)
  for (const title of uniqueTitles(anilist.titles)) {
    const candidates = await client.search(title)
    if (candidates.length === 0) continue
    const match = pickTitleMatch(source, candidates)
    if (match) return match
  }
  return null
}

function matchSourceForBangumi(bangumi: BangumiEntry): MatchSource {
  return {
    titles: [bangumi.title, bangumi.titleCn],
    year: yearOf(bangumi.date),
    episodes: bangumi.totalEpisodes > 0 ? bangumi.totalEpisodes : null,
  }
}

function matchSourceForAniList(anilist: AniListEntry): MatchSource {
  return {
    titles: anilist.titles,
    year: anilist.year,
    episodes: anilist.totalEpisodes > 0 ? anilist.totalEpisodes : null,
  }
}

function matchSourceForBangumiBook(bangumi: BangumiEntry): MatchSource {
  return {
    titles: [bangumi.title, bangumi.titleCn],
    year: yearOf(bangumi.date),
    episodes: bangumi.totalEpisodes > 0 ? bangumi.totalEpisodes : null,
    volumes: (bangumi.totalVolumes ?? 0) > 0 ? bangumi.totalVolumes : null,
    bookKind: bangumi.bookKind ?? null,
    series: bangumi.series ?? null,
  }
}

function matchSourceForAniListBook(anilist: AniListEntry): MatchSource {
  return {
    titles: [...anilist.titles, ...(anilist.synonyms ?? [])],
    year: anilist.year,
    episodes: anilist.totalEpisodes > 0 ? anilist.totalEpisodes : null,
    volumes: (anilist.totalVolumes ?? 0) > 0 ? anilist.totalVolumes : null,
    bookKind: anilist.bookKind ?? null,
  }
}

/**
 * Pairs book entries already present on both sides by title and book kind before making any
 * search API calls.
 */
export function pairBooksLocally(
  bangumiEntries: readonly BangumiEntry[],
  anilistEntries: readonly AniListEntry[],
): PairingResult {
  const anilistById = new Map(anilistEntries.map((entry) => [entry.mediaId, entry]))
  const anilistCandidates: MatchCandidate[] = anilistEntries.map((entry) => ({
    id: entry.mediaId,
    ...matchSourceForAniListBook(entry),
  }))

  const usedBangumi = new Set<number>()
  const usedAniList = new Set<number>()
  const pairs: EntryPair[] = []

  for (const bangumi of bangumiEntries) {
    const available = anilistCandidates.filter((candidate) => !usedAniList.has(candidate.id))
    const match = pickTitleMatch(matchSourceForBangumiBook(bangumi), available, {
      yearTolerance: BOOK_YEAR_TOLERANCE,
    })
    if (!match) continue

    const anilist = anilistById.get(match.id)
    if (!anilist) continue

    pairs.push(pairBoth(bangumi, anilist))
    usedBangumi.add(bangumi.subjectId)
    usedAniList.add(anilist.mediaId)
  }

  return {
    pairs,
    unmatchedBangumi: bangumiEntries.filter((entry) => !usedBangumi.has(entry.subjectId)),
    unmatchedAniList: anilistEntries.filter((entry) => !usedAniList.has(entry.mediaId)),
    skipped: 0,
  }
}

export interface BookLimits {
  chapters: number
  volumes: number
}

export interface BookSearchResolution extends SearchResolution {
  bangumiLimits: Map<number, BookLimits>
  anilistLimits: Map<number, BookLimits>
}

async function findAniListBookMatch(
  client: AniListClient,
  bangumi: BangumiEntry,
): Promise<MatchCandidate | null> {
  const source = matchSourceForBangumiBook(bangumi)
  for (const title of uniqueTitles([bangumi.title, bangumi.titleCn])) {
    const candidates = await client.searchManga(title, bangumi.bookKind)
    if (candidates.length === 0) continue
    const match = pickTitleMatch(source, candidates, { yearTolerance: BOOK_YEAR_TOLERANCE })
    if (match) return match
  }
  return null
}

async function findBangumiBookMatch(
  client: BangumiClient,
  anilist: AniListEntry,
): Promise<MatchCandidate | null> {
  const source = matchSourceForAniListBook(anilist)
  for (const title of uniqueTitles(anilist.titles)) {
    const candidates = await client.searchBook(title, anilist.bookKind)
    if (candidates.length === 0) continue
    const match = pickTitleMatch(source, candidates, {
      yearTolerance: BOOK_YEAR_TOLERANCE,
      preferSeries: !anilist.isOneShot,
    })
    if (match) return match
  }
  return null
}

/** Resolves unmatched manga/novel entries via remote search, enforcing manga vs novel separation. */
export async function resolveBooksBySearch(
  pairing: PairingResult,
  config: SyncConfig,
  bangumiClient: BangumiClient,
  anilistClient: AniListClient,
  reporter: Reporter,
): Promise<BookSearchResolution> {
  const pairs: EntryPair[] = []
  const usedBangumi = new Set<number>()
  const usedAniList = new Set<number>()
  const bangumiLimits = new Map<number, BookLimits>()
  const anilistLimits = new Map<number, BookLimits>()
  let skipped = 0
  let errors = 0

  const bangumiById = new Map<number, BangumiEntry>()
  const anilistById = new Map<number, AniListEntry>()
  for (const pair of pairing.pairs) {
    usedBangumi.add(pair.bangumiId)
    usedAniList.add(pair.anilistId)
    if (pair.bangumi) bangumiById.set(pair.bangumi.subjectId, pair.bangumi)
    if (pair.anilist) anilistById.set(pair.anilist.mediaId, pair.anilist)
  }
  for (const entry of pairing.unmatchedBangumi) bangumiById.set(entry.subjectId, entry)
  for (const entry of pairing.unmatchedAniList) anilistById.set(entry.mediaId, entry)

  const canCreateOnAniList = directionAllows(config.direction, 'anilist')
  const canMatchAniList =
    canCreateOnAniList || pairing.unmatchedAniList.some((entry) => !usedAniList.has(entry.mediaId))

  if (canMatchAniList) {
    await forEachConcurrent(pairing.unmatchedBangumi, SEARCH_CONCURRENCY, async (bangumi) => {
      if (usedBangumi.has(bangumi.subjectId)) return
      try {
        const match = await findAniListBookMatch(anilistClient, bangumi)
        if (!match || usedBangumi.has(bangumi.subjectId)) {
          skipped++
          return
        }
        if (usedAniList.has(match.id)) {
          skipped++
          return
        }

        anilistLimits.set(match.id, {
          chapters: Math.max(0, match.episodes ?? 0),
          volumes: Math.max(0, match.volumes ?? 0),
        })

        const existing = anilistById.get(match.id)
        if (existing) {
          pairs.push(pairBoth(bangumi, existing))
        } else if (canCreateOnAniList) {
          pairs.push(pairFromBangumi(bangumi, match.id))
        } else {
          skipped++
          return
        }
        usedBangumi.add(bangumi.subjectId)
        usedAniList.add(match.id)
      } catch (error) {
        errors++
        reporter.error(
          `AniList book search failed for "${titleFor(bangumi, undefined)}": ${errorMessage(error)}`,
        )
      }
    })
  } else {
    for (const bangumi of pairing.unmatchedBangumi) {
      if (!usedBangumi.has(bangumi.subjectId)) skipped++
    }
  }

  const canCreateOnBangumi = directionAllows(config.direction, 'bangumi')
  const canMatchBangumi =
    canCreateOnBangumi ||
    pairing.unmatchedBangumi.some((entry) => !usedBangumi.has(entry.subjectId))

  if (canMatchBangumi) {
    await forEachConcurrent(pairing.unmatchedAniList, SEARCH_CONCURRENCY, async (anilist) => {
      if (usedAniList.has(anilist.mediaId)) return
      try {
        const match = await findBangumiBookMatch(bangumiClient, anilist)
        if (!match || usedAniList.has(anilist.mediaId)) {
          skipped++
          return
        }
        if (usedBangumi.has(match.id)) {
          skipped++
          return
        }

        bangumiLimits.set(match.id, {
          chapters: Math.max(0, match.episodes ?? 0),
          volumes: Math.max(0, match.volumes ?? 0),
        })

        const existing = bangumiById.get(match.id)
        if (existing) {
          pairs.push(pairBoth(existing, anilist))
        } else if (canCreateOnBangumi) {
          pairs.push(pairFromAniList(anilist, match.id))
        } else {
          skipped++
          return
        }
        usedAniList.add(anilist.mediaId)
        usedBangumi.add(match.id)
      } catch (error) {
        errors++
        reporter.error(
          `Bangumi book search failed for "${titleFor(undefined, anilist)}": ${errorMessage(error)}`,
        )
      }
    })
  } else {
    for (const anilist of pairing.unmatchedAniList) {
      if (!usedAniList.has(anilist.mediaId)) skipped++
    }
  }

  return { pairs, skipped, errors, bangumiLimits, anilistLimits }
}

export interface SearchResolution {
  pairs: EntryPair[]
  skipped: number
  errors: number
}

/**
 * Resolves unmatched entries by title. A match is only used when it is unique and
 * passes year/episode validation; low-confidence matches are skipped instead of guessed.
 */
export async function resolveBySearch(
  pairing: PairingResult,
  config: SyncConfig,
  bangumiClient: BangumiClient,
  anilistClient: AniListClient,
  reporter: Reporter,
): Promise<SearchResolution> {
  const pairs: EntryPair[] = []
  const usedBangumi = new Set<number>()
  const usedAniList = new Set<number>()
  let skipped = 0
  let errors = 0

  const bangumiById = new Map<number, BangumiEntry>()
  const anilistById = new Map<number, AniListEntry>()
  for (const pair of pairing.pairs) {
    usedBangumi.add(pair.bangumiId)
    usedAniList.add(pair.anilistId)
    if (pair.bangumi) bangumiById.set(pair.bangumi.subjectId, pair.bangumi)
    if (pair.anilist) anilistById.set(pair.anilist.mediaId, pair.anilist)
  }
  for (const entry of pairing.unmatchedBangumi) bangumiById.set(entry.subjectId, entry)
  for (const entry of pairing.unmatchedAniList) anilistById.set(entry.mediaId, entry)

  const canCreateOnAniList = directionAllows(config.direction, 'anilist')
  const canMatchAniList =
    canCreateOnAniList || pairing.unmatchedAniList.some((entry) => !usedAniList.has(entry.mediaId))

  if (canMatchAniList) {
    await forEachConcurrent(pairing.unmatchedBangumi, SEARCH_CONCURRENCY, async (bangumi) => {
      if (usedBangumi.has(bangumi.subjectId)) return
      try {
        const match = await findAniListMatch(anilistClient, bangumi)
        if (!match || usedBangumi.has(bangumi.subjectId)) {
          skipped++
          return
        }
        if (usedAniList.has(match.id)) {
          skipped++
          return
        }

        const existing = anilistById.get(match.id)
        if (existing) {
          pairs.push(pairBoth(bangumi, existing))
        } else if (canCreateOnAniList) {
          pairs.push(pairFromBangumi(bangumi, match.id))
        } else {
          skipped++
          return
        }
        usedBangumi.add(bangumi.subjectId)
        usedAniList.add(match.id)
      } catch (error) {
        errors++
        reporter.error(
          `AniList search failed for "${titleFor(bangumi, undefined)}": ${errorMessage(error)}`,
        )
      }
    })
  } else {
    for (const bangumi of pairing.unmatchedBangumi) {
      if (!usedBangumi.has(bangumi.subjectId)) skipped++
    }
  }

  const canCreateOnBangumi = directionAllows(config.direction, 'bangumi')
  const canMatchBangumi =
    canCreateOnBangumi ||
    pairing.unmatchedBangumi.some((entry) => !usedBangumi.has(entry.subjectId))

  if (canMatchBangumi) {
    await forEachConcurrent(pairing.unmatchedAniList, SEARCH_CONCURRENCY, async (anilist) => {
      if (usedAniList.has(anilist.mediaId)) return
      try {
        const match = await findBangumiMatch(bangumiClient, anilist)
        if (!match || usedAniList.has(anilist.mediaId)) {
          skipped++
          return
        }
        if (usedBangumi.has(match.id)) {
          skipped++
          return
        }

        const existing = bangumiById.get(match.id)
        if (existing) {
          pairs.push(pairBoth(existing, anilist))
        } else if (canCreateOnBangumi) {
          pairs.push(pairFromAniList(anilist, match.id))
        } else {
          skipped++
          return
        }
        usedAniList.add(anilist.mediaId)
        usedBangumi.add(match.id)
      } catch (error) {
        errors++
        reporter.error(
          `Bangumi search failed for "${titleFor(undefined, anilist)}": ${errorMessage(error)}`,
        )
      }
    })
  } else {
    for (const anilist of pairing.unmatchedAniList) {
      if (!usedAniList.has(anilist.mediaId)) skipped++
    }
  }

  return { pairs, skipped, errors }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function applyAction(
  action: Action,
  mediaType: MediaType,
  bangumi: BangumiClient,
  anilist: AniListClient,
): Promise<void> {
  if (action.target === 'anilist') {
    await anilist.save({
      mediaId: action.ids.anilistId,
      status: action.patch.status,
      progress: action.patch.progress,
      volumeProgress: action.patch.volumeProgress,
      score: action.patch.score,
    })
    return
  }

  await bangumi.save({
    subjectId: action.ids.bangumiId,
    create: action.kind === 'create',
    mediaType,
    status: action.patch.status,
    progress: action.patch.progress,
    volumeProgress: action.patch.volumeProgress,
    score: action.patch.score,
  })
}

interface MediaSyncOutcome {
  counts: SyncCounts
  actions: ActionReport[]
}

async function executeActions(
  mediaType: MediaType,
  pairs: readonly EntryPair[],
  actions: readonly Action[],
  skipped: number,
  initialErrors: number,
  config: SyncConfig,
  bangumi: BangumiClient,
  anilist: AniListClient,
  reporter: Reporter,
): Promise<MediaSyncOutcome> {
  const activePairs = new Set(
    actions.map((action) => `${action.ids.bangumiId}:${action.ids.anilistId}`),
  )
  const counts: SyncCounts = {
    pairs: pairs.length,
    created: 0,
    updated: 0,
    unchanged: pairs.length - activePairs.size,
    skipped,
    errors: initialErrors,
  }
  const actionReports: ActionReport[] = []
  const tag = mediaType === 'book' ? ' [book]' : ''

  for (const action of actions) {
    const report: ActionReport = {
      mediaType,
      target: action.target,
      kind: action.kind,
      title: action.ids.title,
      patch: { ...action.patch },
    }

    if (config.dryRun) {
      reporter.info(
        `Would ${action.kind} ${action.target}${tag} "${action.ids.title}" ${JSON.stringify(action.patch)}`,
      )
    } else {
      try {
        await applyAction(action, mediaType, bangumi, anilist)
        reporter.info(
          `${action.kind === 'create' ? 'Created' : 'Updated'} ${action.target}${tag} entry "${action.ids.title}"`,
        )
      } catch (error) {
        counts.errors++
        report.error = errorMessage(error)
        reporter.error(`${action.target}${tag} "${action.ids.title}": ${report.error}`)
      }
    }

    if (report.error === undefined) {
      if (action.kind === 'create') counts.created++
      else counts.updated++
    }
    actionReports.push(report)
  }

  return { counts, actions: actionReports }
}

function clampBookCreations(
  actions: readonly Action[],
  bangumiLimits: ReadonlyMap<number, BookLimits>,
  anilistLimits: ReadonlyMap<number, BookLimits>,
): void {
  for (const action of actions) {
    if (action.kind !== 'create') continue
    const limits =
      action.target === 'bangumi'
        ? bangumiLimits.get(action.ids.bangumiId)
        : anilistLimits.get(action.ids.anilistId)
    if (!limits) continue

    if (action.patch.progress !== undefined) {
      action.patch.progress = clampProgress(action.patch.progress, limits.chapters)
      if (action.patch.progress <= 0) delete action.patch.progress
    }
    if (action.patch.volumeProgress !== undefined) {
      action.patch.volumeProgress = clampProgress(action.patch.volumeProgress, limits.volumes)
      if (action.patch.volumeProgress <= 0) delete action.patch.volumeProgress
    }
  }
}

export async function runSync(config: SyncConfig, deps: SyncDeps): Promise<SyncReport> {
  const startedAt = new Date().toISOString()
  const reporter = deps.reporter
  const fetchImpl = deps.fetch ?? fetch

  const bangumi = new BangumiClient(config.bangumiToken, config.userAgent, fetchImpl)
  const anilist = new AniListClient(config.anilistToken, fetchImpl)
  const includeAnime = config.mediaTypes.includes('anime')
  const includeBook = config.mediaTypes.includes('book')

  const mappingPromise = includeAnime
    ? deps.mapping
      ? Promise.resolve(deps.mapping)
      : loadMapping(config.mappingUrl, fetchImpl)
    : Promise.resolve(undefined)

  const [mapping, user, viewer] = await Promise.all([
    mappingPromise,
    bangumi.me(),
    anilist.viewer(),
  ])

  reporter.info(
    `Bangumi user ${user.username}; AniList user ${viewer.name} (score format ${viewer.scoreFormat})`,
  )

  const options = {
    direction: config.direction,
    strategy: config.strategy,
    syncScore: config.syncScore,
    anilistScoreFormat: viewer.scoreFormat,
  }

  const counts: SyncCounts = {
    pairs: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    errors: 0,
  }
  const actionReports: ActionReport[] = []

  const mergeOutcome = (outcome: MediaSyncOutcome): void => {
    counts.pairs += outcome.counts.pairs
    counts.created += outcome.counts.created
    counts.updated += outcome.counts.updated
    counts.unchanged += outcome.counts.unchanged
    counts.skipped += outcome.counts.skipped
    counts.errors += outcome.counts.errors
    actionReports.push(...outcome.actions)
  }

  if (includeAnime && mapping) {
    const [bangumiEntries, anilistEntries] = await Promise.all([
      bangumi.listAnime(user.username),
      anilist.listAnime(viewer.id),
    ])
    reporter.info(
      `Loaded ${bangumiEntries.length} Bangumi and ${anilistEntries.length} AniList anime entries`,
    )

    const mappingResult = pairByMapping(bangumiEntries, anilistEntries, mapping)
    const searchResult = await resolveBySearch(mappingResult, config, bangumi, anilist, reporter)
    const pairs = [...mappingResult.pairs, ...searchResult.pairs]

    const actions: Action[] = []
    for (const pair of pairs) {
      actions.push(...planPair(pair, options))
    }

    await clampAniListCreations(actions, anilist, reporter)
    await capBangumiProgress(actions, pairs, bangumi, reporter)

    mergeOutcome(
      await executeActions(
        'anime',
        pairs,
        actions,
        mappingResult.skipped + searchResult.skipped,
        searchResult.errors,
        config,
        bangumi,
        anilist,
        reporter,
      ),
    )
  }

  if (includeBook) {
    const [bangumiBooks, anilistBooks] = await Promise.all([
      bangumi.listBooks(user.username),
      anilist.listManga(viewer.id),
    ])
    reporter.info(
      `Loaded ${bangumiBooks.length} Bangumi and ${anilistBooks.length} AniList book entries`,
    )

    const localResult = pairBooksLocally(bangumiBooks, anilistBooks)
    const searchResult = await resolveBooksBySearch(localResult, config, bangumi, anilist, reporter)
    const pairs = [...localResult.pairs, ...searchResult.pairs]

    const actions: Action[] = []
    for (const pair of pairs) {
      actions.push(...planPair(pair, options))
    }

    clampBookCreations(actions, searchResult.bangumiLimits, searchResult.anilistLimits)

    mergeOutcome(
      await executeActions(
        'book',
        pairs,
        actions,
        localResult.skipped + searchResult.skipped,
        searchResult.errors,
        config,
        bangumi,
        anilist,
        reporter,
      ),
    )
  }

  const report: SyncReport = {
    startedAt,
    finishedAt: new Date().toISOString(),
    mediaTypes: config.mediaTypes,
    direction: config.direction,
    strategy: config.strategy,
    dryRun: config.dryRun,
    counts,
    actions: actionReports,
  }

  reporter.info(
    `${config.dryRun ? 'Dry run finished' : 'Sync finished'}: ` +
      `${counts.created} created, ${counts.updated} updated, ` +
      `${counts.unchanged} unchanged, ${counts.skipped} skipped, ${counts.errors} errors`,
  )

  return report
}

/**
 * AniList can count episodes Bangumi lists as specials, so source progress may exceed the
 * number of main episodes Bangumi knows. Capping to the actual count prevents an endless
 * sequence of no-op writes for completed entries.
 */
async function capBangumiProgress(
  actions: Action[],
  pairs: readonly EntryPair[],
  bangumi: BangumiClient,
  reporter: Reporter,
): Promise<void> {
  const current = new Map<number, number>()
  for (const pair of pairs) {
    if (pair.bangumi) current.set(pair.bangumi.subjectId, pair.bangumi.progress)
  }

  for (const action of actions) {
    if (
      action.target !== 'bangumi' ||
      action.kind !== 'update' ||
      action.patch.progress === undefined
    ) {
      continue
    }

    try {
      const count = await bangumi.mainEpisodeCount(action.ids.bangumiId)
      action.patch.progress = Math.min(action.patch.progress, count)
    } catch (error) {
      reporter.warn(
        `Could not read Bangumi episodes for "${action.ids.title}": ${errorMessage(error)}`,
      )
      continue
    }

    if (action.patch.progress <= (current.get(action.ids.bangumiId) ?? 0)) {
      delete action.patch.progress
    }
  }

  for (let index = actions.length - 1; index >= 0; index--) {
    const action = actions[index]
    if (action && Object.keys(action.patch).length === 0) actions.splice(index, 1)
  }
}

/**
 * New AniList entries have unknown episode totals until fetched. One batched query per
 * 50 creations keeps progress from exceeding the media's episode count.
 */
async function clampAniListCreations(
  actions: readonly Action[],
  anilist: AniListClient,
  reporter: Reporter,
): Promise<void> {
  const creations = actions.filter(
    (action) =>
      action.kind === 'create' &&
      action.target === 'anilist' &&
      action.patch.progress !== undefined,
  )
  if (creations.length === 0) return

  try {
    const totals = await anilist.mediaEpisodes(creations.map((action) => action.ids.anilistId))
    for (const action of creations) {
      if (action.patch.progress === undefined) continue
      const total = totals.get(action.ids.anilistId) ?? 0
      action.patch.progress = clampProgress(action.patch.progress, total)
    }
  } catch (error) {
    reporter.warn(`Could not fetch AniList episode totals: ${errorMessage(error)}`)
  }
}
