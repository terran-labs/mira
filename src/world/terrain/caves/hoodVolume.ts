/**
 * A spring cave's rock opening and secret interior grotto chamber grown seamlessly out of its
 * hillside slope (#288, #519, #705).
 *
 * Replaces uniform rounded dome blisters with 4 seed-selected non-dome geological styles
 * (`cleft`, `karst-ledge`, `terrace`, `arch-fault`) bounded by a strict slope-blended crown clamp
 * (`outerCrown <= ground + 1.8 m` wherever overburden permits) and jagged bedrock shoulder taper.
 * The exterior skin leaves the slope tangent to it with zero exposed rim (`joinGap < 0`), while
 * the interior opens into a generous, navigable secret cave around the hidden spring pool.
 *
 * Pure: no three.js, no Rapier. The same triangles feed the drawn mesh and the collider.
 */
import type { TerrainData } from '../generate'
import { drain, type SliceStep } from '../../../core/sliced'
import { smoothstep } from '../noise'
import type { HeightSampler } from '../sampler'
import type { SpringCavePlacement } from '../springCaveLayout'
import { sampleGrid } from '../surface'
import { fbm3, noise3, smoothMax, smoothMin } from './field'
import { fieldGradient, surfaceNets } from './surfaceNets'

/** Non-dome geological mouth style for gentle-slope spring caves (#705). */
export type SpringMouthStyle = 'cleft' | 'karst-ledge' | 'terrace' | 'arch-fault'

export const SPRING_MOUTH_STYLES: readonly SpringMouthStyle[] = ['cleft', 'karst-ledge', 'terrace', 'arch-fault']

/** Maximum rock outcrop crown above the uncarved hillside slope on non-dome spring mouths (#705). */
export const MAX_SPRING_CROWN_ABOVE_SLOPE = 1.8

export interface HoodMesh {
  /** Metres from (cave.x, 0, cave.z). */
  positions: Float32Array
  normals: Float32Array
  volcanic: Float32Array
  skin: Float32Array
  light: Float32Array
  glow: Float32Array
  /** Interior daylight-bounce mask (`caveFill`, #602/#660): non-zero inside cold water springs only, 0 on skin and lava caves. */
  fill: Float32Array
  /** Mouth-sky ambient mask (`caveMouth`, #644/#660): non-zero on cold water spring mouth/interior rock, 0 on skin and lava caves. */
  mouth: Float32Array
  indices: Uint32Array
  /** The most any vertex that has become the hill stands above the ground under it, metres: negative, it is under it. */
  joinGap: number
  ms: number
}

/** Rounding width of the join between hood and hill, metres. */
const JOIN = 3
/** Where the hood has become the hill it is put this far under the ground, so the two cross once. */
const JOIN_SINK = 0.12
/** 1 m voxel size matches cavernVolume.ts, keeping build time ~15 ms across the expanded grotto chamber. */
const VOXEL = 1.0
/** Minimum watertight structural rock cover over the vault so gentle slopes never punch roof holes. */
const MIN_ROOF_COVER = 1.55

interface HoodSample { value: number; skin: number; vault: number }

/** Scale factor coupling `chamberX` skew to `archLean` so asymmetric grottos stay strictly inside `#629`'s pool rim even under peak negative rock relief. */
const CHAMBER_SKEW_SCALE = 0.32
/** Reduced skew on Pillar 2 vaulted caverns (#569) so asymmetric walls never pinch the dry perimeter walkway. */
const CHAMBER_SKEW_SCALE_V2 = 0.25

function chamberSkewScale(c: SpringCavePlacement): number {
  return c.chamberRadius > 13 ? CHAMBER_SKEW_SCALE_V2 : CHAMBER_SKEW_SCALE
}

/** Deterministic non-dome geological style for a spring cave mouth (#705). */
export function springCaveMouthStyle(c: SpringCavePlacement): SpringMouthStyle {
  if (c.mouthStyle) return c.mouthStyle
  return SPRING_MOUTH_STYLES[((c.seed >>> 4) + (c.seed & 3)) & 3]
}

/**
 * Deterministic per-cave arch lean (`|lean| in [0.09, 0.21]`, signed by seed) used to break the
 * uniform symmetric-tube silhouette across welded spring caves (#569 Part 2).
 */
export function springCaveArchLean(c: SpringCavePlacement): number {
  const fraction = (c.seed & 255) / 255
  return (fraction < 0.5 ? -1 : 1) * (0.09 + Math.abs(fraction - 0.5) * 0.24)
}

/**
 * Slope-conforming local vault ceiling height at `(lx, lz)` (#705): tapers the outer chamber
 * and forward tunnel crown to tuck naturally beneath the pre-carve hillside slope so no dome
 * blister bursts out of a sloping flank, while always preserving full Omega Leviathan headroom.
 */
function localCeilingLimit(c: SpringCavePlacement, lx: number, lz: number, baseH: number): number {
  if (c.preMouthHill === undefined || c.preBackHill === undefined) return baseH
  const slopeZ = (c.preMouthHill - c.preBackHill) / Math.max(4, c.poolCenterBack)
  const estHill = c.preMouthHill + slopeZ * lz + (c.preSideSlope ?? 0) * lx
  const minClearH = Math.min(baseH, c.outletHalfWidth !== undefined ? 6.2 : 5.6)
  return Math.min(baseH, Math.max(minClearH, estHill - 1.15))
}

function archHeight(c: SpringCavePlacement, lx: number, lz: number, lean: number): number {
  const base = c.archHeight * (1 + lean * Math.max(-1, Math.min(1, lx / c.halfWidth)))
  return localCeilingLimit(c, lx, lz, base)
}

/** How far downstream of the mouth the hood's brow covers at `lx`; sky access (#715) reads it as the hood's opening. */
export function springHoodBrowReach(c: SpringCavePlacement, lx: number, lean: number, style: SpringMouthStyle): number {
  return browReach(c, lx, lean, style)
}

function browReach(c: SpringCavePlacement, lx: number, lean: number, style: SpringMouthStyle): number {
  const clampedX = Math.max(-c.halfWidth, Math.min(c.halfWidth, lx))
  const u = clampedX / Math.max(1, c.halfWidth)
  const base = c.depthFront + 1.15 + lean * clampedX
  if (style === 'cleft') return base - 0.55 * Math.abs(u) + 0.35 * Math.sign(lean || 1) * u
  if (style === 'karst-ledge') return base + 0.35 * (1 - u * u)
  if (style === 'terrace') return base + 0.55 * smoothstep(-0.25, 0.5, u * Math.sign(lean || 1)) - 0.25
  // 'arch-fault': angular cheek spur on the heavy side
  return base + 0.4 * Math.sin(u * Math.PI * 0.85) * Math.sign(lean || 1)
}

/**
 * Profiled tunnel vault SDF above `y = 0` for the 4 non-dome mouth styles (#705).
 * Preserves the full Omega Leviathan drive envelope (`|lx| <= 2.2, y <= 3.5 -> sdf < -0.8`) while
 * turning uniform semicircles into angular clefts, flat karst lintels, stepped terraces, and ribbed fault arches.
 */
function styledTunnelAbove(
  style: SpringMouthStyle,
  lx: number,
  behind: number,
  half: number,
  y: number,
  archH: number,
  archScale: number,
  lean: number,
): number {
  const u = lx / half
  const b = behind / half
  const v = y / archH
  if (style === 'cleft') {
    const uEff = u - lean * 0.42 * smoothstep(0.45, 1.0, v)
    const apex = 1 + 0.14 * (1 - smoothstep(0, 0.72, Math.abs(uEff)))
    const rPlan = Math.hypot(uEff, b)
    const ey = v / apex
    return (Math.pow(Math.pow(rPlan, 1.85) + Math.pow(ey, 1.85), 1 / 1.85) - 1) * archScale
  }
  if (style === 'karst-ledge') {
    const rPlan = Math.hypot(u, b)
    const tilt = 1 + 0.08 * lean * Math.max(-1, Math.min(1, u))
    const ey = v / tilt
    return (Math.pow(Math.pow(rPlan, 3.2) + Math.pow(ey, 3.2), 1 / 3.2) - 1) * archScale
  }
  if (style === 'terrace') {
    const rPlan = Math.hypot(u, b)
    const side = lean >= 0 ? 1 : -1
    const step = 1 + 0.12 * smoothstep(-0.3, 0.45, u * side)
    const ey = v / step
    return (Math.pow(Math.pow(rPlan, 2.65) + Math.pow(ey, 2.65), 1 / 2.65) - 1) * archScale
  }
  // 'arch-fault'
  const uEff = u - lean * 0.28 * smoothstep(0.35, 1.0, v)
  const rPlan = Math.hypot(uEff, b)
  return (Math.pow(Math.pow(rPlan, 2.15) + Math.pow(v, 2.15), 1 / 2.15) - 1) * archScale
}

/**
 * Signed distance to the combined hollow cavity (drive-in entrance tunnel + vaulted interior
 * spring chamber) in the cave's local frame: negative inside open air, positive in rock.
 */
export function springCaveVaultSdf(c: SpringCavePlacement, lx: number, lz: number, y: number): number {
  const lean = springCaveArchLean(c)
  const style = springCaveMouthStyle(c)
  const rear = -c.poolCenterBack
  const behind = lz < rear ? rear - lz : 0
  const half = c.halfWidth * (0.94 + 0.1 * smoothstep(0, c.depthFront, lz))
  let tunnelVault: number
  if (y >= 0) {
    tunnelVault = styledTunnelAbove(style, lx, behind, half, y, archHeight(c, lx, lz, lean), Math.min(half, c.archHeight), lean)
  } else {
    // Below the floor the walls run straight down so a hood on a steep bank stands on solid buttresses.
    tunnelVault = Math.hypot(lx, behind) - half
  }

  const cdz = lz - rear
  const chamberX = lx - lean * chamberSkewScale(c) * cdz
  const cr2 = chamberX * chamberX + cdz * cdz
  const cRad = c.chamberRadius
  const cH = localCeilingLimit(c, lx, lz, c.chamberHeight)
  let chamberVault: number
  if (y >= 0) {
    const ey = y / cH
    chamberVault = (Math.sqrt(cr2 / (cRad * cRad) + ey * ey) - 1) * Math.min(cRad, cH)
  } else {
    chamberVault = Math.sqrt(cr2) - cRad
  }

  return smoothMin(tunnelVault, chamberVault, 2.0)
}

/** Reconstructed uncarved hillside reference height above `c.y` at `(lx, lz)` (#705). */
function referenceHillHeight(c: SpringCavePlacement, lx: number, lz: number, carvedHill: number): number {
  if (c.preMouthHill === undefined || c.preBackHill === undefined) return carvedHill
  const slopeZ = (c.preMouthHill - c.preBackHill) / Math.max(4, c.poolCenterBack)
  const est = c.preMouthHill + slopeZ * lz + (c.preSideSlope ?? 0) * lx
  return carvedHill > est ? carvedHill : est
}

/**
 * Style-specific outer rock cap modulation and stratified relief for non-dome spring mouths (#705).
 * Strictly bounded below `+0.25 m` so the slope-blended crown stays within `ground + 1.8 m`.
 */
function styleCapOffset(
  style: SpringMouthStyle,
  lx: number,
  lz: number,
  y: number,
  maxHalf: number,
  poolCenterBack: number,
  lean: number,
  seed: number,
  shoulderTaper: number,
  rearTaper: number,
): number {
  const u = Math.max(-1.2, Math.min(1.2, lx / Math.max(1, maxHalf)))
  const baseDrop = -1.35 * shoulderTaper - 0.65 * rearTaper
  if (style === 'cleft') {
    // Tilted angular rock slab tapering sharply across the fracture face.
    return baseDrop - 0.42 * Math.abs(u) + 0.34 * Math.sign(lean || 1) * u - 0.15
  }
  if (style === 'karst-ledge') {
    // Stratified horizontal bedding planes creating a flat-topped sedimentary overhang.
    const strata = 0.22 * Math.sin(y * 1.45 + (seed & 31) * 0.2)
    return baseDrop - 0.22 + strata
  }
  if (style === 'terrace') {
    // Multi-tier cliff bench stepping cleanly down toward the mouth and across the flanks.
    const step = -0.58 * smoothstep(-poolCenterBack * 0.55, 1.5, lz)
    const strata = 0.18 * Math.sin(y * 1.7 + (seed & 15) * 0.3)
    return baseDrop + step + strata - 0.1
  }
  // 'arch-fault': angular tectonic ribs tapering into flared bedrock buttress shoulders.
  const rib = 0.22 * Math.sin(lx * 0.65 + (seed & 31) * 0.25) * (1 - 0.5 * shoulderTaper)
  return baseDrop - 0.25 * Math.abs(u) + rib
}

/**
 * The hood's rock field in the cave's frame: `lx` across the stream, `lz` downstream from the
 * spring, `y` above the cave's floor. `hill` is the carved ground's height above the floor there.
 */
function hoodField(c: SpringCavePlacement, lx: number, lz: number, y: number, hill: number, edge: number, out: HoodSample): HoodSample {
  const lean = springCaveArchLean(c)
  const style = springCaveMouthStyle(c)
  const ground = hill - y
  const vault = springCaveVaultSdf(c, lx, lz, y)

  const domeH = Math.max(c.archHeight * (1 + Math.abs(lean)), c.chamberHeight)
  const up = y <= 0 ? 0 : y >= domeH ? 1 : y / domeH
  const roofT = Math.max(2.2, Math.min(3.4, c.roofThick))
  const wallT = Math.max(3.0, c.wallThick * 0.65)
  const thick = wallT + (roofT - wallT) * up
  const maxHalf = Math.max(c.halfWidth, c.chamberRadius)
  const half = c.halfWidth * (0.94 + 0.1 * smoothstep(0, c.depthFront, lz))
  const shoulderTaper = smoothstep(half * 0.5, maxHalf + wallT * 0.9, Math.abs(lx))
  const rearTaper = smoothstep(-c.poolCenterBack * 0.35, -(c.depthBack + 2), lz)
  const refHill = referenceHillHeight(c, lx, lz, hill)

  // Slope-blended non-dome crown clamp: caps outer rock to `refHill + 1.8 m` with jagged shoulder
  // taper while never pinching below MIN_ROOF_COVER over the hollow ceiling.
  const capOffset = styleCapOffset(style, lx, lz, y, maxHalf, c.poolCenterBack, lean, c.seed, shoulderTaper, rearTaper)
  const slopeCap = refHill + 0.7 + capOffset - y
  const rawCover = smoothMax(smoothMin(thick - vault, slopeCap, 1.35), MIN_ROOF_COVER - vault, 0.75)

  let shell = smoothMin(rawCover, browReach(c, lx, lean, style) - lz, 1.0)
  const back = lz + c.depthBack + c.wallThick + 4.0
  if (back < shell) shell = back
  // Sunk well under the ground before the meshed box ends, so the hood never ends at a cut.
  shell -= 6 * (1 - smoothstep(0, 4.5, edge))
  let relief = 0
  if (shell > -JOIN - 1 && vault > -3 && vault < thick + JOIN + 1) {
    const strataBand = (style === 'karst-ledge' || style === 'terrace')
      ? 0.18 * Math.sin(y * 1.5 + lx * 0.12 + (c.seed & 15))
      : 0.14 * Math.sin(lx * 0.55 + lz * 0.25 + (c.seed & 15))
    relief = 0.44 * fbm3(lx * 0.14 + 5, y * 0.18, lz * 0.14 - 3, c.seed, 3)
      + 0.11 * noise3(lx * 0.55, y * 0.55, lz * 0.55, c.seed + 71)
      + strataBand * (1 - shoulderTaper * 0.5)
  }
  const body = smoothMax(ground, shell + relief, JOIN)
  out.vault = vault
  out.value = smoothMin(body, vault + 0.62 * relief, 0.9)
  // Hill, and nothing but hill, where the join has brought the rock back down onto the ground
  // and the hollow vault is safely inside.
  out.skin = (1 - smoothstep(0.03, 0.5, body - ground)) * smoothstep(0.3, 1.2, vault + 0.62 * relief - ground)
  return out
}

export function buildSpringHood(data: TerrainData, sampler: HeightSampler, c: SpringCavePlacement): HoodMesh {
  return drain(buildSpringHoodSteps(data, sampler, c))
}

/** `buildSpringHood`, a piece at a time. */
export function* buildSpringHoodSteps(data: TerrainData, sampler: HeightSampler, c: SpringCavePlacement): Generator<SliceStep, HoodMesh> {
  const start = performance.now()
  const lean = springCaveArchLean(c)
  const style = springCaveMouthStyle(c)
  const chamberSkew = lean * chamberSkewScale(c)
  const voxel = c.chamberRadius > 13 ? 1.25 : VOXEL
  const maxHalf = Math.max(c.halfWidth, c.chamberRadius)
  const x0 = -(maxHalf + c.wallThick + 7.5), x1 = -x0
  const z0 = -(c.depthBack + c.wallThick + 8.5), z1 = c.depthFront + 6 + Math.ceil(Math.abs(lean) * c.halfWidth)
  // Deep enough to take the walls down to the ground where the bank falls away in front.
  let low = 0
  for (const [lx, lz] of [[-c.halfWidth - 2, c.depthFront], [c.halfWidth + 2, c.depthFront], [0, c.depthFront + 3]]) {
    low = Math.min(low, sampler.heightAt(c.x + lx * c.dirZ + lz * c.dirX, c.z - lx * c.dirX + lz * c.dirZ) - c.y)
  }
  const domeH = Math.max(c.archHeight * (1 + Math.abs(lean)), c.chamberHeight)
  const y0 = Math.max(-16, Math.min(-4, low - 2)), y1 = domeH + c.roofThick + 7
  const nx = Math.ceil((x1 - x0) / voxel) + 1, ny = Math.ceil((y1 - y0) / voxel) + 1, nz = Math.ceil((z1 - z0) / voxel) + 1
  const worldX = (lx: number, lz: number) => c.x + lx * c.dirZ + lz * c.dirX
  const worldZ = (lx: number, lz: number) => c.z - lx * c.dirX + lz * c.dirZ

  const field = new Float32Array(nx * ny * nz)
  const sample: HoodSample = { value: 0, skin: 0, vault: 0 }
  const invDomeH = 1 / domeH
  const wallBase = Math.max(3.0, c.wallThick * 0.65)
  const roofBase = Math.max(2.2, Math.min(3.4, c.roofThick))
  const thickSpan = roofBase - wallBase
  const rear = -c.poolCenterBack
  const cRad = c.chamberRadius
  const invCRad2 = 1 / (cRad * cRad)
  const sliceStride = ny * nx
  const isStratified = style === 'karst-ledge' || style === 'terrace'

  for (let k = 0; k < nz; k++) {
    if (k > 0 && k % 3 === 0) yield
    const lz = z0 + k * voxel
    const behind = lz < rear ? rear - lz : 0
    const half = c.halfWidth * (0.94 + 0.1 * smoothstep(0, c.depthFront, lz))
    const archScale = Math.min(half, c.archHeight)
    const cdz = lz - rear
    const cdz2 = cdz * cdz
    const back = lz + c.depthBack + c.wallThick + 4.0
    const edgeZ = lz - z0
    const rearTaper = smoothstep(-c.poolCenterBack * 0.35, -(c.depthBack + 2), lz)
    const lz14 = lz * 0.14 - 3, lz55 = lz * 0.55
    const kBase = k * sliceStride
    for (let i = 0; i < nx; i++) {
      const lx = x0 + i * voxel
      const archH = archHeight(c, lx, lz, lean)
      const localCH = localCeilingLimit(c, lx, lz, c.chamberHeight)
      const invLocalCH = 1 / localCH
      const localChamberScale = Math.min(cRad, localCH)
      const frontCap = browReach(c, lx, lean, style) - lz
      const hill = sampler.heightAt(worldX(lx, lz), worldZ(lx, lz)) - c.y
      const refHill = referenceHillHeight(c, lx, lz, hill)
      const edgeX = lx - x0 < x1 - lx ? lx - x0 : x1 - lx
      const edge = edgeX < edgeZ ? edgeX : edgeZ
      const edgeSink = 6 * (1 - smoothstep(0, 4.5, edge))
      const shoulderTaper = smoothstep(half * 0.5, maxHalf + wallBase * 0.9, Math.abs(lx))
      const tunnelBelow = Math.hypot(lx, behind) - half
      const chamberX = lx - chamberSkew * cdz
      const cr2 = chamberX * chamberX + cdz2
      const crNorm2 = cr2 * invCRad2
      const chamberBelow = Math.sqrt(cr2) - cRad
      const vaultBelow = smoothMin(tunnelBelow, chamberBelow, 2.0)
      const lx14 = lx * 0.14 + 5, lx55 = lx * 0.55
      const ribWave = !isStratified ? 0.14 * Math.sin(lx * 0.55 + lz * 0.25 + (c.seed & 15)) * (1 - shoulderTaper * 0.5) : 0
      let fi = kBase + i
      for (let j = 0; j < ny; j++, fi += nx) {
        const y = y0 + j * voxel
        const ground = hill - y
        let vault: number
        if (y >= 0) {
          const tV = styledTunnelAbove(style, lx, behind, half, y, archH, archScale, lean)
          const eyC = y * invLocalCH
          const cV = (Math.sqrt(crNorm2 + eyC * eyC) - 1) * localChamberScale
          vault = smoothMin(tV, cV, 2.0)
        } else {
          vault = vaultBelow
        }
        const up = y <= 0 ? 0 : y >= domeH ? 1 : y * invDomeH
        const thick = wallBase + thickSpan * up
        const capOffset = styleCapOffset(style, lx, lz, y, maxHalf, c.poolCenterBack, lean, c.seed, shoulderTaper, rearTaper)
        const slopeCap = refHill + 0.7 + capOffset - y
        const rawCover = smoothMax(smoothMin(thick - vault, slopeCap, 1.35), MIN_ROOF_COVER - vault, 0.75)
        let shell = smoothMin(rawCover, frontCap, 1.0)
        if (back < shell) shell = back
        shell -= edgeSink
        let relief = 0
        if (shell > -JOIN - 1 && vault > -3 && vault < thick + JOIN + 1) {
          const strataBand = isStratified
            ? 0.18 * Math.sin(y * 1.5 + lx * 0.12 + (c.seed & 15)) * (1 - shoulderTaper * 0.5)
            : ribWave
          relief = 0.44 * fbm3(lx14, y * 0.18, lz14, c.seed, 3)
            + 0.11 * noise3(lx55, y * 0.55, lz55, c.seed + 71)
            + strataBand
        }
        const body = smoothMax(ground, shell + relief, JOIN)
        field[fi] = smoothMin(body, vault + 0.62 * relief, 0.9)
      }
    }
  }
  yield
  const net = surfaceNets(field, nx, ny, nz)
  yield

  const count = net.positions.length / 3
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3)
  const vol = new Float32Array(count), skin = new Float32Array(count), light = new Float32Array(count), glow = new Float32Array(count)
  const fill = new Float32Array(count), mouth = new Float32Array(count)
  const grad = { x: 0, y: 0, z: 0 }
  const cellSize = data.cell
  const inv2Cell = 0.5 / cellSize
  let joinGap = -Infinity
  for (let v = 0; v < count; v++) {
    if (v > 0 && v % 1024 === 0) yield
    const v3 = v * 3
    const gx = net.positions[v3], gy = net.positions[v3 + 1], gz = net.positions[v3 + 2]
    const lx = x0 + gx * voxel, lz = z0 + gz * voxel
    let y = y0 + gy * voxel
    const wx = worldX(lx, lz), wz = worldZ(lx, lz)
    const ground = sampler.heightAt(wx, wz)
    const s = hoodField(c, lx, lz, y, ground - c.y, Math.min(lx - x0, x1 - lx, lz - z0), sample)
    fieldGradient(field, nx, ny, nz, gx, gy, gz, grad)
    // Out of the rock, turned from the cave's frame (x across, z downstream) into the world's.
    let nX = -(grad.x * c.dirZ + grad.z * c.dirX), nY = -grad.y, nZ = -(-grad.x * c.dirX + grad.z * c.dirZ)
    let vx = wx, vz = wz
    if (s.skin > 0) {
      // The terrain's own vertex normal here: central differences, as terrain/mesh.ts takes them.
      const dx = (sampler.heightAt(wx + cellSize, wz) - sampler.heightAt(wx - cellSize, wz)) * inv2Cell
      const dz = (sampler.heightAt(wx, wz + cellSize) - sampler.heightAt(wx, wz - cellSize)) * inv2Cell
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz)
      const tnx = -dx * inv, tny = inv, tnz = -dz * inv
      nX += (tnx - nX) * s.skin; nY += (tny - nY) * s.skin; nZ += (tnz - nZ) * s.skin
      const invL = 1 / (Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1)
      nX *= invL; nY *= invL; nZ *= invL
      // Tuck outer spring-hood perimeter inward along the hillside normal on steep banks too (#705).
      const bankTuck = smoothstep(0.65, 1, s.skin) * 0.24
      vx -= tnx * bankTuck
      vz -= tnz * bankTuck
    }
    // The join: snapped onto the heightfield's own surface as the rock becomes the hill, then
    // put just under it, so the hood's edge is in the ground on any slope, a cliff face too.
    const snap = smoothstep(0.85, 1, s.skin)
    y += (ground - c.y - y) * snap - JOIN_SINK * snap
    if (s.skin > 0.999) joinGap = Math.max(joinGap, y + c.y - ground)
    pos[v3] = vx - c.x; pos[v3 + 1] = y + c.y; pos[v3 + 2] = vz - c.z
    nor[v3] = nX; nor[v3 + 1] = nY; nor[v3 + 2] = nZ
    vol[v] = sampleGrid(data, data.volcanic, wx, wz)
    skin[v] = s.skin
    // Inside the vault: darker with depth; hot lava springs get warm magma bounce (+glow),
    // while cold water springs get zero emissive glow (#660) and use natural daylight bounce
    // (`caveFill`, #602) plus mouth horizon sky (`caveMouth`, #644) like regular caverns.
    const inner = s.skin >= 0.999 ? 0 : smoothstep(1.2, 0.2, s.vault) * (1 - s.skin)
    const depth = smoothstep(c.depthFront + 1, -c.poolCenterBack * 0.5, lz)
    const chamberDist = Math.hypot(lx, lz + c.poolCenterBack)
    const inPoolGrotto = smoothstep(c.chamberRadius + 4, c.poolRadius * 0.85, chamberDist)
    const heightFrac = Math.min(1, Math.max(0, y / domeH))
    light[v] = 1 - inner * (0.24 + 0.38 * depth)
    if (c.hot) {
      glow[v] = inner * (0.95 - 0.48 * heightFrac) * (0.45 + 0.55 * Math.max(depth, inPoolGrotto))
    } else {
      const brow = browReach(c, lx, lean, style)
      fill[v] = inner * smoothstep(brow + 0.6, brow - 4.4, lz)
      mouth[v] = inner * smoothstep(brow + 4.6, brow - 1.4, lz)
    }
  }

  // Keep what is hood; the triangles that are only hill are the terrain's to draw.
  const remap = new Int32Array(count).fill(-1)
  const order: number[] = [], kept: number[] = []
  const indices = net.indices
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], d = indices[i + 2]
    if (skin[a] > 0.999 && skin[b] > 0.999 && skin[d] > 0.999) continue
    if (remap[a] < 0) { remap[a] = order.length; order.push(a) }
    kept.push(remap[a])
    if (remap[b] < 0) { remap[b] = order.length; order.push(b) }
    kept.push(remap[b])
    if (remap[d] < 0) { remap[d] = order.length; order.push(d) }
    kept.push(remap[d])
  }
  const take = (src: Float32Array, size: number) => {
    const out = new Float32Array(order.length * size)
    if (size === 1) {
      for (let i = 0; i < order.length; i++) out[i] = src[order[i]]
    } else {
      for (let i = 0; i < order.length; i++) {
        const dst = i * size, srcOff = order[i] * size
        for (let k = 0; k < size; k++) out[dst + k] = src[srcOff + k]
      }
    }
    return out
  }
  const mesh: HoodMesh = {
    positions: take(pos, 3), normals: take(nor, 3), volcanic: take(vol, 1), skin: take(skin, 1),
    light: take(light, 1), glow: take(glow, 1), fill: take(fill, 1), mouth: take(mouth, 1),
    indices: new Uint32Array(kept), joinGap, ms: performance.now() - start,
  }
  for (const a of [mesh.positions, mesh.normals]) {
    for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('spring hood: non-finite vertex')
  }
  return mesh
}
