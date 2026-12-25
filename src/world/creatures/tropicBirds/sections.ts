import type { Tier } from '../skyFauna/birds/plumage'

/** Keep both ends of the part. Only the number of sections between them changes. */
export function sections(tier: Tier, rows: number[][], middle: number[], far: number[]) {
  if (!tier) return rows
  return [rows[0], ...(tier === 1 ? middle : far).map(i => rows[i]), rows[rows.length-1]]
}
