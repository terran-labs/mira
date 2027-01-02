import * as T from 'three/webgpu'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../../core/physics'
import { LEVIATHAN_MIN_HALF_WIDTH } from '../grammar'
import type { HeightSampler } from '../../terrain/sampler'
import { Metalwork } from '../../spaceport/metalwork'
import type { SitePoint } from '../../spaceport/schedule'
import { BLAST_APRON_RADIUS, type PortSite } from '../../spaceport/site'
import type { WorldPerson } from '../../people'

/** Sweeping elevated viaduct causeway & scenic Launch-Viewing Terraces connecting the
 * Mars Metropolis Citadel down to the grounded Spaceport blast apron (#2086). */
export const CAUSEWAY_HALF_WIDTH = Math.max(7.0, LEVIATHAN_MIN_HALF_WIDTH + 2.8)
export const CAUSEWAY_MAX_GRADE = 0.14
export const CAUSEWAY_PIER_STEP = 44
export const CAUSEWAY_TERRACE_WIDTH = 15.0
export const CAUSEWAY_TERRACE_LENGTH = 26.0

export interface CausewayStation {
  readonly x: number
  readonly y: number
  readonly z: number
  /** Unit forward tangent in XZ. */
  readonly fx: number
  readonly fz: number
  /** Unit right normal in XZ (+X relative to forward). */
  readonly rx: number
  readonly rz: number
  readonly groundY: number
  readonly u: number
}

export interface CausewayPlan {
  readonly anchor: SitePoint
  readonly stations: readonly CausewayStation[]
  readonly terraceIndices: readonly number[]
  readonly canyonPeakIndex: number
  readonly length: number
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
}

function smooth(u: number) {
  const t = clamp(u, 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * Plan a sweeping, unobstructed, drivable viaduct spine from the Citadel perimeter
 * (~116 m outside town centre) down to the edge of the grounded Spaceport blast apron.
 * Guarantees every point clears terrain smoothly, touches down with zero lip at both ends,
 * and stays within drivable grade limits.
 */
export function planSpaceportCauseway(
  town: Pick<SitePoint, 'x' | 'z'> & { y?: number },
  site: PortSite,
  ground: Pick<HeightSampler, 'heightAt'>,
): CausewayPlan | null {
  const size = site.size
  const dx = wrapDelta(town.x, site.origin.x, size)
  const dz = wrapDelta(town.z, site.origin.z, size)
  const totalDist = Math.hypot(dx, dz)
  if (totalDist < 220) return null

  const dirX = dx / totalDist
  const dirZ = dz / totalDist
  const sideX = -dirZ
  const sideZ = dirX

  // Start outside the Citadel rim (~118 m from town centre) and meet the grounded blast apron rim.
  const startInset = Math.min(118, totalDist * 0.24)
  const endInset = Math.min(BLAST_APRON_RADIUS - 1.5, totalDist * 0.22)
  const span = totalDist - startInset - endInset
  if (span < 80) return null

  const startX = town.x + dirX * startInset
  const startZ = town.z + dirZ * startInset
  const endX = town.x + dirX * (totalDist - endInset)
  const endZ = town.z + dirZ * (totalDist - endInset)

  // Gentle sweeping lateral arc (inspired by the Mars Metropolis Masterplan viaduct) so the
  // drive opens a dramatic panorama of both active Mechazilla towers and the parked HLS ship.
  const bow = Math.min(68, span * 0.13)
  const stepCount = Math.max(24, Math.min(160, Math.round(span / 10)))

  const raw: { x: number; z: number; groundY: number; u: number }[] = []
  for (let i = 0; i <= stepCount; i++) {
    const u = i / stepCount
    const arc = Math.sin(u * Math.PI) * bow
    const x = startX + (endX - startX) * u + sideX * arc
    const z = startZ + (endZ - startZ) * u + sideZ * arc
    raw.push({ x, z, groundY: ground.heightAt(x, z), u })
  }

  // Compute smooth elevation profile:
  // - Touch down flush with terrain at Citadel perimeter (u = 0) and grounded blast apron (u = 1).
  // - Maintain graceful elevated clearance over valleys and ridges in the middle span.
  const startY = raw[0].groundY + 0.08
  const endY = site.origin.y + 0.05
  const ys = new Float64Array(raw.length)
  const maxGrounds = new Float64Array(raw.length)

  for (let i = 0; i < raw.length; i++) {
    const { x, z, groundY, u } = raw[i]
    const linear = startY + (endY - startY) * smooth(u)
    // Sample across the road width so side slopes never poke through either shoulder.
    const next = raw[Math.min(raw.length - 1, i + 1)]
    const prev = raw[Math.max(0, i - 1)]
    const tx = next.x - prev.x, tz = next.z - prev.z
    const tl = Math.hypot(tx, tz) || 1
    const nx = -tz / tl, nz = tx / tl
    const maxGround = Math.max(
      groundY,
      ground.heightAt(x + nx * CAUSEWAY_HALF_WIDTH, z + nz * CAUSEWAY_HALF_WIDTH),
      ground.heightAt(x - nx * CAUSEWAY_HALF_WIDTH, z - nz * CAUSEWAY_HALF_WIDTH),
    )
    maxGrounds[i] = maxGround
    const archLift = Math.sin(u * Math.PI) * Math.min(18, span * 0.032)
    const envelope = Math.sin(u * Math.PI)
    const minClear = envelope > 0.08 ? maxGround + 1.4 + 4.0 * envelope : maxGround + 0.08
    ys[i] = Math.max(linear + archLift, minClear)
  }
  ys[0] = startY
  ys[raw.length - 1] = endY

  // Enforce smooth maximum grade in both directions + gentle Laplacian smoothing in the interior.
  const stepLen = span / stepCount
  const maxStepDelta = stepLen * CAUSEWAY_MAX_GRADE
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < raw.length - 1; i++) {
      ys[i] = Math.max(ys[i], ys[i - 1] - maxStepDelta)
    }
    for (let i = raw.length - 2; i >= 1; i--) {
      ys[i] = Math.max(ys[i], ys[i + 1] - maxStepDelta)
    }
    for (let i = 1; i < raw.length - 1; i++) {
      const avg = (ys[i - 1] + ys[i] * 2 + ys[i + 1]) * 0.25
      if (avg >= maxGrounds[i] + 0.8) ys[i] = avg
    }
  }
  // Pin endpoints seamlessly to ground and Spaceport apron datum.
  ys[0] = startY
  ys[raw.length - 1] = endY

  const stations: CausewayStation[] = []
  let totalLength = 0
  let canyonPeakIndex = Math.floor(raw.length * 0.5)
  let maxClearance = -Infinity

  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i]
    const prev = raw[Math.max(0, i - 1)]
    const next = raw[Math.min(raw.length - 1, i + 1)]
    const tx = next.x - prev.x, tz = next.z - prev.z
    const tl = Math.hypot(tx, tz) || 1
    const fx = tx / tl, fz = tz / tl
    const rx = -fz, rz = fx
    if (i > 0) totalLength += Math.hypot(cur.x - prev.x, ys[i] - ys[i - 1], cur.z - prev.z)
    const clearance = ys[i] - cur.groundY
    if (i > 3 && i < raw.length - 4 && clearance > maxClearance) {
      maxClearance = clearance
      canyonPeakIndex = i
    }
    stations.push({
      x: cur.x,
      y: ys[i],
      z: cur.z,
      fx,
      fz,
      rx,
      rz,
      groundY: cur.groundY,
      u: cur.u,
    })
  }

  // Two scenic Launch-Viewing Terraces positioned on the approach toward the Spaceport.
  const t1 = Math.max(4, Math.min(stations.length - 6, Math.round(stations.length * 0.72)))
  const t2 = Math.max(t1 + 3, Math.min(stations.length - 3, Math.round(stations.length * 0.88)))
  const terraceIndices = t2 > t1 ? [t1, t2] : [t1]

  const mid = stations[Math.floor(stations.length / 2)]
  return {
    anchor: { x: mid.x, y: mid.y, z: mid.z },
    stations,
    terraceIndices,
    canyonPeakIndex,
    length: totalLength,
  }
}

export interface CausewayMeshData {
  readonly mesh: T.Mesh
  readonly deckVertices: Float32Array
  readonly deckIndices: Uint32Array
  readonly guardIndices: Uint32Array
  readonly pierCount: number
  readonly terraceCount: number
}

/**
 * Build the single-draw procedural Mars Metropolis Spaceport Causeway mesh (shared palette,
 * zero new shaders, zero bitmaps) plus exact Rapier trimesh buffers for smooth drivable
 * physics and guard rails. Every pier extends strictly below Martian bedrock.
 */
export function buildSpaceportCausewayGeometry(
  plan: CausewayPlan,
  ground: Pick<HeightSampler, 'heightAt'>,
): CausewayMeshData {
  const m = new Metalwork()
  const { anchor, stations, terraceIndices, canyonPeakIndex } = plan
  const hw = CAUSEWAY_HALF_WIDTH
  const colPos: number[] = []
  const deckIdx: number[] = []
  const guardIdx: number[] = []

  const rel = (x: number, y: number, z: number): [number, number, number] => [
    x - anchor.x,
    y - anchor.y,
    z - anchor.z,
  ]

  function addColliderQuad(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    target: number[],
  ) {
    const base = colPos.length / 3
    colPos.push(...a, ...b, ...c, ...d)
    target.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  // Precompute which viaduct segments overlap a Launch-Viewing Terrace opening on each side
  // so guard rails (visual + Rapier collider) open cleanly for vehicles to drive onto the terrace.
  const arcS = new Float64Array(stations.length)
  for (let i = 1; i < stations.length; i++) {
    arcS[i] = arcS[i - 1] + Math.hypot(stations[i].x - stations[i - 1].x, stations[i].z - stations[i - 1].z)
  }
  const openLeft = new Set<number>()
  const openRight = new Set<number>()
  const terraceHalfL = CAUSEWAY_TERRACE_LENGTH * 0.5
  for (let t = 0; t < terraceIndices.length; t++) {
    const centerS = arcS[terraceIndices[t]]
    const outSide = t % 2 === 0 ? 1 : -1
    const target = outSide > 0 ? openRight : openLeft
    for (let i = 0; i < stations.length - 1; i++) {
      if (arcS[i + 1] > centerS - terraceHalfL && arcS[i] < centerS + terraceHalfL) {
        target.add(i)
      }
    }
  }

  // 1. Continuous elevated viaduct road deck, soffit, and illuminated low side parapets.
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i], b = stations[i + 1]
    const al = rel(a.x - a.rx * hw, a.y, a.z - a.rz * hw)
    const ar = rel(a.x + a.rx * hw, a.y, a.z + a.rz * hw)
    const bl = rel(b.x - b.rx * hw, b.y, b.z - b.rz * hw)
    const br = rel(b.x + b.rx * hw, b.y, b.z + b.rz * hw)
    // Roadway driving deck (upward +Y normal for FrontSide rendering + collider).
    m.face('stone', al, ar, br, bl)
    addColliderQuad(al, ar, br, bl, deckIdx)

    // Illuminated centre lane inlay & cyan outer edge strips (+Y normal).
    const aCl = rel(a.x - a.rx * 0.22, a.y + 0.025, a.z - a.rz * 0.22)
    const aCr = rel(a.x + a.rx * 0.22, a.y + 0.025, a.z + a.rz * 0.22)
    const bCl = rel(b.x - b.rx * 0.22, b.y + 0.025, b.z - b.rz * 0.22)
    const bCr = rel(b.x + b.rx * 0.22, b.y + 0.025, b.z + b.rz * 0.22)
    m.face(i % 2 === 0 ? 'warm' : 'copper', aCl, aCr, bCr, bCl)

    // Structural box-girder soffit (-Y normal) & outward side fascias (1.35 m deep).
    const soffit = 1.35
    const alu: [number, number, number] = [al[0], al[1] - soffit, al[2]]
    const aru: [number, number, number] = [ar[0], ar[1] - soffit, ar[2]]
    const blu: [number, number, number] = [bl[0], bl[1] - soffit, bl[2]]
    const bru: [number, number, number] = [br[0], br[1] - soffit, br[2]]
    m.face('iron', alu, blu, bru, aru)
    m.face('rib', al, bl, blu, alu)
    m.face('rib', ar, aru, bru, br)

    // Low side guard rails (0.6 m high; skip the terrace-side rail at Launch-Viewing Terraces so vehicles drive straight on).
    const railH = i === 0 || i === stations.length - 2 ? 0.22 : 0.6
    const railSides: readonly (readonly [[number, number, number], [number, number, number], boolean])[] = [
      [al, bl, openLeft.has(i)],
      [br, ar, openRight.has(i)],
    ]
    for (const [p0, p1, open] of railSides) {
      if (open) continue
      const u0: [number, number, number] = [p0[0], p0[1] + railH, p0[2]]
      const u1: [number, number, number] = [p1[0], p1[1] + railH, p1[2]]
      const top0: [number, number, number] = [p0[0], p0[1] + railH + 0.14, p0[2]]
      const top1: [number, number, number] = [p1[0], p1[1] + railH + 0.14, p1[2]]
      m.face('frame', p0, p1, u1, u0)
      m.face('frame', p1, p0, u0, u1)
      m.face('ice', u0, u1, top1, top0)
      m.face('ice', u1, u0, top0, top1)
      addColliderQuad(p0, p1, top1, top0, guardIdx)
    }
  }

  // Buried zero-lip lead-in wedges at both ends (Citadel entry u=0 and Spaceport apron u=1).
  for (const [idx, dir] of [[0, -1], [stations.length - 1, 1]] as const) {
    const s = stations[idx]
    const rampLen = 4.2
    const toeX = s.x + s.fx * dir * rampLen
    const toeZ = s.z + s.fz * dir * rampLen
    const toeY = Math.min(s.y - 0.35, ground.heightAt(toeX, toeZ) - 0.3)
    const aL = rel(s.x - s.rx * hw, s.y, s.z - s.rz * hw)
    const aR = rel(s.x + s.rx * hw, s.y, s.z + s.rz * hw)
    const bL = rel(toeX - s.rx * (hw + 1.2), toeY, toeZ - s.rz * (hw + 1.2))
    const bR = rel(toeX + s.rx * (hw + 1.2), toeY, toeZ + s.rz * (hw + 1.2))
    if (dir > 0) {
      m.face('stone', aL, aR, bR, bL)
      addColliderQuad(aL, aR, bR, bL, deckIdx)
    } else {
      m.face('stone', bL, bR, aR, aL)
      addColliderQuad(bL, bR, aR, aL, deckIdx)
    }
  }

  // 2. Grounded bedrock viaduct piers (buried >= 4.5 m below terrain at every pier footing).
  let pierCount = 0
  let distSincePier = 0
  for (let i = 2; i < stations.length - 2; i++) {
    const prev = stations[i - 1], s = stations[i]
    distSincePier += Math.hypot(s.x - prev.x, s.z - prev.z)
    if (distSincePier < CAUSEWAY_PIER_STEP && !terraceIndices.includes(i)) continue
    distSincePier = 0
    pierCount++
    const topY = s.y - 1.25
    for (const side of [-1, 1]) {
      const px = s.x + s.rx * side * (hw - 2.2)
      const pz = s.z + s.rz * side * (hw - 2.2)
      const gy = ground.heightAt(px, pz)
      const footY = Math.min(topY - 2.5, gy - 4.5)
      m.beam('stone', rel(px, footY, pz), rel(px, topY, pz), 1.9, 2.2)
      m.beam('iron', rel(px, footY + 0.5, pz), rel(px, topY - 0.6, pz), 2.15, 0.55)
    }
    // Crosshead girder tying the twin piers under the road box.
    const lx = s.x - s.rx * (hw - 1.4), lz = s.z - s.rz * (hw - 1.4)
    const rx = s.x + s.rx * (hw - 1.4), rz = s.z + s.rz * (hw - 1.4)
    m.beam('iron', rel(lx, topY - 0.6, lz), rel(rx, topY - 0.6, rz), 1.35, 1.8)
  }

  // 3. Dramatic twin-pylon cable-stayed canyon bridge tower at the highest span (Masterplan silhouette!).
  const peak = stations[canyonPeakIndex]
  const peakClearance = peak.y - peak.groundY
  if (peakClearance > 8) {
    const pylonTopY = peak.y + 34
    const pylonFootL = Math.min(peak.y - 4, ground.heightAt(peak.x - peak.rx * (hw + 1.5), peak.z - peak.rz * (hw + 1.5)) - 5)
    const pylonFootR = Math.min(peak.y - 4, ground.heightAt(peak.x + peak.rx * (hw + 1.5), peak.z + peak.rz * (hw + 1.5)) - 5)
    const pLx = peak.x - peak.rx * (hw + 1.3), pLz = peak.z - peak.rz * (hw + 1.3)
    const pRx = peak.x + peak.rx * (hw + 1.3), pRz = peak.z + peak.rz * (hw + 1.3)
    // Tapered A-frame twin cable-stayed pylons converging slightly overhead.
    const topLx = peak.x - peak.rx * (hw - 1.2), topLz = peak.z - peak.rz * (hw - 1.2)
    const topRx = peak.x + peak.rx * (hw - 1.2), topRz = peak.z + peak.rz * (hw - 1.2)
    m.beam('enamel', rel(pLx, pylonFootL, pLz), rel(topLx, pylonTopY, topLz), 1.65, 2.2)
    m.beam('enamel', rel(pRx, pylonFootR, pRz), rel(topRx, pylonTopY, topRz), 1.65, 2.2)
    // Overhead cross-beam & beacon well above vehicle clearance.
    m.beam('frame', rel(topLx, pylonTopY - 3.5, topLz), rel(topRx, pylonTopY - 3.5, topRz), 1.4, 1.4)
    m.box('warm', rel(topLx, pylonTopY + 0.6, topLz), [0.85, 0.85, 0.85])
    m.box('warm', rel(topRx, pylonTopY + 0.6, topRz), [0.85, 0.85, 0.85])
    // Harp cable stays fanning symmetrically forward and backward to the viaduct deck edges.
    for (const offset of [-5, -3, -1, 1, 3, 5]) {
      const targetIdx = clamp(canyonPeakIndex + offset, 1, stations.length - 2)
      const st = stations[targetIdx]
      const attachY = pylonTopY - Math.abs(offset) * 2.2
      m.beam('steel', rel(topLx, attachY, topLz), rel(st.x - st.rx * (hw + 0.2), st.y + 0.4, st.z - st.rz * (hw + 0.2)), 0.14)
      m.beam('steel', rel(topRx, attachY, topRz), rel(st.x + st.rx * (hw + 0.2), st.y + 0.4, st.z + st.rz * (hw + 0.2)), 0.14)
    }
  }

  // 4. Scenic Launch-Viewing Terraces cantilevered cleanly off the causeway toward the Spaceport.
  for (let t = 0; t < terraceIndices.length; t++) {
    const s = stations[terraceIndices[t]]
    const outSide = t % 2 === 0 ? 1 : -1
    const halfL = CAUSEWAY_TERRACE_LENGTH * 0.5
    const w = CAUSEWAY_TERRACE_WIDTH
    const innerEdge = outSide * hw
    const outerEdge = outSide * (hw + w)
    const pt = (along: number, across: number, dy = 0) =>
      rel(s.x + s.fx * along + s.rx * across, s.y + dy, s.z + s.fz * along + s.rz * across)

    const a0 = pt(-halfL, innerEdge)
    const a1 = pt(halfL, innerEdge)
    const b1 = pt(halfL * 0.82, outerEdge)
    const b0 = pt(-halfL * 0.82, outerEdge)
    if (outSide > 0) {
      m.face('satin', a0, b0, b1, a1)
      addColliderQuad(a0, b0, b1, a1, deckIdx)
    } else {
      m.face('satin', a0, a1, b1, b0)
      addColliderQuad(a0, a1, b1, b0, deckIdx)
    }
    // Thick architectural fascia & illuminated panoramic observation railing (both sides visible).
    const d0 = pt(-halfL, innerEdge, -1.3)
    const d1 = pt(halfL, innerEdge, -1.3)
    const e1 = pt(halfL * 0.82, outerEdge, -1.3)
    const e0 = pt(-halfL * 0.82, outerEdge, -1.3)
    m.face('iron', e0, e1, b1, b0)
    m.face('iron', e1, e0, b0, b1)
    m.face('iron', d0, d1, e1, e0)
    const r0 = pt(-halfL * 0.82, outerEdge, 0.78)
    const r1 = pt(halfL * 0.82, outerEdge, 0.78)
    m.face('warm', b0, b1, r1, r0)
    m.face('warm', b1, b0, r0, r1)
    addColliderQuad(b0, b1, r1, r0, guardIdx)
    addColliderQuad(a0, b0, r0, pt(-halfL, innerEdge, 0.78), guardIdx)
    addColliderQuad(b1, a1, pt(halfL, innerEdge, 0.78), r1, guardIdx)

    // Two bedrock-grounded concrete columns supporting each viewing terrace.
    for (const along of [-halfL * 0.55, halfL * 0.55]) {
      const cx = s.x + s.fx * along + s.rx * (outSide * (hw + w * 0.65))
      const cz = s.z + s.fz * along + s.rz * (outSide * (hw + w * 0.65))
      const footY = Math.min(s.y - 3, ground.heightAt(cx, cz) - 4.5)
      m.beam('stone', rel(cx, footY, cz), rel(cx, s.y - 1.2, cz), 1.8, 1.8)
    }
    // Architectural shade canopy pergola high overhead (y + 6.6 m -> clears Leviathan easily).
    const canopyY = 6.6
    for (const along of [-halfL * 0.5, halfL * 0.5]) {
      m.beam('frame', pt(along, outSide * (hw + w * 0.82), 0), pt(along, outSide * (hw + w * 0.82), canopyY), 0.45)
    }
    m.beam('enamel', pt(-halfL * 0.55, outSide * (hw + w * 0.72), canopyY), pt(halfL * 0.55, outSide * (hw + w * 0.72), canopyY), 2.8, 0.32)
    m.beam('ice', pt(-halfL * 0.48, outSide * (hw + w * 0.72), canopyY - 0.24), pt(halfL * 0.48, outSide * (hw + w * 0.72), canopyY - 0.24), 0.16, 0.12)
  }

  const mesh = m.mesh('Mars spaceport causeway')
  return {
    mesh,
    deckVertices: new Float32Array(colPos),
    deckIndices: new Uint32Array(deckIdx),
    guardIndices: new Uint32Array(guardIdx),
    pierCount,
    terraceCount: terraceIndices.length,
  }
}

export interface SpaceportCausewayRuntime {
  readonly plan: CausewayPlan
  readonly mesh: T.Mesh
  readonly pierCount: number
  readonly terraceCount: number
  occupied(v: WorldPerson): boolean
  stand(): void
  fixedUpdate(): void
  draw(): void
  dispose(): void
}

/** Mount the sweeping Spaceport Causeway + Scenic Launch-Viewing Terraces into the scene and Rapier world. */
export function createSpaceportCauseway(
  game: { scene: T.Scene; camera: T.Camera; world: RAPIER.World },
  ground: Pick<HeightSampler, 'heightAt'>,
  town: Pick<SitePoint, 'x' | 'z'> & { y?: number },
  site: PortSite,
  staged = false,
): SpaceportCausewayRuntime | null {
  const plan = planSpaceportCauseway(town, site, ground)
  if (!plan) return null

  const built = buildSpaceportCausewayGeometry(plan, ground)
  const { mesh, deckVertices, deckIndices, guardIndices, pierCount, terraceCount } = built
  const { anchor } = plan
  const size = site.size
  mesh.position.set(anchor.x, anchor.y, anchor.z)
  mesh.visible = !staged
  game.scene.add(mesh)

  const deckCollider = game.world.createCollider(
    RAPIER.ColliderDesc.trimesh(deckVertices, deckIndices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setTranslation(anchor.x, anchor.y, anchor.z)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.95)
      .setRestitution(0)
      .setEnabled(!staged),
  )
  const guardCollider = game.world.createCollider(
    RAPIER.ColliderDesc.trimesh(deckVertices, guardIndices)
      .setTranslation(anchor.x, anchor.y, anchor.z)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.12)
      .setRestitution(0)
      .setEnabled(!staged),
  )

  let colliderX = anchor.x
  let colliderZ = anchor.z
  const wrapAnchor = (px: number, pz: number) => ({
    x: nearestImage(anchor.x, px, size),
    z: nearestImage(anchor.z, pz, size),
  })

  return {
    plan,
    mesh,
    pierCount,
    terraceCount,
    occupied(v: WorldPerson) {
      const r = v.radius ?? 0
      for (let i = 0; i < plan.stations.length; i += 3) {
        const s = plan.stations[i]
        const dx = wrapDelta(s.x, v.x, size), dz = wrapDelta(s.z, v.z, size)
        if (dx * dx + dz * dz <= (CAUSEWAY_HALF_WIDTH + r + 3) ** 2 && Math.abs(v.y - s.y) < 6) {
          return true
        }
      }
      return false
    },
    stand() {
      mesh.visible = true
      deckCollider.setEnabled(true)
      guardCollider.setEnabled(true)
    },
    fixedUpdate() {
      const active = (game.scene.userData.playerVehicleCache as { active?: { object?: { position?: { x: number; z: number } } } } | undefined)?.active?.object?.position
      const ref = active ?? game.camera.position
      const q = wrapAnchor(ref.x, ref.z)
      if (q.x === colliderX && q.z === colliderZ) return
      colliderX = q.x
      colliderZ = q.z
      deckCollider.setTranslation({ x: q.x, y: anchor.y, z: q.z })
      guardCollider.setTranslation({ x: q.x, y: anchor.y, z: q.z })
    },
    draw() {
      const eye = game.camera.position
      const q = wrapAnchor(eye.x, eye.z)
      mesh.position.set(q.x, anchor.y, q.z)
    },
    dispose() {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      game.world.removeCollider(deckCollider, true)
      game.world.removeCollider(guardCollider, true)
    },
  }
}
