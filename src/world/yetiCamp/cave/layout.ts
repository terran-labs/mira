import {
  CLEAR_LANE_HALF, FLOOR_LIFT, type CavernPlacement,
  centreline, floorAt, toWorld,
} from '../../terrain/caves/cavernShape'

// Dimensions before household scale. The clear rectangle excludes both jambs and the lintel.
export const entry = { half: 1.32, height: 3.32, beam: .09 }
export const lodge = {
  dome: { half: 2.94, depth: 2.94, wall: 3.62, peak: 4.93, radius: 3.65 },
  aframe: { half: 2.46, depth: 2, wall: 3.56, peak: 5.1, radius: 3.65 },
}

export interface InteriorHutPlan {
  /** Household number, stable across detail levels. */
  index: number
  kind: 'dome' | 'aframe'
  /** Position in cavern-local (s, t) metres. */
  s: number
  t: number
  /** Position relative to interior hearth in hearth-local (x, z) metres (+Z = +dir into cave, +X = -t right). */
  lx: number
  lz: number
  /** World-space canonical position on cavern floor. */
  worldX: number
  worldY: number
  worldZ: number
  /** Footprint collision radius (m). */
  radius: number
  /** Yaw in hearth-local frame so doorway faces inward toward the central hearth. */
  yaw: number
  scale: number
  ledge: number
}

export interface InteriorPostPlan {
  s: number
  t: number
  lx: number
  lz: number
  worldX: number
  worldY: number
  worldZ: number
  height: number
  radius: number
  role: 'entrance' | 'plaza'
}

export interface InteriorVillagePlan {
  /** Cavern floor elevation at the interior hearth (m). */
  hearthX: number
  hearthY: number
  hearthZ: number
  /** Basis rotation matching cavern frame: local +Z = +dir, local +X = (dirZ, -dirX) = -t. */
  dirX: number
  dirZ: number
  /** The smaller hearth sits across the road at the same floor elevation. */
  second: { lx: number; worldX: number; worldZ: number }
  huts: InteriorHutPlan[]
  posts: InteriorPostPlan[]
}

/** Convert cavern-local (ds, dt) offset from interior hearth to hearth-local (lx, lz) where +Z = +dir, +X = -t. */
export function cavernOffsetToHearthLocal(ds: number, dt: number): { lx: number; lz: number } {
  // toWorld(c, s, t) = c + s*(dirX, dirZ) + t*(-dirZ, dirX)
  // Hearth group rotation.y = atan2(dirX, dirZ) maps local (lx, 0, lz) to:
  //   wx = hx + lx * dirZ + lz * dirX
  //   wz = hz - lx * dirX + lz * dirZ
  // Comparing with ds*(dirX, dirZ) + dt*(-dirZ, dirX): lz = ds, lx = -dt!
  return { lx: -dt, lz: ds }
}

/**
 * Deterministically plan the perimeter huts and carved lantern/totem posts inside the grand
 * Yeti home cavern hall, guaranteeing every hut sits strictly inside the carved hall floor and
 * cleanly outside both the Cyber Leviathan clear lane and the central hearth plaza.
 */
export function planInteriorVillage(cavern: CavernPlacement): InteriorVillagePlan | null {
  const s = cavern.yetiSanctuary
  if (!s) return null

  const { hallS, hallT, hallLong, hallWide, hearthS, hearthT, hearthX, hearthY, hearthZ, side } = s
  const w = { x: 0, z: 0 }
  const huts: InteriorHutPlan[] = []

  // Elliptical interior check with 1.25 m wall-relief breathing room so huts never clip rock walls.
  const fitsHall = (ps: number, pt: number, rad: number) => {
    const rL = Math.max(6, hallLong - rad - 1.25)
    const rW = Math.max(6, hallWide - rad - 1.25)
    const es = (ps - hallS) / rL
    const et = (pt - hallT) / rW
    return es * es + et * et <= 0.99
  }

  const acrossT = centreline(cavern, hallS) - side * 5.65
  const { x: worldX, z: worldZ } = toWorld(cavern, hallS, acrossT, w)
  const second = { lx: hearthT - acrossT, worldX, worldZ }
  const clearFires = (ps: number, pt: number, radius: number) =>
    Math.hypot(ps - hearthS, pt - hearthT) > 5.25 + radius &&
    Math.hypot(ps - hallS, pt - acrossT) > 4.9 + radius

  // Fan the doors toward their own hearth. Start at the back and fill
  // both ends of the ellipse, skipping a site instead of shrinking a door.
  const sites = [
    ['dome', 0, 1.08], ['aframe', -.58, 1], ['dome', .58, 1.03],
    ['aframe', -1.13, 1], ['dome', 1.13, 1],
    ['dome', -.34, 1], ['aframe', .34, 1.03],
    ['aframe', -.96, 1], ['dome', .96, 1],
  ] as const
  for (const [index, [kind, angle, scale]] of sites.entries()) {
    const far = index >= 5
    const radius = lodge[kind].radius * scale
    const flank = far ? -side : side
    const sign = Math.sign(angle) || 1
    for (let step = 0; step <= 18; step++) {
      const offset = Math.ceil(step / 2) * (step % 2 ? .06 : -.06)
      const a = angle + sign * offset
      const ps = hallS + Math.sin(a) * (hallLong - radius - 1.25) * .99
      const pt = hallT + flank * Math.cos(a) * (hallWide - radius - 1.25) * .99
      if (flank * (pt - centreline(cavern, ps)) < CLEAR_LANE_HALF + radius + 1.65) continue
      if (!fitsHall(ps, pt, radius) || !clearFires(ps, pt, radius)) continue
      if (huts.some(h => Math.hypot(ps - h.s, pt - h.t) < radius + h.radius + 1.25)) continue
      toWorld(cavern, ps, pt, w)
      const { lx, lz } = cavernOffsetToHearthLocal(ps - hearthS, pt - hearthT)
      const yaw = Math.atan2((far ? second.lx : 0) - lx, -lz)
      huts.push({ index, kind, s: ps, t: pt, lx, lz, worldX: w.x, worldZ: w.z,
        worldY: floorAt(cavern, ps) + FLOOR_LIFT, radius, yaw, scale, ledge: 0 })
      break
    }
  }

  const posts: InteriorPostPlan[] = []
  const tryPost = (ps: number, pt: number, height: number, role: 'entrance' | 'plaza') => {
    const laneDist = Math.abs(pt - centreline(cavern, Math.max(0, Math.min(cavern.length, ps))))
    if (laneDist < CLEAR_LANE_HALF + 2.4) return
    if (!clearFires(ps, pt, .34)) return
    if (posts.some(p => Math.hypot(ps - p.s, pt - p.t) < 3)) return
    for (const h of huts) if (Math.hypot(ps - h.s, pt - h.t) < h.radius + 2.1) return
    toWorld(cavern, ps, pt, w)
    const wy = floorAt(cavern, ps) + FLOOR_LIFT
    const { lx, lz } = cavernOffsetToHearthLocal(ps - hearthS, pt - hearthT)
    posts.push({ s: ps, t: pt, lx, lz, worldX: w.x, worldY: wy, worldZ: w.z, height, radius: 0.34, role })
  }

  // Two entrance lantern totems standing inside the grand cave mouth welcoming arriving drivers.
  const entS = Math.min(hallS - hallLong * 0.65, Math.max(cavern.portal + 4, 12))
  const entT = centreline(cavern, Math.max(0, entS))
  const entOff = Math.max(CLEAR_LANE_HALF + 3.4, cavern.tunnelHalf - 2.4)
  tryPost(entS, entT + entOff, 5.1, 'entrance')
  tryPost(entS, entT - entOff, 5.1, 'entrance')

  // Four village plaza garland/lantern posts framing the 4 quadrants around the central plaza.
  // Try preferred positions first, nudging smoothly inward if a hut stands nearby.
  const plazaQuadrants: readonly [number, number][] = [
    [-1, 1],
    [1, 1],
    [-1, -1],
    [1, -1],
  ]
  for (const [sSign, tSign] of plazaQuadrants) {
    const before = posts.length
    for (const frac of [.42, .36, .5, .31, .57, .64]) {
      const ps = hallS + sSign * Math.max(5.8, hallLong * frac)
      const pt = centreline(cavern, ps) + tSign * side * 4.6
      if (!fitsHall(ps, pt, 1.0)) continue
      tryPost(ps, pt, 6.2, 'plaza')
      if (posts.length > before) break
    }
  }

  return {
    hearthX,
    hearthY,
    hearthZ,
    dirX: cavern.dirX,
    dirZ: cavern.dirZ,
    second,
    huts,
    posts,
  }
}

/** Lantern bases on the shoulders of the graded approach, in the cave frame. */
export function approachPosts(cavern: CavernPlacement) {
  const approach = cavern.yetiSanctuary?.snowApproach
  if (!approach) return []
  const { startS, startT, halfWidth } = approach
  const home = cavern.yetiSanctuary!
  const foot = toWorld(cavern, startS, startT, { x: 0, z: 0 })
  const stages = [.76, .26]
  // Keep the marker posts outside the camp when the two lie close together.
  if (Math.hypot(foot.x - home.terraceX, foot.z - home.terraceZ) > 12) stages.push(1)
  return [-1, 1].flatMap(sideSign => stages.map((remaining, li) => ({
    sideSign, li, s: startS * remaining, t: startT * remaining - sideSign * halfWidth,
  })))
}

/** What the village takes from its cave, by value: all but the ground round it, which nobody in here reads (cavernShape.ts groundBefore).
 * A brush by the fire changes that ground, and the village stays as it is (keepsakes.ts, #1504). */
export const caveAlone = (cavern: CavernPlacement) => ({ ...cavern, ground: undefined })
