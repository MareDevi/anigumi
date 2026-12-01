import { describe, expect, it } from 'vitest'
import { buildMappingIndex } from '../src/clients/mapping'

describe('buildMappingIndex', () => {
  it('indexes both directions and keeps split Bangumi entries', () => {
    const index = buildMappingIndex([
      {
        sites: [
          { site: 'bangumi', id: '1' },
          { site: 'aniList', id: '10' },
        ],
      },
      {
        sites: [
          { site: 'bangumi', id: '2' },
          { site: 'aniList', id: '20' },
        ],
      },
      {
        sites: [
          { site: 'bangumi', id: '3' },
          { site: 'aniList', id: '20' },
        ],
      },
    ])

    expect(index.bangumiToAniList.get(1)).toBe(10)
    expect(index.bangumiToAniList.get(2)).toBe(20)
    expect(index.aniListToBangumi.get(20)).toEqual([2, 3])
  })

  it('ignores partial and malformed site ids', () => {
    const index = buildMappingIndex([
      { sites: [{ site: 'bangumi', id: '1' }] },
      { sites: [{ site: 'aniList', id: '2' }] },
      {
        sites: [
          { site: 'bangumi', id: 'not-a-number' },
          { site: 'aniList', id: '3' },
        ],
      },
      {
        sites: [
          { site: 'bangumi', id: '4' },
          { site: 'aniList', id: null },
        ],
      },
    ])

    expect(index.bangumiToAniList.size).toBe(0)
    expect(index.aniListToBangumi.size).toBe(0)
  })
})
