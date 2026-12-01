import type { Status } from '../types'

const BANGUMI_STATUS: Record<number, Status> = {
  1: 'wish',
  2: 'done',
  3: 'doing',
  4: 'onhold',
  5: 'dropped',
}

const BANGUMI_TYPE: Record<Status, number> = {
  wish: 1,
  done: 2,
  doing: 3,
  onhold: 4,
  dropped: 5,
}

const ANILIST_STATUS: Record<string, Status> = {
  PLANNING: 'wish',
  CURRENT: 'doing',
  REPEATING: 'doing',
  COMPLETED: 'done',
  PAUSED: 'onhold',
  DROPPED: 'dropped',
}

export const ANILIST_STATUS_VALUE: Record<Status, string> = {
  wish: 'PLANNING',
  doing: 'CURRENT',
  done: 'COMPLETED',
  onhold: 'PAUSED',
  dropped: 'DROPPED',
}

export function fromBangumiStatus(type: number): Status | undefined {
  return BANGUMI_STATUS[type]
}

export function toBangumiStatus(status: Status): number {
  return BANGUMI_TYPE[status]
}

export function fromAniListStatus(status: string): Status | undefined {
  return ANILIST_STATUS[status]
}
