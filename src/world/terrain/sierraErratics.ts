import * as THREE from 'three/webgpu'
import { Fn, If, cameraPosition, cameraViewMatrix, color, float, max, mix, normalView, normalWorld, positionView, positionWorld, smoothstep as nodeSmoothstep, vec3, vec4 } from 'three/tsl'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { params } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { applyCurve } from '../curve'
import { ensurePbrRockMapsLoaded, onPbrRocksReady, pbrBoulderSurface, pbrPackVersion, terrainPbrRocks } from './pbrRockMaps'
import { nearCavern } from './caves/cavernLayout'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import type { MarsRock } from './marsRockLayout'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { SceneryOccupancy, structuralOccupancy } from './sceneryOccupancy'
import type { HeightSampler } from './sampler'
import { isGlacialBasin } from './sierraBasin'
import { sierraBasinPoint, sierraPad, sierraWildlifeClear, sierraWorldPoint } from './sierraForest'
import { sierraBasinFrame, type SierraBasinFrame } from './sierraBasinFrame'
import { recordSierraErraticContacts } from './sierraFootprints'
import { useAdaptiveRoughEnvironment } from './vegBlend'

export const SIERRA_ERRATIC_CAP = 74
export const SIERRA_SOLID_ERRATIC_CAP = 32
export const SIERRA_ERRATIC_REACH = 1.07
const CLEARANCE = 2.5
const LAUNCH_AXIS = [{ x: 0, z: 24 }, { x: 0, z: -126 }]
const TAU = Math.PI * 2
const GOLDEN_ANGLE = 2.39996323
const D = Math.SQRT1_2
const COMPASS = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const
const unit = (hash: number, shift: number) => ((hash >>> shift) & 1023) / 1023
const INLET_SHELVES = [
  { yaw: -0.94, fractureYaw: 0.72, lead: [[-22, -25], [-21, -29], [-22, -33], [-24, -36]],
    front: [[-23, -13], [-25, -11], [-21, -15], [-27, -15], [-23, -17]], backup: [-22, -20, -30, -31] },
  { yaw: 1.04, fractureYaw: -0.78, lead: [[20.5, -19], [21.5, -23], [22.5, -27], [24, -29]],
    front: [[23, -10], [25, -11], [21, -11], [26, -14], [24, -7]], backup: [23, -18, 33, -30] },
] as const
const INLET_STEPS = [[0, 0], ...COMPASS] as const
type InletSeat = { yaw: number; kind: 'wet-lead' | 'dry-face' }

/**
 * Includes all fallback swim lanes, stroke travel and the area used by the wake. With a world's
 * frame (#762) the pad, lanes and launch axis follow the seeded basin; without one, as before.
 */
export function sierraErraticClearsArrival(x: number, z: number, radius: number, frame?: SierraBasinFrame): boolean {
  const pad = sierraPad(frame)
  if (Math.hypot(x - pad.x, z - pad.z) < pad.radius + CLEARANCE + radius) return false
  if (!sierraWildlifeClear(x, z, radius, frame)) return false
  // Keep the forward view and the dry route into the water open (an axis in basin coordinates).
  const b = sierraBasinPoint(x, z, frame)
  return distanceToPolylineCapped(LAUNCH_AXIS, false, b.x, b.z, radius + 7) >= radius + 7
}

/** Works from visible ground, after forest and structural placement. */
export function plantSierraErratics(data: TerrainData, sampler: HeightSampler): MarsRock[] {
  if (!isGlacialBasin(data)) return []
  const seed = subSeed(data.seed, 762), out: MarsRock[] = []
  const size = data.size, half = size / 2
  // The authored shelves, stations and moraine below are basin coordinates (#762): place each at
  // its world point in this world's frame and turn its seat yaw with the basin. Identity at revision 0.
  const frame = sierraBasinFrame(data)
  const at = (x: number, z: number) => sierraWorldPoint(x, z, frame)
  const across = frame.dirToWorld({ x: 1, z: 0 })
  const turn = Math.atan2(-across.z, across.x)
  const PAD = sierraPad(frame)
  const spawns = data.layout.spawns.filter(p => Math.hypot(p.x - PAD.x, p.z - PAD.z) > 1)
  const structures = structuralOccupancy({ ...data, layout: { ...data.layout, spawns } })
  const forest = forestOccupancy(data), occupied = new SceneryOccupancy(size)
  const pools = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools
  const normal = { x: 0, y: 1, z: 0 }
  let solids = 0

  function tryRock(x: number, z: number, sx: number, sy: number, sz: number, bits: number, shore: boolean, seat?: InletSeat): MarsRock | undefined {
    if (out.length === SIERRA_ERRATIC_CAP) return
    const radius = SIERRA_ERRATIC_REACH * Math.max(sx, sz)
    if (Math.abs(x) + radius > half - data.cell || Math.abs(z) + radius > half - data.cell) return
    if (!sierraErraticClearsArrival(x, z, radius, frame) || forest.overlaps(x, z, radius, 1.55)
      || occupied.overlaps(x, z, radius, 0.68) || structures.overlaps(x, z, radius, 2)) return
    if (nearCavern(data, x, z, radius + 16)) return
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 2) return
    }
    for (const base of data.spaceBases ?? []) {
      if (Math.hypot(wrapDelta(x, base.x, size), wrapDelta(z, base.z, size)) < Math.max(base.footprintRadius, base.gradeRadius ?? 0) + radius + 5) return
    }
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 3.2
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return
    }
    if (pools.some(p => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) < p.radius + radius + 2)) return
    for (const river of data.lava.rivers) {
      const clear = river.width * 0.5 + radius + 2
      if (distanceToPolylineCapped(river.points, false, x, z, clear) < clear) return
    }

    const ground = sampler.heightAndNormalAt(x, z, normal)
    const dryFace = seat?.kind === 'dry-face'
    if (!Number.isFinite(ground) || ground < (dryFace ? 0.46 : shore ? 0.18 : 1.2) || normal.y < (shore ? 0.76 : 0.72)) return
    if (shore && ground > 4.7) return
    const yaw = seat?.yaw ?? unit(bits, 0) * TAU
    const cosine = seat ? Math.cos(yaw) : 0
    const sine = seat ? Math.sin(yaw) : 0
    let footMinY = ground, footMaxY = ground, wetBank = false, wettedFootprint = false
    for (const [dx, dz] of COMPASS) {
      const foot = sampler.heightAt(x + dx * radius * 0.68, z + dz * radius * 0.68)
      const outer = sampler.heightAt(x + dx * (radius + 5), z + dz * (radius + 5))
      if (!Number.isFinite(foot) || !Number.isFinite(outer)) return
      footMinY = Math.min(footMinY, foot)
      footMaxY = Math.max(footMaxY, foot)
      if (outer < -0.16) wetBank = true
      if (seat && (dryFace || !wettedFootprint)) {
        const rim = dryFace ? SIERRA_ERRATIC_REACH : 0.84
        const localX = dx * sx * rim, localZ = dz * sz * rim
        const bank = sampler.heightAt(x + localX * cosine + localZ * sine, z - localX * sine + localZ * cosine)
        if (dryFace && !(bank >= 0.22)) return
        if (dryFace) {
          footMinY = Math.min(footMinY, bank)
          footMaxY = Math.max(footMaxY, bank)
        }
        wettedFootprint = bank < -0.06
      }
    }
    if ((shore && !wetBank) || (dryFace && footMinY < 0.22)) return
    const y = Math.min(ground - sy * 0.15, footMinY + sy * 0.40 - 0.055)
    // The crown stays on dry support, but the rotated stone footprint must
    // reach actual water here, with room for the lower face below the datum.
    if (seat?.kind === 'wet-lead' && (!wettedFootprint || y - sy * 0.55 >= 0)) return
    // Reject sites whose uphill half would bury the boulder or whose dry slope overhangs water.
    const exposed = y + sy * 0.72 - footMaxY
    if (exposed < sy * 0.24 || (!shore && footMinY < 0.30)) return
    if (dryFace) {
      // Require terrain below the mid-face just beyond the downhill flank
      // and at least one end of the slab, so more than its crown reads.
      const front = sz * SIERRA_ERRATIC_REACH + 0.65
      const end = sx * SIERRA_ERRATIC_REACH + 0.65
      const faceY = y + sy * 0.43 - 0.08
      if (!(sampler.heightAt(x + sine * front, z + cosine * front) < faceY)) return
      const endX = cosine * end, endZ = -sine * end
      const lowerEnd = Math.min(sampler.heightAt(x + endX, z + endZ), sampler.heightAt(x - endX, z - endZ))
      if (!(lowerEnd < faceY)) return
    }
    const needsContact = radius >= 1.55 && exposed > 0.40
    if (needsContact && solids >= SIERRA_SOLID_ERRATIC_CAP) return
    const rock: MarsRock = { x, y, z, sx, sy, sz, yaw, pitch: 0, roll: 0,
      radius, variant: (bits & 2) === 0 ? 0 : 1, solid: needsContact, footMinY }
    occupied.register({ x, z, radius, clearance: 0, category: 'erratic' })
    out.push(rock)
    if (needsContact) solids++
    return rock
  }

  function cluster(x: number, z: number, key: number, shore: boolean, inlet = false): boolean {
    if (out.length >= SIERRA_ERRATIC_CAP || solids >= SIERRA_SOLID_ERRATIC_CAP) return false
    const form = hash2(key, 61, seed)
    // Smaller slabs fit the narrow dry lip between the willows and the
    // beaver's swim lane. The larger moraine and outer-shore forms stay.
    const sx = inlet ? lerp(1.60, 2.50, unit(form, 4)) : lerp(2.70, 4.45, unit(form, 4))
    const sy = inlet ? lerp(1.05, 1.75, unit(form, 14)) : lerp(1.72, 3.10, unit(form, 14))
    const sz = sx * lerp(inlet ? 0.56 : 0.68, inlet ? 0.79 : 0.98, unit(form, 21))
    const phase = TAU * unit(form, 0)
    let primary: MarsRock | undefined
    for (let i = 0; i < 31 && !primary; i++) {
      const distance = Math.sqrt(i) * (inlet ? 1.58 : shore ? 2.25 : 3.4), a = phase + i * GOLDEN_ANGLE
      primary = tryRock(x + Math.cos(a) * distance, z + Math.sin(a) * distance, sx, sy, sz, form, shore)
    }
    if (!primary) return false
    const companions = shore && !inlet ? 2 : 3
    let planted = 0
    for (let i = 0; i < 16 && planted < companions; i++) {
      const bits = hash2(key, i, seed + 42)
      const size = lerp(inlet ? 0.86 : 0.68, inlet ? 1.46 : 1.68, unit(bits, 7))
      const a = phase + GOLDEN_ANGLE * i
      const distance = primary.radius + size * SIERRA_ERRATIC_REACH
        + lerp(inlet ? 0.62 : 0.75, inlet ? 1.55 : 2.6, unit(bits, 16))
      if (tryRock(primary.x + Math.cos(a) * distance, primary.z + Math.sin(a) * distance,
        size, size * lerp(0.56, 0.76, unit(bits, 19)), size * 0.83, bits, shore)) planted++
    }
    return true
  }

  // Search authored pockets on the water-facing side of the bank woods.
  // A one-metre search step fits the lip better than another broad spiral.
  for (const [side, shelf] of INLET_SHELVES.entries()) {
    const inletStart = out.length
    const bits = hash2(side, 61, seed)
    const wetSeat: InletSeat = { yaw: shelf.yaw + turn + (unit(bits, 7) - 0.5) * 0.24, kind: 'wet-lead' }
    const drySeat: InletSeat = { yaw: shelf.fractureYaw + turn + (unit(bits, 17) - 0.5) * 0.36, kind: 'dry-face' }
    let lead: MarsRock | undefined
    for (const [bx, bz] of shelf.lead) {
      const { x, z } = at(bx, bz)
      for (const [dx, dz] of INLET_STEPS) {
        lead = tryRock(x + dx, z + dz, 3.0, 2.55, 1.84, bits, true, wetSeat)
          ?? tryRock(x + dx, z + dz, 2.58, 2.10, 1.66, bits, true, wetSeat)
        if (lead) break
      }
      if (lead) break
    }
    // Give the waterline first claim on its seats. A dry face up the bank
    // cannot stand in for the lead, its companions, or the smaller fallback.
    if (lead) {
      let companions = 0
      for (let i = 0; i < COMPASS.length && companions < 2; i++) {
        const [dx, dz] = COMPASS[(i + (side ? 2 : 6)) % COMPASS.length]
        const fragment = hash2(side, i, seed + 42)
        const sx = lerp(1.10, 1.57, unit(fragment, 7))
        const gap = lead.radius + sx * SIERRA_ERRATIC_REACH + 0.70
        if (tryRock(lead.x + dx * gap, lead.z + dz * gap, sx, sx * 0.68, sx * 0.79, fragment, true)) companions++
      }
    } else {
      const [x, z, fallbackX, fallbackZ] = shelf.backup
      const first = at(x, z), fallback = at(fallbackX, fallbackZ)
      if (!cluster(first.x, first.z, side, true, true)) cluster(fallback.x, fallback.z, side + 3, true, true)
    }

    // Stay within the existing maximum of one inlet primary and three
    // companions. Only add a split slab if its dry footprint still fits.
    if (out.length - inletStart >= 4) continue
    let face: MarsRock | undefined
    for (const [sx, sy, sz] of [[3.25, 2.52, 1.52], [2.65, 2.10, 1.31]]) {
      for (const [bx, bz] of shelf.front) {
        const { x, z } = at(bx, bz)
        for (const [dx, dz] of INLET_STEPS) {
          face = tryRock(x + dx, z + dz, sx, sy, sz, bits | 2, true, drySeat)
          if (face) break
        }
        if (face) break
      }
      if (face) break
    }
  }
  // Seat stone along the lakeward edge of the islet, clear of its two tree sites.
  const isletSeat = at(-41, -293)
  cluster(isletSeat.x, isletSeat.z, 2, true)
  for (const side of [-1, 1]) {
    for (const [i, station] of [-47, -94, -151, -218, -275, -326].entries()) {
      const key = 10 + i * 2 + (side > 0 ? 1 : 0)
      const z = station + lerp(-9, 9, unit(hash2(key, 7, seed), 5))
      // Walk in from the outer dry bank. Small offshore islands do not replace the main shore.
      let searchedShelf = false
      for (let x = 172; x > 20; x -= 3) {
        const probe = at(side * x, z)
        const y = sampler.heightAt(probe.x, probe.z)
        // A low terrace may be dry and too far from the lake for the first
        // cluster. Give the actual waterline one chance before moving on.
        if (y >= 0.38 || (searchedShelf && y >= 0)) continue
        const seat = at(side * (x + 3.5), z)
        if (cluster(seat.x, seat.z, key, true) || y < 0) break
        searchedShelf = true
      }
    }
  }
  const moraine = [[-47, -18], [54, -28], [-64, 66], [62, 58], [-157, -112], [164, -103],
    [-198, -265], [192, -250], [-78, -382], [84, -388], [-210, 88], [210, 104]] as const
  for (const [i, [x, z]] of moraine.entries()) { const w = at(x, z); cluster(w.x, w.z, 50 + i, false) }
  recordSierraErraticContacts(data, out)
  return out
}

/** Two jointed forms with glacially eased edges and a buried body. */
export function buildSierraErraticGeometry(variant: 0 | 1, detail: 1 | 3): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  raw.deleteAttribute('normal')
  const geometry = mergeVertices(raw, 1e-4)
  raw.dispose()
  const p = geometry.getAttribute('position')
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const prow = variant === 0 ? 0.15 : -0.23
    const block = lerp(1, 1 / Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), 0.56)
    const chip = perlin(x * 3.2 + y, z * 3.8 - y, 897 + variant) * 0.065
    const upper = y * block + x * prow - 0.12 * z
    const capHeight = variant === 0 ? 0.80 + 0.12 * x : 0.82 - 0.22 * z
    const cap = upper - 0.76 * smoothstep(0.41, 1.03, upper) * Math.max(0, upper - capHeight)
    const ledge = y < 0 ? y * 0.80 + x * prow - 0.12 * z - 0.10 : cap - 0.10 * (1 - smoothstep(0, 0.48, y))
    let px = x * (block + chip) + y * prow
    let pz = z * (block + chip) - y * 0.10
    // Unequal oblique breaks make a wedge and a broader split slab.
    const bevel = Math.max(0, (px * (variant === 0 ? 0.82 : -0.72) + pz * 0.62) - 0.73)
    px -= (variant === 0 ? 0.68 : -0.62) * bevel
    pz -= 0.52 * bevel
    const reach = Math.hypot(px, pz)
    if (reach > 1.03) { px *= 1.03 / reach; pz *= 1.03 / reach }
    p.setXYZ(i, px, ledge, pz)
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * `shore` (#762): the lake's shore granite. Grey with broad warm and cool variation and only a
 * trace of lichen, which under the blue sky light read as a blue-green tint on the bank stones.
 */
export function createSierraErraticMaterial(options: { shore?: boolean } = {}): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.89 })
  material.name = 'Sierra glacial granite'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.89)
  const p = positionWorld, ny = normalWorld.y
  const patches = fastNoise3(p.mul(1.35)).mul(0.5).add(0.5)
  const distance = cameraPosition.distance(p).toVarying('vSierraErraticDistance')
  const near = float(1).sub(nodeSmoothstep(12, 55, distance))
  const grain = Fn(() => {
    const detail = float(0.5).toVar()
    If(distance.lessThan(55), () => {
      detail.assign(fastNoise3(p.mul(24)).mul(0.5).add(0.5))
    })
    return detail
  })().toVar()
  const quartz = nodeSmoothstep(0.57, 0.79, grain).mul(near)
  const cleavage = nodeSmoothstep(0.71, 0.91, fastNoise3(p.mul(vec3(2.0, 6.3, 2.05))).mul(0.5).add(0.5))
  // Shore granite: mid grey with broad warm and cool patches, as the reference's lakeside boulders.
  const tone = options.shore
    ? mix(color(0x76787a), color(0x8a8377), fastNoise3(p.mul(0.23)).mul(0.5).add(0.5))
    : color(0x9b9a8e)
  const dry = mix(options.shore ? color(0x4a4844) : color(0x55544d), tone, patches).mul(float(1).sub(cleavage.mul(0.39)))
  // Fewer bright crystals on the shore stones: at 0.21 they read as white speckle.
  const feldspar = mix(dry, color(0xd3cbb6), quartz.mul(options.shore ? 0.07 : 0.21))
  const lichen = nodeSmoothstep(0.57, 0.76, patches.add(grain.sub(0.5).mul(0.16))).mul(nodeSmoothstep(-0.2, 0.64, ny)).mul(options.shore ? 0.12 : 0.56)
  const wet = float(1).sub(nodeSmoothstep(0.11, 0.61, p.y.add(patches.sub(0.5).mul(0.24))))
  const surface = mix(feldspar, color(0x77795d), lichen).mul(float(1).sub(wet.mul(0.36)))
  const procColor = skipInNormalsPrePass(surface, vec3(0.5))
  const procRoughness = skipInNormalsPrePass(max(0.56, float(0.91).sub(wet.mul(0.22)).sub(quartz.mul(0.05))), float(1))
  const relief = grain.sub(0.5).mul(0.014).sub(cleavage.mul(0.032)).mul(near).toVar()
  const hx = relief.dFdx().toVar(), hy = relief.dFdy().toVar()
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const n = normalView.toVar()
  const procNormal = Fn(() => {
    const normal = vec3(n).toVar()
    const t = sy.cross(n).toVar(), b = n.cross(sx)
    const det = sx.dot(t).toVar()
    If(hx.abs().add(hy.abs()).greaterThan(1e-6).and(det.abs().greaterThan(1e-8)), () => {
      const slope = t.mul(hx).add(b.mul(hy)).mul(det.sign())
      normal.assign(n.mul(det.abs()).sub(slope).normalize())
    })
    return normal
  })()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pbrNodes: { colorNode: any; roughnessNode: any; normalNode: any } | null = null
  const applyMode = () => {
    if (terrainPbrRocks.value > 0.5) {
      ensurePbrRockMapsLoaded()
      if (!pbrNodes) {
        const pbr = pbrBoulderSurface(p, normalWorld, !!options.shore)
        const nW = normalWorld.normalize()
        const delta = pbr.normalDelta
        const tangent = delta.sub(nW.mul(nW.dot(delta)))
        const viewDelta = cameraViewMatrix.mul(vec4(tangent, 0)).xyz
        pbrNodes = {
          colorNode: skipInNormalsPrePass(pbr.colour, vec3(0.5)),
          roughnessNode: skipInNormalsPrePass(pbr.roughness, float(1)),
          normalNode: normalView.add(viewDelta.mul(0.55)).normalize(),
        }
      }
      const nodes = pbrNodes
      material.colorNode = nodes.colorNode
      material.roughnessNode = nodes.roughnessNode
      material.normalNode = nodes.normalNode
    } else {
      material.colorNode = procColor
      material.roughnessNode = procRoughness
      material.normalNode = procNormal
    }
    material.needsUpdate = true
  }
  material.customProgramCacheKey = () => terrainPbrRocks.value > 0.5 ? `sierra-erratic:pbr${pbrPackVersion()}` : 'sierra-erratic'
  applyMode()
  const stopPbrReady = onPbrRocksReady(() => {
    if (terrainPbrRocks.value > 0.5) material.needsUpdate = true
  })
  const stopPbr = params.onChange((id) => {
    if (id === terrainPbrRocks.def.id) applyMode()
  })
  material.addEventListener('dispose', () => { stopPbr(); stopPbrReady() })
  applyCurve(material)
  return material
}
