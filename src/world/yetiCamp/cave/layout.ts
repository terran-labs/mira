import {
  CLEAR_LANE_HALF, FLOOR_LIFT, type CavernPlacement,
  centreline, clearLaneDistance, floorAt, toWorld,
} from '../../terrain/caves/cavernShape'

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

  // Elliptical interior check with 1.8 m wall-relief breathing room so huts never clip rock walls.
  const fitsHall = (ps: number, pt: number, rad: number) => {
    const rL = Math.max(6, hallLong - rad - 1.8)
    const rW = Math.max(6, hallWide - rad - 1.8)
    const es = (ps - hallS) / rL
    const et = (pt - hallT) / rW
    return es * es + et * et <= 0.94
  }

  const fitsClearances = (ps: number, pt: number, rad: number, minHearthDist: number) => {
    // Keep strictly clear of the Cyber Leviathan driving lane along the cavern centreline.
    const laneDist = Math.abs(pt - centreline(cavern, Math.max(0, Math.min(cavern.length, ps))))
    if (laneDist < CLEAR_LANE_HALF + rad + 2.1) return false
    if (clearLaneDistance(cavern, ps, pt) < CLEAR_LANE_HALF + rad + 0.8 && Math.hypot(ps - hallS, pt - hallT) < 6) return false
    // Keep a spacious open plaza around the interior campfire hearth.
    if (Math.hypot(ps - hearthS, pt - hearthT) < minHearthDist + rad) return false
    // Keep huts separated from each other so Yetis and players can walk between them.
    for (const other of huts) {
      if (Math.hypot(ps - other.s, pt - other.t) < other.radius + rad + 2.2) return false
    }
    return fitsHall(ps, pt, rad)
  }

  // Smaller homes occupy gaps along the curved ends.
  const hutTemplates: readonly {
    kind: 'dome' | 'aframe'
    /** Normalized offsets relative to hall radii, or directional anchor from hearth. */
    ang: number
    radialFrac: number
    scale: number
    radius: number
    flank: 'hearth' | 'opposite'
  }[] = [
    // 0: Elder's Grand Round Wool-Dome Hut right behind the hearth
    { kind: 'dome', ang: 0, radialFrac: 0.78, scale: 1.08, radius: 2.65, flank: 'hearth' },
    // 1: Front-Flank Cozy Dome Hut greeting drivers entering the cavern
    { kind: 'dome', ang: -0.78, radialFrac: 0.76, scale: 0.96, radius: 2.38, flank: 'hearth' },
    // 2: Back-Flank Cozy Dome Hut toward the deeper cavern arch
    { kind: 'dome', ang: 0.78, radialFrac: 0.76, scale: 0.94, radius: 2.35, flank: 'hearth' },
    // 3: Weaver's Timber A-Frame Craft Hut across the drive lane (front)
    { kind: 'aframe', ang: -0.52, radialFrac: 0.72, scale: 1.0, radius: 2.35, flank: 'opposite' },
    // 4: Carver's Stone-Base Timber Hut across the drive lane (rear)
    { kind: 'aframe', ang: 0.56, radialFrac: 0.72, scale: 0.95, radius: 2.25, flank: 'opposite' },
    ...[-1, 1].flatMap(sign => [
      { kind: 'aframe' as const, ang: sign * 1.17, radialFrac: .93, scale: .67, radius: 1.63, flank: 'hearth' as const },
      { kind: 'dome' as const, ang: sign * .97, radialFrac: .95, scale: .68, radius: 1.7, flank: 'opposite' as const },
    ]),
    { kind: 'dome', ang: 0, radialFrac: .92, scale: .71, radius: 1.78, flank: 'opposite' },
  ]

  for (let i = 0; i < hutTemplates.length; i++) {
    if (huts.length >= 9) break
    const tpl = hutTemplates[i]
    const fSide = tpl.flank === 'hearth' ? side : (-side as 1 | -1)
    let placed: { ps: number; pt: number } | null = null
    // Try preferred radial fraction first, then gently adjust radially/angularly to fit any hall size.
    for (const rScale of [1.0, 0.92, 0.84, 0.76, 1.06]) {
      for (const dAng of [0, 0.14, -0.14, 0.28, -0.28]) {
        const a = tpl.ang + dAng
        const spanS = (hallLong - tpl.radius - 2.0) * tpl.radialFrac * rScale
        const spanT = (hallWide - tpl.radius - 2.0) * tpl.radialFrac * rScale
        const ps = hallS + Math.sin(a) * spanS
        const pt = hallT + fSide * Math.cos(a) * spanT
        if (!fitsClearances(ps, pt, tpl.radius, 5.4)) continue
        placed = { ps, pt }
        break
      }
      if (placed) break
    }
    if (!placed) continue
    toWorld(cavern, placed.ps, placed.pt, w)
    const wy = floorAt(cavern, placed.ps) + FLOOR_LIFT
    const { lx, lz } = cavernOffsetToHearthLocal(placed.ps - hearthS, placed.pt - hearthT)
    // Doorway faces inward toward the central hearth (local +Z of hut points out the doorway).
    const yaw = Math.atan2(-lx, -lz)
    huts.push({
      index: i,
      kind: tpl.kind,
      s: placed.ps,
      t: placed.pt,
      lx,
      lz,
      worldX: w.x,
      worldY: wy,
      worldZ: w.z,
      radius: tpl.radius,
      yaw,
      scale: tpl.scale,
      ledge: i < 5 ? 0 : .38 + (i % 2) * .18,
    })
  }

  // Carved totem lantern posts: 2 flanking the grand cave entrance throat + 4 framing the village plaza.
  const posts: InteriorPostPlan[] = []
  const tryPost = (ps: number, pt: number, height: number, role: 'entrance' | 'plaza') => {
    const laneDist = Math.abs(pt - centreline(cavern, Math.max(0, Math.min(cavern.length, ps))))
    if (laneDist < CLEAR_LANE_HALF + 2.4) return
    if (Math.hypot(ps - hearthS, pt - hearthT) < 5.2) return
    for (const h of huts) if (Math.hypot(ps - h.s, pt - h.t) < h.radius + 1.4) return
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
    for (const frac of [0.46, 0.36, 0.54, 0.28]) {
      const ps = hallS + sSign * Math.max(5.8, hallLong * frac)
      const pt = tSign > 0
        ? hearthT + side * (3.6 + 3.0 * frac)
        : centreline(cavern, Math.max(0, Math.min(cavern.length, ps))) - side * Math.max(5.0, hallWide * (0.28 + 0.16 * frac))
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
