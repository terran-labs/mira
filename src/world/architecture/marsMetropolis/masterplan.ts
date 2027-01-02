/**
 * Deterministic ~550 m Grand Synthesis Canyon Citadel masterplan for Mars Metropolis (#2086).
 *
 * Owner-locked synthesis (E + B + A + A):
 *  - Grand Conservatory Heart (`r = 0..74 m`, elevated vaulted entry >= 11.5 m above roadways)
 *  - Preserved Scenic Inner Spiral Sky-Boulevard & Canyon Overlook Belvedere (no floating rocket pad)
 *  - Green Belt Canals, Hydroponic Agro-Domes & Solarpunk Supertrees (`r = 108..162 m`)
 *  - Terraced Canyon Arcologies & Helical Bio-Towers (`r = 138..224 m`)
 *  - Outer Sintered-Regolith Crescents & Heliostat Arrays (`r = 216..278 m`, total ~550 m diameter)
 *  - Santiago Calatrava Over-Road Gateway Arches & Sculpted Canyon Tunnel Vaults framing real planet roads
 *
 * Every single ground-level lot and arch/vault foundation pier is strictly verified by `RoadClearanceChecker`
 * against ALL `data.roads`, `data.roadDist`, and `data.riftTraffic.points`, and every over-road span
 * maintains >= 10.5 m headroom (exceeding the >= 9 m hard invariant).
 */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { rng, smoothstep, subSeed } from '../../terrain/noise'
import { MIN_BRIDGE_HEADROOM_M, createRoadClearanceChecker } from './roadClearance'
import type {
  MetropolisArchSite,
  MetropolisPlan,
  MetropolisPoint2,
  MetropolisPortalSite,
  MetropolisSite,
  MetropolisSpiralPoint,
  MetropolisZoneKind,
  MetropolisZoneLot,
  RoadClearanceChecker,
} from './types'

/** Default outer radius of the dense Canyon Citadel (275 m radius = 550 m diameter). */
export const DEFAULT_METROPOLIS_RADIUS_M = 275
/** Minimum arch/vault crown soffit clearance above road surface (m). */
export const ARCH_MIN_HEADROOM_M = 10.5
/** Conservative terrain anchor depth below lowest perimeter ground sample (m). */
const FOOTING_BURY_DEPTH_M = 5.0

interface LotSpec {
  readonly zone: MetropolisZoneKind
  readonly ring: number
  readonly count: number
  readonly minDist: number
  readonly maxDist: number
  readonly minRadius: number
  readonly maxRadius: number
  readonly minHeight: number
  readonly maxHeight: number
  readonly minTiers: number
  readonly maxTiers: number
  readonly separation: number
  readonly roadMargin: number
  readonly preferSlope: boolean
}

const GRAND_SYNTHESIS_SPECS: readonly LotSpec[] = [
  // Band 2a: Iconic Helical Bio-Towers at scenic focal shoulders around the canyon amphitheatre.
  {
    zone: 'helical-tower',
    ring: 2,
    count: 6,
    minDist: 152,
    maxDist: 214,
    minRadius: 14,
    maxRadius: 18,
    minHeight: 56,
    maxHeight: 84,
    minTiers: 7,
    maxTiers: 10,
    separation: 16,
    roadMargin: 3.5,
    preferSlope: false,
  },
  // Band 2b: Terraced Canyon Arcologies stepping organically up Martian canyon walls.
  {
    zone: 'canyon-arcology',
    ring: 2,
    count: 10,
    minDist: 138,
    maxDist: 222,
    minRadius: 17,
    maxRadius: 24,
    minHeight: 28,
    maxHeight: 46,
    minTiers: 4,
    maxTiers: 7,
    separation: 11,
    roadMargin: 3.0,
    preferSlope: true,
  },
  // Band 1a: Hydroponic Agro-Domes ringing the sunlit Green Belt.
  {
    zone: 'agro-dome',
    ring: 1,
    count: 7,
    minDist: 112,
    maxDist: 158,
    minRadius: 13,
    maxRadius: 17,
    minHeight: 14,
    maxHeight: 21,
    minTiers: 2,
    maxTiers: 3,
    separation: 8,
    roadMargin: 2.5,
    preferSlope: false,
  },
  // Band 1b: Emerald Bio-Canal Arc Basins winding between the Conservatory and canyon terraces.
  {
    zone: 'green-belt-canal',
    ring: 1,
    count: 7,
    minDist: 106,
    maxDist: 148,
    minRadius: 11,
    maxRadius: 15,
    minHeight: 4,
    maxHeight: 6,
    minTiers: 1,
    maxTiers: 2,
    separation: 6,
    roadMargin: 2.0,
    preferSlope: false,
  },
  // Band 1c: Sculptural Solarpunk Supertree Canopies towering gracefully above the Green Belt.
  {
    zone: 'supertree',
    ring: 1,
    count: 10,
    minDist: 112,
    maxDist: 174,
    minRadius: 7.5,
    maxRadius: 10.5,
    minHeight: 34,
    maxHeight: 48,
    minTiers: 2,
    maxTiers: 3,
    separation: 9,
    roadMargin: 2.0,
    preferSlope: false,
  },
  // Band 3a: Outer Sintered-Regolith Hab Dome Crescents hugging the outer rim.
  {
    zone: 'regolith-crescent',
    ring: 3,
    count: 12,
    minDist: 216,
    maxDist: 266,
    minRadius: 10.5,
    maxRadius: 14.5,
    minHeight: 8.5,
    maxHeight: 13.5,
    minTiers: 1,
    maxTiers: 2,
    separation: 7,
    roadMargin: 2.5,
    preferSlope: false,
  },
  // Band 3b: Outer Deep-Indigo Heliostat & Solar Collector Crescents.
  {
    zone: 'heliostat-array',
    ring: 3,
    count: 10,
    minDist: 224,
    maxDist: 274,
    minRadius: 12,
    maxRadius: 16,
    minHeight: 6,
    maxHeight: 10,
    minTiers: 1,
    maxTiers: 2,
    separation: 8,
    roadMargin: 2.5,
    preferSlope: false,
  },
] as const

function sampleFootprintRelief(
  ground: MetropolisSite['ground'],
  wx: number,
  wz: number,
  radius: number,
): { centerY: number; lowY: number; highY: number; relief: number } {
  const centerY = ground.heightAt(wx, wz)
  let lowY = centerY
  let highY = centerY
  const rInner = radius * 0.55
  const rOuter = radius + 3.0
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8
    const ca = Math.cos(a), sa = Math.sin(a)
    const yOuter = ground.heightAt(wx + ca * rOuter, wz + sa * rOuter)
    if (yOuter < lowY) lowY = yOuter
    if (yOuter > highY) highY = yOuter
    if ((i & 1) === 0) {
      const yInner = ground.heightAt(wx + ca * rInner, wz + sa * rInner)
      if (yInner < lowY) lowY = yInner
      if (yInner > highY) highY = yInner
    }
  }
  return { centerY, lowY, highY, relief: highY - lowY }
}

function unit2(x: number, z: number): MetropolisPoint2 {
  const len = Math.sqrt(x * x + z * z)
  return len > 1e-6 ? { x: x / len, z: z / len } : { x: 1, z: 0 }
}

/**
 * Build the preserved scenic Inner Spiral Sky-Boulevard encircling the Conservatory heart.
 * Climbs smoothly through 1.65 turns around r = 92 m from +12 m to +62 m and ends at a scenic
 * Canyon Overlook Belvedere — NO floating rocket pad at the top (Lane 5 grounds the Spaceport).
 */
function buildSpiralBoulevard(
  site: MetropolisSite,
  axis: MetropolisPoint2,
  right: MetropolisPoint2,
  clearance: RoadClearanceChecker,
): MetropolisSpiralPoint[] {
  const { center, ground } = site
  const size = clearance.worldSize
  const spiralRadius = 92
  const halfWidth = 8.5
  const totalStations = 112
  const totalRadians = Math.PI * 2 * 1.65
  const startAngle = Math.atan2(axis.z, axis.x) + Math.PI * 0.22
  const baseRise = 12.5
  const topRise = 62.0

  const points: MetropolisSpiralPoint[] = []
  for (let i = 0; i <= totalStations; i++) {
    const t = i / totalStations
    const angle = startAngle + t * totalRadians
    const ca = Math.cos(angle), sa = Math.sin(angle)
    // Gentle outward flare near the summit overlook for dramatic vista framing.
    const r = spiralRadius + smoothstep(0.75, 1.0, t) * 14
    const lx = (right.x * ca + axis.x * sa) * r
    const lz = (right.z * ca + axis.z * sa) * r
    const wx = wrapCoord(center.x + lx, size)
    const wz = wrapCoord(center.z + lz, size)

    const easedRise = baseRise + (topRise - baseRise) * (t * t * (3 - 2 * t) * 0.35 + t * 0.65)
    let worldY = center.y + easedRise

    // Guarantee >= 10.5 m headroom wherever the elevated spiral passes over any ground roadway.
    const roadSample = clearance.distanceToRoad(wx, wz)
    if (roadSample.minDist < halfWidth + 14) {
      const minDeckY = roadSample.nearestRoadY + ARCH_MIN_HEADROOM_M + 1.2 // +1.2 m deck slab thickness
      if (worldY < minDeckY) worldY = minDeckY
    } else {
      const terrainY = ground.heightAt(wx, wz)
      if (worldY < terrainY + 2.5) worldY = terrainY + 2.5
    }

    const out = unit2(lx, lz)
    const tangent = unit2(-out.z, out.x)
    const bankSlope = 0.08 * smoothstep(0, 0.14, t) * smoothstep(1.0, 0.86, t)

    points.push({
      local: { x: lx, y: worldY - center.y, z: lz },
      world: { x: wx, y: worldY, z: wz },
      out,
      tangent,
      halfWidth,
      bankSlope,
      normalizedT: t,
    })
  }
  return points
}

/**
 * Generate the complete deterministic ~550 m Grand Synthesis Canyon Citadel masterplan.
 */
export function buildMarsMetropolisPlan(
  site: MetropolisSite,
  providedClearance?: RoadClearanceChecker,
): MetropolisPlan {
  const clearance = providedClearance ?? createRoadClearanceChecker(site.ground, {
    reservedPads: site.reservedPads,
    extraRoads: site.extraRoads,
  })
  const size = clearance.worldSize
  const center = {
    x: wrapCoord(site.center.x, size),
    y: Number.isFinite(site.center.y) ? site.center.y : site.ground.heightAt(site.center.x, site.center.z),
    z: wrapCoord(site.center.z, size),
  }
  const outerRadius = Math.max(265, Math.min(285, Number.isFinite(site.radius ?? NaN) ? site.radius! : DEFAULT_METROPOLIS_RADIUS_M))
  const axis = site.axis ? unit2(site.axis.x, site.axis.z) : unit2(Math.sin(site.yaw), Math.cos(site.yaw))
  const right: MetropolisPoint2 = { x: axis.z, z: -axis.x }
  const rand = rng(subSeed(site.seed, 208601))

  // 1. Civic Conservatory Core (elevated vaulted heart at center, >= 11.5 m soffit above radial spokes).
  const coreRelief = sampleFootprintRelief(site.ground, center.x, center.z, 74)
  const conservatoryCore: MetropolisZoneLot = {
    id: 'conservatory-core-0',
    zone: 'conservatory-core',
    local: { x: 0, y: 0, z: 0 },
    world: { x: center.x, y: center.y, z: center.z },
    footY: coreRelief.lowY - FOOTING_BURY_DEPTH_M,
    highY: coreRelief.highY,
    radius: 74,
    height: 88,
    yaw: site.yaw,
    ring: 0,
    seed: subSeed(site.seed, 208602),
    tiers: 4,
  }

  // 2. Scenic Inner Spiral Sky-Boulevard (no floating rocket pad at summit).
  const spiralBoulevard = buildSpiralBoulevard(site, axis, right, clearance)
  const spiralTop = spiralBoulevard[spiralBoulevard.length - 1]

  // Place the Summit Canyon Overlook Belvedere on the nearest strictly road-clear shoulder off the spiral end.
  const placedLots: MetropolisZoneLot[] = []
  let rejectedForRoads = 0

  const overlapsPlaced = (wx: number, wz: number, r: number, gap: number): boolean => {
    for (let i = 0; i < placedLots.length; i++) {
      const other = placedLots[i]
      if (wrapDistance(wx, wz, other.world.x, other.world.z, size) < other.radius + r + gap) return true
    }
    return false
  }

  let overlookBelvedere: MetropolisZoneLot | null = null
  for (let probe = 0; probe < 36 && !overlookBelvedere; probe++) {
    const angleOff = (probe % 2 === 0 ? 1 : -1) * Math.floor((probe + 1) / 2) * 0.14
    const baseAngle = Math.atan2(spiralTop.local.z, spiralTop.local.x) + angleOff
    const dist = 114 + (probe % 3) * 8
    const lx = Math.cos(baseAngle) * dist
    const lz = Math.sin(baseAngle) * dist
    const wx = wrapCoord(center.x + lx, size)
    const wz = wrapCoord(center.z + lz, size)
    const r = 13.5
    if (!clearance.isFootprintClear(wx, wz, r, 3.0)) {
      rejectedForRoads++
      continue
    }
    const rel = sampleFootprintRelief(site.ground, wx, wz, r)
    const seatedY = Math.max(rel.centerY, rel.highY - 1.5)
    overlookBelvedere = {
      id: 'overlook-belvedere-0',
      zone: 'overlook-belvedere',
      local: { x: lx, y: seatedY - center.y, z: lz },
      world: { x: wx, y: seatedY, z: wz },
      footY: rel.lowY - FOOTING_BURY_DEPTH_M,
      highY: rel.highY,
      radius: r,
      height: Math.max(18, spiralTop.world.y - seatedY + 4),
      yaw: Math.atan2(-lx, -lz),
      ring: 1,
      seed: subSeed(site.seed, 208603),
      tiers: 3,
    }
  }
  if (!overlookBelvedere) {
    // Broad fallback sweep around the Green Belt rim so even extreme road density yields a road-clear overlook.
    for (let deg = 0; deg < 360 && !overlookBelvedere; deg += 6) {
      const a = (deg * Math.PI) / 180
      for (const dist of [118, 134, 150, 168]) {
        const lx = Math.cos(a) * dist
        const lz = Math.sin(a) * dist
        const wx = wrapCoord(center.x + lx, size)
        const wz = wrapCoord(center.z + lz, size)
        const r = 12
        if (!clearance.isFootprintClear(wx, wz, r, 3.0)) {
          rejectedForRoads++
          continue
        }
        const rel = sampleFootprintRelief(site.ground, wx, wz, r)
        const seatedY = Math.max(rel.centerY, rel.highY - 1.5)
        overlookBelvedere = {
          id: 'overlook-belvedere-0',
          zone: 'overlook-belvedere',
          local: { x: lx, y: seatedY - center.y, z: lz },
          world: { x: wx, y: seatedY, z: wz },
          footY: rel.lowY - FOOTING_BURY_DEPTH_M,
          highY: rel.highY,
          radius: r,
          height: 28,
          yaw: Math.atan2(-lx, -lz),
          ring: 1,
          seed: subSeed(site.seed, 208603),
          tiers: 3,
        }
        break
      }
    }
  }
  if (!overlookBelvedere) {
    // Ultimate mathematical fallback: elevated sky-plaza perched directly on the Conservatory Core ring.
    overlookBelvedere = {
      id: 'overlook-belvedere-0',
      zone: 'overlook-belvedere',
      local: { x: 0, y: 58, z: 0 },
      world: { x: center.x, y: center.y + 58, z: center.z },
      footY: center.y + 44,
      highY: center.y + 58,
      radius: 11,
      height: 14,
      yaw: site.yaw,
      ring: 0,
      seed: subSeed(site.seed, 208603),
      tiers: 2,
    }
  } else {
    placedLots.push(overlookBelvedere)
  }

  // 3. Place all Grand Synthesis concentric zoning bands, strictly verified by `clearance.isFootprintClear`.
  for (let specIdx = 0; specIdx < GRAND_SYNTHESIS_SPECS.length; specIdx++) {
    const spec = GRAND_SYNTHESIS_SPECS[specIdx]
    const basePhase = rand() * Math.PI * 2
    for (let slot = 0; slot < spec.count; slot++) {
      const targetAngle = basePhase + (slot * Math.PI * 2) / spec.count + (rand() - 0.5) * 0.22
      const radius = spec.minRadius + rand() * (spec.maxRadius - spec.minRadius)
      const height = spec.minHeight + rand() * (spec.maxHeight - spec.minHeight)
      const tiers = spec.minTiers + Math.floor(rand() * (spec.maxTiers - spec.minTiers + 1))

      let bestLot: MetropolisZoneLot | null = null
      let bestCost = Infinity

      // Search a deterministic fan of angles and radial distances around the target sector.
      for (let aStep = 0; aStep < 15; aStep++) {
        const sign = aStep % 2 === 0 ? 1 : -1
        const mag = Math.floor((aStep + 1) / 2) * 0.095
        const angle = targetAngle + sign * mag

        for (let rStep = 0; rStep < 5; rStep++) {
          const frac = (rStep + 0.5) / 5
          const maxAllowedDist = Math.min(spec.maxDist, outerRadius - radius + 6)
          if (maxAllowedDist < spec.minDist) continue
          const dist = spec.minDist + frac * (maxAllowedDist - spec.minDist)
          const lx = Math.cos(angle) * dist
          const lz = Math.sin(angle) * dist
          const wx = wrapCoord(center.x + lx, size)
          const wz = wrapCoord(center.z + lz, size)

          // Hard invariant #1: NEVER intrude on any road, roadDist, riftTraffic, or reserved pad.
          if (!clearance.isFootprintClear(wx, wz, radius, spec.roadMargin)) {
            rejectedForRoads++
            continue
          }
          // Hard invariant #2: Never overlap another lot.
          if (overlapsPlaced(wx, wz, radius, spec.separation)) continue

          const rel = sampleFootprintRelief(site.ground, wx, wz, radius)
          // Avoid sheer vertical cliffs (> 26 m drop across a single lot footprint).
          if (rel.relief > 26) continue

          // Arcologies embrace gentle canyon walls (5..14 m relief); agro-domes & canals prefer flatter ground.
          const slopePenalty = spec.preferSlope
            ? Math.abs(rel.relief - 8.0) * 0.45
            : rel.relief * 0.85
          const cost = mag * 14 + Math.abs(frac - 0.5) * 4 + slopePenalty
          if (cost < bestCost) {
            bestCost = cost
            const seatedY = Math.max(rel.centerY, rel.highY - (spec.preferSlope ? 2.8 : 1.4))
            bestLot = {
              id: `${spec.zone}-${slot}`,
              zone: spec.zone,
              local: { x: lx, y: seatedY - center.y, z: lz },
              world: { x: wx, y: seatedY, z: wz },
              footY: rel.lowY - FOOTING_BURY_DEPTH_M,
              highY: rel.highY,
              radius,
              height,
              yaw: Math.atan2(-lx, -lz),
              ring: spec.ring,
              seed: subSeed(site.seed, 208610 + specIdx * 100 + slot),
              tiers,
            }
          }
        }
      }

      if (bestLot) placedLots.push(bestLot)
    }
  }

  // 4. Discover Over-Road Gateway Arches & Sculpted Canyon Tunnel Vaults along real roadways.
  const crossings = clearance.findRoadCrossings(center.x, center.z, 108, outerRadius + 12)
  const arches: MetropolisArchSite[] = []
  const portals: MetropolisPortalSite[] = []
  const maxArches = 6
  const maxPortals = 4

  const pierClearOfLots = (wx: number, wz: number, r: number): boolean => !overlapsPlaced(wx, wz, r, 2.5)

  for (let i = 0; i < crossings.length; i++) {
    if (arches.length >= maxArches && portals.length >= maxPortals) break
    const cand = crossings[i]
    const cx = cand.center.x
    const cz = cand.center.z
    const tx = cand.tangent.x
    const tz = cand.tangent.z
    const rx = cand.right.x
    const rz = cand.right.z

    // Try placing sculpted canyon tunnel vault when road runs through a canyon cut.
    if (cand.isCanyonCut && portals.length < maxPortals) {
      const wallRadius = 3.6
      const vaultLength = 20
      let placedVault: MetropolisPortalSite | null = null

      for (let off = Math.max(cand.roadHalfWidth + 6.5, 16.5); off <= cand.roadHalfWidth + 16; off += 2.0) {
        const lx = wrapCoord(cx - rx * off, size)
        const lz = wrapCoord(cz - rz * off, size)
        const rxp = wrapCoord(cx + rx * off, size)
        const rzp = wrapCoord(cz + rz * off, size)

        // Verify full cheek-wall length on BOTH sides clears ALL roadways and lots.
        const halfLen = vaultLength * 0.5
        const leftOk =
          clearance.isSegmentClear(lx - tx * halfLen, lz - tz * halfLen, lx + tx * halfLen, lz + tz * halfLen, wallRadius) &&
          pierClearOfLots(lx, lz, wallRadius + halfLen * 0.35)
        const rightOk =
          clearance.isSegmentClear(rxp - tx * halfLen, rzp - tz * halfLen, rxp + tx * halfLen, rzp + tz * halfLen, wallRadius) &&
          pierClearOfLots(rxp, rzp, wallRadius + halfLen * 0.35)
        if (!leftOk || !rightOk) continue

        // Measure highest road surface across the vault corridor and guarantee >= 10.5 m headroom.
        const probeSoffit = cand.center.y + 12.5
        const spanCheck = clearance.checkSpanHeadroom(
          { x: cx - tx * halfLen, z: cz - tz * halfLen },
          { x: cx + tx * halfLen, z: cz + tz * halfLen },
          cand.roadHalfWidth + 1.5,
          probeSoffit,
          ARCH_MIN_HEADROOM_M,
        )
        const headroom = spanCheck.ok ? 12.5 : 12.5 + (ARCH_MIN_HEADROOM_M - spanCheck.minHeadroom) + 1.0
        const verifyCheck = clearance.checkSpanHeadroom(
          { x: cx - tx * halfLen, z: cz - tz * halfLen },
          { x: cx + tx * halfLen, z: cz + tz * halfLen },
          cand.roadHalfWidth + 1.5,
          cand.center.y + headroom,
          ARCH_MIN_HEADROOM_M,
        )
        if (!verifyCheck.ok) continue

        const leftRel = sampleFootprintRelief(site.ground, lx, lz, wallRadius + 2)
        const rightRel = sampleFootprintRelief(site.ground, rxp, rzp, wallRadius + 2)
        const localX = wrapDelta(center.x, cx, size)
        const localZ = wrapDelta(center.z, cz, size)

        placedVault = {
          id: `canyon-vault-${portals.length}`,
          label: `Spoketown Canyon Vault ${portals.length + 1}`,
          center: { x: cx, y: cand.center.y, z: cz },
          local: { x: localX, y: cand.center.y - center.y, z: localZ },
          tangent: { x: tx, z: tz },
          spanAxis: { x: rx, z: rz },
          clearWidth: Math.max(18, (off - wallRadius) * 2),
          length: vaultLength,
          wallOffset: off,
          wallRadius,
          leftWall: { x: lx, y: leftRel.centerY, z: lz, footY: Math.min(leftRel.lowY, cand.center.y) - 6.0 },
          rightWall: { x: rxp, y: rightRel.centerY, z: rzp, footY: Math.min(rightRel.lowY, cand.center.y) - 6.0 },
          headroom,
          crownHeight: headroom + 5.2,
          seed: subSeed(site.seed, 208900 + portals.length),
        }
        break
      }

      if (placedVault) {
        portals.push(placedVault)
        continue
      }
    }

    // Place a soaring Santiago Calatrava ribbed alabaster-titanium over-road gateway arch.
    if (arches.length < maxArches) {
      const pierRadius = 3.2
      const archDepth = 6.4
      for (let off = Math.max(cand.roadHalfWidth + 6.5, 16.5); off <= cand.roadHalfWidth + 20; off += 2.0) {
        const lx = wrapCoord(cx - rx * off, size)
        const lz = wrapCoord(cz - rz * off, size)
        const rxp = wrapCoord(cx + rx * off, size)
        const rzp = wrapCoord(cz + rz * off, size)

        if (!clearance.isFootprintClear(lx, lz, pierRadius, 1.5)) continue
        if (!clearance.isFootprintClear(rxp, rzp, pierRadius, 1.5)) continue
        if (!pierClearOfLots(lx, lz, pierRadius) || !pierClearOfLots(rxp, rzp, pierRadius)) continue

        const targetHeadroom = 14.0 + (arches.length % 3) * 2.5
        const spanCheck = clearance.checkSpanHeadroom(
          { x: cx - rx * (off - pierRadius), z: cz - rz * (off - pierRadius) },
          { x: cx + rx * (off - pierRadius), z: cz + rz * (off - pierRadius) },
          archDepth * 0.5,
          cand.center.y + targetHeadroom,
          ARCH_MIN_HEADROOM_M,
        )
        const headroom = spanCheck.ok
          ? targetHeadroom
          : targetHeadroom + (ARCH_MIN_HEADROOM_M - spanCheck.minHeadroom) + 1.5
        const verifyCheck = clearance.checkSpanHeadroom(
          { x: cx - rx * (off - pierRadius), z: cz - rz * (off - pierRadius) },
          { x: cx + rx * (off - pierRadius), z: cz + rz * (off - pierRadius) },
          archDepth * 0.5,
          cand.center.y + headroom,
          ARCH_MIN_HEADROOM_M,
        )
        if (!verifyCheck.ok) continue

        const leftRel = sampleFootprintRelief(site.ground, lx, lz, pierRadius + 1.5)
        const rightRel = sampleFootprintRelief(site.ground, rxp, rzp, pierRadius + 1.5)
        const localX = wrapDelta(center.x, cx, size)
        const localZ = wrapDelta(center.z, cz, size)

        arches.push({
          id: `gateway-arch-${arches.length}`,
          label: `Spoketown Gateway Arch ${arches.length + 1}`,
          center: { x: cx, y: cand.center.y, z: cz },
          local: { x: localX, y: cand.center.y - center.y, z: localZ },
          tangent: { x: tx, z: tz },
          spanAxis: { x: rx, z: rz },
          clearSpan: Math.max(20, (off - pierRadius) * 2),
          pierOffset: off,
          pierRadius,
          leftPier: { x: lx, y: leftRel.centerY, z: lz, footY: Math.min(leftRel.lowY, cand.center.y) - 6.0 },
          rightPier: { x: rxp, y: rightRel.centerY, z: rzp, footY: Math.min(rightRel.lowY, cand.center.y) - 6.0 },
          headroom,
          apexHeight: headroom + 11.5 + (arches.length % 2) * 3.0,
          depth: archDepth,
          seed: subSeed(site.seed, 208800 + arches.length),
        })
        break
      }
    }
  }

  // Filter convenience slices for Lanes 2–4.
  const lots = placedLots.filter(l => l.zone !== 'overlook-belvedere')
  const greenBeltLots = lots.filter(l => l.zone === 'green-belt-canal' || l.zone === 'agro-dome' || l.zone === 'supertree')
  const arcologyLots = lots.filter(l => l.zone === 'canyon-arcology')
  const helicalTowerLots = lots.filter(l => l.zone === 'helical-tower')
  const outerCrescentLots = lots.filter(l => l.zone === 'regolith-crescent' || l.zone === 'heliostat-array')

  return {
    seed: site.seed,
    worldSize: size,
    center,
    yaw: site.yaw,
    axis,
    right,
    outerRadius,
    conservatoryCore,
    spiralBoulevard,
    overlookBelvedere,
    lots,
    greenBeltLots,
    arcologyLots,
    helicalTowerLots,
    outerCrescentLots,
    arches,
    portals,
    rejectedForRoads,
  }
}

/**
 * Exhaustive invariant verifier used by unit tests and runtime diagnostics:
 * checks that EVERY lot, arch pier, and vault cheek wall clears ALL roads/roadDist/riftTraffic,
 * AND every over-road arch, vault, and spiral crossing keeps >= 9 m vertical headroom.
 */
export function verifyMetropolisPlanClearance(
  plan: MetropolisPlan,
  clearance: RoadClearanceChecker,
): { readonly ok: boolean; readonly violations: readonly string[] } {
  const violations: string[] = []

  // 1. Every ground-level lot must strictly clear ALL roads, roadDist, and riftTraffic.
  for (const lot of plan.lots) {
    if (!clearance.isFootprintClear(lot.world.x, lot.world.z, lot.radius, 0)) {
      const sample = clearance.distanceToRoad(lot.world.x, lot.world.z)
      violations.push(
        `Lot ${lot.id} (${lot.zone}, r=${lot.radius.toFixed(1)}) intrudes on road ` +
        `(minDist=${sample.minDist.toFixed(2)}, grid=${sample.roadDistGrid.toFixed(2)}, kind=${sample.nearestRoadKind})`,
      )
    }
  }

  // 2. Overlook Belvedere (if ground-seated outside core) must strictly clear roads.
  if (plan.overlookBelvedere.ring > 0) {
    const ov = plan.overlookBelvedere
    if (!clearance.isFootprintClear(ov.world.x, ov.world.z, ov.radius, 0)) {
      violations.push(`Overlook belvedere ${ov.id} intrudes on roadway`)
    }
  }

  // 3. Every Calatrava gateway arch: both piers clear roads AND soffit >= 9 m above roadway.
  for (const arch of plan.arches) {
    if (!clearance.isFootprintClear(arch.leftPier.x, arch.leftPier.z, arch.pierRadius, 0)) {
      violations.push(`Arch ${arch.id} left pier intrudes on roadway`)
    }
    if (!clearance.isFootprintClear(arch.rightPier.x, arch.rightPier.z, arch.pierRadius, 0)) {
      violations.push(`Arch ${arch.id} right pier intrudes on roadway`)
    }
    const headroomCheck = clearance.checkSpanHeadroom(
      { x: arch.center.x - arch.spanAxis.x * (arch.clearSpan * 0.45), z: arch.center.z - arch.spanAxis.z * (arch.clearSpan * 0.45) },
      { x: arch.center.x + arch.spanAxis.x * (arch.clearSpan * 0.45), z: arch.center.z + arch.spanAxis.z * (arch.clearSpan * 0.45) },
      arch.depth * 0.5,
      arch.center.y + arch.headroom,
      MIN_BRIDGE_HEADROOM_M,
    )
    if (!headroomCheck.ok) {
      violations.push(`Arch ${arch.id} headroom ${headroomCheck.minHeadroom.toFixed(2)} m < ${MIN_BRIDGE_HEADROOM_M} m`)
    }
  }

  // 4. Every sculpted canyon tunnel vault: both cheek walls clear roads AND crown soffit >= 9 m.
  for (const vault of plan.portals) {
    const halfLen = vault.length * 0.5
    if (
      !clearance.isSegmentClear(
        vault.leftWall.x - vault.tangent.x * halfLen,
        vault.leftWall.z - vault.tangent.z * halfLen,
        vault.leftWall.x + vault.tangent.x * halfLen,
        vault.leftWall.z + vault.tangent.z * halfLen,
        vault.wallRadius,
      )
    ) {
      violations.push(`Vault ${vault.id} left cheek wall intrudes on roadway`)
    }
    if (
      !clearance.isSegmentClear(
        vault.rightWall.x - vault.tangent.x * halfLen,
        vault.rightWall.z - vault.tangent.z * halfLen,
        vault.rightWall.x + vault.tangent.x * halfLen,
        vault.rightWall.z + vault.tangent.z * halfLen,
        vault.wallRadius,
      )
    ) {
      violations.push(`Vault ${vault.id} right cheek wall intrudes on roadway`)
    }
    const headroomCheck = clearance.checkSpanHeadroom(
      { x: vault.center.x - vault.tangent.x * halfLen, z: vault.center.z - vault.tangent.z * halfLen },
      { x: vault.center.x + vault.tangent.x * halfLen, z: vault.center.z + vault.tangent.z * halfLen },
      vault.clearWidth * 0.45,
      vault.center.y + vault.headroom,
      MIN_BRIDGE_HEADROOM_M,
    )
    if (!headroomCheck.ok) {
      violations.push(`Vault ${vault.id} headroom ${headroomCheck.minHeadroom.toFixed(2)} m < ${MIN_BRIDGE_HEADROOM_M} m`)
    }
  }

  // 5. Elevated Spiral Sky-Boulevard stations crossing above any road must keep >= 9 m headroom.
  for (let i = 0; i < plan.spiralBoulevard.length; i++) {
    const st = plan.spiralBoulevard[i]
    const roadSample = clearance.distanceToRoad(st.world.x, st.world.z)
    if (roadSample.minDist < st.halfWidth + 10) {
      const soffitY = st.world.y - 1.1 // 1.1 m structural deck depth
      const headroom = soffitY - roadSample.nearestRoadY
      if (headroom < MIN_BRIDGE_HEADROOM_M) {
        violations.push(`Spiral boulevard station ${i} headroom ${headroom.toFixed(2)} m < ${MIN_BRIDGE_HEADROOM_M} m`)
      }
    }
  }

  return { ok: violations.length === 0, violations }
}
