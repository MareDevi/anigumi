import { describe, expect, it } from 'vitest'
import { type MatchCandidate, normalizeTitle, pickTitleMatch } from '../src/domain/match'

function candidate(overrides: Partial<MatchCandidate> = {}): MatchCandidate {
  return {
    id: 1,
    titles: ['Test Anime'],
    year: 2020,
    episodes: 12,
    ...overrides,
  }
}

describe('title normalization', () => {
  it('ignores width, case, punctuation and spacing', () => {
    expect(normalizeTitle('ＢＯＣＣＨＩ　ＴＨＥ ＲＯＣＫ！')).toBe('bocchitherock')
    expect(normalizeTitle('Re:Zero  kara Hajimeru')).toBe('rezerokarahajimeru')
  })
})

describe('pickTitleMatch', () => {
  it('accepts an exact normalized title with a matching year', () => {
    const match = pickTitleMatch({ titles: ['Bocchi the Rock!'], year: 2022, episodes: 12 }, [
      candidate({ id: 7, titles: ['BOCCHI THE ROCK'], year: 2022, episodes: 12 }),
    ])
    expect(match?.id).toBe(7)
  })

  it('requires matching episodes when an exact title has no year', () => {
    expect(
      pickTitleMatch({ titles: ['Test Anime'], year: null, episodes: 12 }, [
        candidate({ titles: ['Test Anime'], year: 2020, episodes: 24 }),
      ]),
    ).toBeNull()
  })

  it('rejects an exact title from a different year', () => {
    const match = pickTitleMatch({ titles: ['Bleach'], year: 2004, episodes: 366 }, [
      candidate({ titles: ['Bleach'], year: 2022, episodes: 12 }),
    ])
    expect(match).toBeNull()
  })

  it('accepts a fuzzy title only when year and episode count both agree', () => {
    const source = { titles: ['Kimetsu no Yaiba'], year: 2019, episodes: 26 }
    expect(
      pickTitleMatch(source, [
        candidate({ titles: ['Kimetsu no Yaiba 2'], year: 2019, episodes: 26 }),
      ])?.id,
    ).toBe(1)
    expect(
      pickTitleMatch(source, [
        candidate({ titles: ['Kimetsu no Yaiba 2'], year: 2019, episodes: 11 }),
      ]),
    ).toBeNull()
  })

  it('rejects fuzzy matches when the year is unknown', () => {
    expect(
      pickTitleMatch({ titles: ['Kimetsu no Yaiba'], year: null, episodes: 26 }, [
        candidate({ titles: ['Kimetsu no Yaib'], year: 2019, episodes: 26 }),
      ]),
    ).toBeNull()
  })

  it('rejects ambiguous candidates', () => {
    expect(
      pickTitleMatch({ titles: ['Test Anime'] }, [candidate({ id: 1 }), candidate({ id: 2 })]),
    ).toBeNull()
  })

  it('does not match unrelated titles', () => {
    expect(
      pickTitleMatch({ titles: ['One Piece'], year: 1999, episodes: 1000 }, [
        candidate({ titles: ['Naruto'], year: 2002, episodes: 220 }),
      ]),
    ).toBeNull()
  })
})
