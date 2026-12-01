import { requestJson } from './http'

export const DEFAULT_MAPPING_URL = 'https://cdn.jsdelivr.net/npm/bangumi-data@0.3/dist/data.json'

export interface MappingIndex {
  /** Bangumi subject id -> AniList media id. Unique in the dataset. */
  bangumiToAniList: Map<number, number>
  /** AniList media id -> Bangumi subject ids. Bangumi sometimes splits one AniList entry. */
  aniListToBangumi: Map<number, number[]>
}

interface RawSite {
  site?: unknown
  id?: unknown
}

interface RawItem {
  sites?: RawSite[] | null
}

function parseId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value !== 'string' || value.length === 0) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

/** Builds an index from already-validated [Bangumi id, AniList id] pairs. */
export function buildMappingIndexFromPairs(
  pairs: ReadonlyArray<readonly [number, number]>,
): MappingIndex {
  const bangumiToAniList = new Map<number, number>()
  const aniListToBangumi = new Map<number, number[]>()

  for (const [bangumiId, aniListId] of pairs) {
    if (bangumiToAniList.has(bangumiId)) continue
    bangumiToAniList.set(bangumiId, aniListId)

    const reverse = aniListToBangumi.get(aniListId)
    if (reverse === undefined) aniListToBangumi.set(aniListId, [bangumiId])
    else if (!reverse.includes(bangumiId)) reverse.push(bangumiId)
  }

  return { bangumiToAniList, aniListToBangumi }
}

/**
 * Indexes the bangumi-data dataset (https://github.com/bangumi-data/bangumi-data).
 * Items without both site ids, or with malformed ids, are ignored.
 */
export function buildMappingIndex(items: readonly RawItem[]): MappingIndex {
  const pairs: Array<readonly [number, number]> = []

  for (const item of items) {
    let bangumiId: number | undefined
    let aniListId: number | undefined
    for (const site of item.sites ?? []) {
      if (site.site === 'bangumi') bangumiId = parseId(site.id)
      else if (site.site === 'aniList') aniListId = parseId(site.id)
    }
    if (bangumiId !== undefined && aniListId !== undefined) {
      pairs.push([bangumiId, aniListId])
    }
  }

  return buildMappingIndexFromPairs(pairs)
}

/** Compact form embedded in the Worker so cold starts do not parse the 8 MB dataset. */
export function compactMappingFromIndex(index: MappingIndex): Array<[number, number]> {
  return [...index.bangumiToAniList.entries()].sort((left, right) => left[0] - right[0])
}

export async function loadMapping(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MappingIndex> {
  const { data } = await requestJson<{ items?: RawItem[] }>(
    url,
    { headers: { Accept: 'application/json' } },
    fetchImpl,
  )
  return buildMappingIndex(data?.items ?? [])
}
