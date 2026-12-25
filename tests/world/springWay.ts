import type { TerrainData } from '../../src/world/terrain/generate'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { type SolvedCave, solvedRockAt } from '../../src/world/terrain/caves/springSolve'

export type SpringCave = CavernPlacement & { solved: SolvedCave }
export const isSpringCave = (c: CavernPlacement): c is SpringCave => c.solved !== undefined

/** Half metre cells across, and the metres out from the door that count as open ground. */
const G = 260, OUT = 16

/**
 * The way a driver takes between a spring cave's pool and the ground 16 m in front of its door
 * (#819), pool first, keeping to the middle: [x, floor, z] every half metre or so. These caves have
 * no centre line to follow, so it is found in the rock itself. Undefined where no vehicle can reach
 * the door: a spring that falls from a cliff. The world's holes must have been opened.
 */
export function springWay(data: TerrainData, c: SpringCave, heightAt: (x: number, z: number) => number): [number, number, number][] | undefined {
  const S = c.solved, floors = new Float32Array(G * G).fill(NaN)
  const at = (k: number): [number, number] => [S.pool.x + (k % G - G / 2) * 0.5, S.pool.z + (Math.floor(k / G) - G / 2) * 0.5]
  for (let k = 0; k < G * G; k++) {
    const [x, z] = at(k), hill = heightAt(x, z), rock = (y: number) => y >= hill ? -1 : solvedRockAt(S, x, y, z)
    let y = S.water + 1.6
    if (hill < y) { floors[k] = supportBelowAt(data, x, hill + 0.3, z, hill).y; continue }
    if (rock(y) >= 0) continue
    while (y > S.water - 6 && rock(y) < 0) y -= 0.2
    let up = S.water + 1.6
    while (up < y + 2.6 && rock(up) < 0) up += 0.2
    if (up >= y + 2.6) floors[k] = y
  }
  // Clear half metres round each cell: floor to stand on all round, with no step a wheel cannot take.
  const clear = new Uint8Array(G * G)
  for (let b = 12; b < G - 12; b++) for (let a = 12; a < G - 12; a++) {
    const k = b * G + a
    if (Number.isNaN(floors[k])) continue
    let r = 1
    ring: for (; r <= 10; r++) for (let t = 0; t < 16; t++) {
      const by = Math.abs(floors[k + Math.round(Math.sin(t * Math.PI / 8) * r) * G + Math.round(Math.cos(t * Math.PI / 8) * r)] - floors[k])
      if (!(by <= 0.5 * r + 0.4)) break ring
    }
    clear[k] = r - 1
  }
  let start = -1
  for (let r = 0; r <= 10 && start < 0; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    const k = (G / 2 + dz) * G + G / 2 + dx
    if (start < 0 && clear[k] >= 3) start = k
  }
  if (start < 0) return undefined
  const cost = new Float32Array(G * G).fill(Infinity), back = new Int32Array(G * G).fill(-1), done = new Uint8Array(G * G)
  const open: [number, number][] = [[0, start]]
  cost[start] = 0
  while (open.length) {
    let m = 0
    for (let i = 1; i < open.length; i++) if (open[i][0] < open[m][0]) m = i
    const k = open[m][1]
    open[m] = open[open.length - 1]; open.pop()
    if (done[k]) continue
    done[k] = 1
    const [x, z] = at(k)
    if ((x - c.x) * c.dirX + (z - c.z) * c.dirZ < -OUT) {
      const way: [number, number, number][] = []
      for (let j = k; j >= 0; j = back[j]) { const [px, pz] = at(j); way.push([px, floors[j], pz]) }
      return way.reverse()
    }
    for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const j = k + db * G + da
      if (done[j] || clear[j] < 2 || Math.abs(floors[j] - floors[k]) > 0.55) continue
      const e = cost[k] + Math.hypot(da, db) * (1 + 10 / (clear[j] + 0.5))
      if (e < cost[j]) { cost[j] = e; back[j] = k; open.push([e, j]) }
    }
  }
  return undefined
}
