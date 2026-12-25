import type * as THREE from 'three/webgpu'
import { Mesh } from './kit'
import { study } from '../study'
import { shadePanels } from '../../skins/panelNormals'

/**
 * The hub motor's stator, after the owner's RimSimple: an angular bow tie across the hub. Its
 * span runs along Z, the wheel axle along X. At the hub the section is a flat topped lens,
 * thick in the middle and pinched to a thin edge at the two open faces of the wheel. Out along
 * the span the middle thins and the edges thicken, until at each tip the section is a bow tie:
 * thin in the middle, flaring at the faces into two horns that reach out to the rotor ring.
 * The tip is hollowed between the horns. The last stretch of each tip is chrome; that is where
 * the motor glow and sparks sit (the skin's STATOR_TIP, 0.33).
 *
 * Built from flat panels between straight edges, drawn with face normals, as the original is.
 * Frame: as the skin uses the loaded `RimSimple`, recentred on its bounding box.
 */
/**
 * Stations from the hub out (the other half mirrors). Each gives one quarter of the section as
 * four points, from the hub's middle line out to the open face: centre (x 0), shoulder, horn,
 * edge (x the half width). Columns: span at the centre, at the shoulder, at the horn and at the
 * edge; half thickness at each of the four; then the shoulder's, horn's and edge's x.
 */
export const STATOR_STATIONS: number[][] = [
  // z centre, shoulder, horn, edge | y centre, shoulder, horn, edge | x shoulder, horn, edge
  [0, 0, 0, 0, .096, .096, .05, .011, .1, .17, .2],
  [.078, .078, .078, .078, .091, .091, .045, .011, .1, .17, .2],
  [.17, .175, .19, .19, .062, .062, .09, .03, .1, .178, .208],
  [.236, .245, .27, .275, .039, .039, .113, .04, .1, .186, .222],
  [.246, .256, .333, .347, .036, .036, .13, 0, .1, .194, .236],
]
/** Station from which the stator is chrome. */
export const STATOR_CHROME_FROM = 3

/** One section ring: 14 points round, starting at the open face on +X. */
function buildSection(row: number[]): readonly [number, number, number][] {
  const [zc, zs, zh, ze, yc, ys, yh, ye, xs, xh, xe] = row
  return [
    [xe, ye, ze], [xh, yh, zh], [xs, ys, zs], [0, yc, zc],
    [-xs, ys, zs], [-xh, yh, zh], [-xe, ye, ze],
    [-xe, -ye, ze], [-xh, -yh, zh], [-xs, -ys, zs], [0, -yc, zc],
    [xs, -ys, zs], [xh, -yh, zh], [xe, -ye, ze],
  ]
}

const STATOR_SECTIONS = STATOR_STATIONS.map(buildSection)
const ROWS_LOD2 = [0, 3, 4] as const
const ROWS_LOD1 = [0, 1, 3, 4] as const
// Omit the nearly parallel inner station to pay for the recessed bodywork.
const ROWS_LOD0 = study ? [0, 2, 3, 4] as const : [0, 1, 2, 3, 4] as const

export function buildStator(detail: 0 | 1 | 2): { part: 'stator'; role: string; geometry: THREE.BufferGeometry }[] {
  // Further away the in-between stations go: hub, wing end and tip still make the bow tie.
  const rows = detail === 2 ? ROWS_LOD2 : detail === 1 ? ROWS_LOD1 : ROWS_LOD0
  const rowCount = rows.length
  const orderLen = rowCount * 2 - 1
  const orderRow = new Int32Array(orderLen)
  const orderSide = new Int32Array(orderLen)
  let o = 0
  for (let idx = rowCount - 1; idx >= 1; idx--) {
    orderRow[o] = rows[idx]
    orderSide[o] = -1
    o++
  }
  for (let idx = 0; idx < rowCount; idx++) {
    orderRow[o] = rows[idx]
    orderSide[o] = 1
    o++
  }
  const metal = new Mesh(), chrome = new Mesh()
  const metalRings = new Map<number, number[]>()
  const chromeRings = new Map<number, number[]>()
  const ring = (m: Mesh, cache: Map<number, number[]>, i: number, side: number): number[] => {
    const key = (i << 1) | (side > 0 ? 1 : 0)
    let verts = cache.get(key)
    if (!verts) {
      const pts = STATOR_SECTIONS[i]
      verts = new Array<number>(pts.length)
      for (let p = 0; p < pts.length; p++) {
        const pt = pts[p]
        // Sweep through the waist and return to the original motor contacts at the rim.
        const bend = study && (i === 2 || i === 3) ? study.motor * (i === 2 ? 1 : .55) : 0
        const waist = study && i === 2 ? (study.motor === 0 ? 1.22 : .75) : 1
        verts[p] = m.vert(pt[0], pt[1] * waist + side * bend, pt[2] * side)
      }
      cache.set(key, verts)
    }
    return verts
  }
  for (let k = 0; k + 1 < orderLen; k++) {
    // Each ring is CCW seen from +Z, so skinning toward +Z faces outward.
    const r0 = orderRow[k], r1 = orderRow[k + 1]
    const useChrome = (r0 < r1 ? r0 : r1) >= STATOR_CHROME_FROM
    const m = useChrome ? chrome : metal
    const cache = useChrome ? chromeRings : metalRings
    m.skin(ring(m, cache, r0, orderSide[k]), ring(m, cache, r1, orderSide[k + 1]))
  }
  const chromePanels = chrome.triangles / 2
  // Tip faces: the section is a concave bow tie, so fan it from its middle.
  const ends = [0, orderLen - 1]
  for (let e = 0; e < 2; e++) {
    const idx = ends[e]
    const rowIdx = orderRow[idx], side = orderSide[idx]
    const r = ring(chrome, chromeRings, rowIdx, side)
    const c = chrome.vert(0, 0, STATOR_STATIONS[rowIdx][0] * side)
    const len = r.length
    for (let j = 0; j < len; j++) {
      const next = j + 1 === len ? 0 : j + 1
      if (side > 0) chrome.tri(r[j], r[next], c)
      else chrome.tri(r[next], r[j], c)
    }
  }
  // Flat panels: unshared corners, so each face keeps its own normal.
  const flat = (m: Mesh) => {
    const g = m.geometry().toNonIndexed()
    g.computeVertexNormals()
    if (study) shadePanels(g, m === chrome ? chromePanels : m.triangles / 2)
    return g
  }
  return [{ part: 'stator', role: 'frame', geometry: flat(metal) }, { part: 'stator', role: 'chrome', geometry: flat(chrome) }]
}

export const STATOR_NUMBERS = STATOR_STATIONS.length * 11 + 1
