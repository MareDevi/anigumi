import { describe, expect, it } from 'vitest'
import {
  aniListScoreRaw,
  canonicalScoreFromAniList,
  clampProgress,
  toBangumiRate,
} from '../src/domain/score'
import { fromAniListStatus, fromBangumiStatus, toBangumiStatus } from '../src/domain/status'
import type { Status } from '../src/types'

describe('status mapping', () => {
  it('round-trips every Bangumi collection type', () => {
    const statuses: Status[] = ['wish', 'doing', 'done', 'onhold', 'dropped']
    for (const status of statuses) {
      expect(fromBangumiStatus(toBangumiStatus(status))).toBe(status)
    }
    expect(fromBangumiStatus(99)).toBeUndefined()
  })

  it('collapses AniList REPEATING into doing', () => {
    expect(fromAniListStatus('REPEATING')).toBe('doing')
    expect(fromAniListStatus('COMPLETED')).toBe('done')
    expect(fromAniListStatus('UNKNOWN')).toBeUndefined()
  })
})

describe('score conversion', () => {
  it('reads AniList POINT_100 scores as a 0-10 scale', () => {
    expect(canonicalScoreFromAniList(85)).toBe(8.5)
    expect(canonicalScoreFromAniList(0)).toBe(0)
    expect(canonicalScoreFromAniList(null)).toBe(0)
  })

  it('converts canonical scores into AniList 100-point raw scores', () => {
    expect(aniListScoreRaw(8.5)).toBe(85)
    expect(aniListScoreRaw(10)).toBe(100)
    expect(aniListScoreRaw(0)).toBe(0)
    expect(aniListScoreRaw(-1)).toBe(0)
  })

  it('rounds Bangumi ratings to whole numbers', () => {
    expect(toBangumiRate(8.5)).toBe(9)
    expect(toBangumiRate(11)).toBe(10)
    expect(toBangumiRate(-1)).toBe(0)
  })

  it('clamps progress to a known episode count but accepts unknown totals', () => {
    expect(clampProgress(15, 12)).toBe(12)
    expect(clampProgress(3, 0)).toBe(3)
    expect(clampProgress(-2, 12)).toBe(0)
  })
})
