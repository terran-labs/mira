import { volcanicInk } from './volcanicPalette'
import { stems, FOOT_SINK, stemCircle, krumHalfYaw, flare } from './forestWood'
import { TreeFlex, treeFlex } from './treeFlex'
import { SpringFlora, instanceTilt, shrubShapes } from './springFlora'
import { clearLandChainPatch, landChainKey, landChainPatch, landChainPosition, setLandChainLean, stationaryHistory } from './chainSlots'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { params } from '../../../shared/params'
/**
 * Draws the flora the generator planted (`data.trees`) as instanced low polygon plants.
 *
 * Each species (see SPECIES in forest.ts) has one procedural mesh with
 * vertex colours, instanced thousands of times. Plants are split into a grid of patches,
 * one InstancedMesh per species present in each patch, so the renderer frustum culls most
 * of them and patches beyond the draw distance are hidden. Colour varies a little per
 * plant. Crystal shards glow so they read at night. Nearby large stems have rounded collision primitives.
 *
 * The world wraps: each patch is drawn at whichever image of it is nearest the camera,
 * like the terrain chunks, so forest continues across the seam.
 */
import * as THREE from 'three/webgpu'
import { attribute, vertexColor } from 'three/tsl'
import type { FootLayers } from './material'
import { CANOPY_GREEN, CANOPY_SHARE, LEAF_TINT, useSubsurfaceLighting } from './surfaceLook'
import { rootInGround, usePlantIrradiance, useRoughEnvironment } from './vegBlend'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, TIMBER_GROUPS, groups } from '../../core/physics'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import type { System } from '../../core/Game'
import { SPECIES, SPECIES_COUNT, TREE_STRIDE, forestKindsPlanted, plannedTrees } from './forest'
import { LOG_HEADINGS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG, REDWOOD_STUMP, logHeading } from './forestKinds'
import { ROOT_SKIRT_FRICTION, ROOT_SKIRT_GROUPS, ROOT_SKIRT_SLOPE_TAN, rootSkirtCone } from './timber'
import { redwoodStumpSize } from './redwoods/redwoodStump'
import { GroveFerns, groveFernMaterial } from './groveFerns'
import { groveFernSiteSteps, groveFloor } from './groveFernSites'
import { shadowLight } from '../lowSunShadow'
import { shadowQuality } from '../sky/skyParams'
import { PlantShadowReach, PlantShadows, plantShadowMask, plantShadowReach } from './plantShadows'
import { alpineAscentActive, alpineLandscapeEnabled } from './alpineValley'
import { ALPINE_CROWN_RADIUS } from './alpineCanopy'
import type { TerrainData } from './generate'
import { alpineNeedleAtlas, NEEDLE_BARK_U, needleSprayU, SIERRA_NEEDLE_CUTOFF, sierraNeedleAtlas } from './alpineNeedleAtlas'
import { SceneryCatalog } from './sceneryCatalog'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { SIERRA_CROWN_HEIGHT, SIERRA_WILLOW_RADIUS, sierraBankCover, sierraForestActive, sierraHeadlandWillowHeight } from './forestLayout'
import { sierraBasinFrame, type SierraBasinFrame } from './glacialBasinFrame'
import { isFreshwaterWorld } from './worldTraits'
import { sierraTreeGeometry } from './coniferTreeGeometry'
import { conifersPrepPending, conifersPrepTiming, prefetchConiferPrep, takePreparedAtlas } from './conifers/coniferPrep'
import { riparianKindFor, willowLeanYaw } from './conifers/riparianPlanting'
import { plantedConiferVariant } from './conifers/coniferVariants'
export { riparianKindFor } from './conifers/riparianPlanting'
import { type WarmHidden, ConiferForest, coniferVariantSteps, coniferHandoverBand, coniferImpostorFar, coniferShadowReach, coniferImpostorsReceiveShadow, coniferDeepCrowns, coniferImpostorViews, coniferHeroCount, coniferHeroReach, coniferMidReach, coniferVariant, coniferVariants, type ConiferKind, type PlantedConifer } from './conifers/coniferForest'
import { coniferAtlas, coniferAtlasLevels, replaceAtlasLevels, type AtlasLevels } from './conifers/coniferAtlas'
import { BARK_RELIEF, coniferLeaf, coniferMaterial, trunkFoot } from './conifers/coniferMaterial'
import { willowShrub } from './conifers/broadleafTree'
import { LOOK_DESERT } from './biomeFlora/desertLayout'

/**
 * Needle atlas resolution. 1 (1024 square) everywhere: a 2048 atlas painted in a worker was
 * measured at 6 m on 19 December 2026 and showed no visible gain for 22 MB against 5.5 MB
 * (issue 762), so it is off. Return 2 to bring it back: the worker paints it and it is adopted
 * behind the loading cover (paintConiferAtlas, adoptFinerAtlas).
 */
function coniferAtlasRes(): 1 | 2 {
  return 1
}

/** Patches per side of the world. */
const PATCHES = 8

/** Accumulates indexed triangles with smooth/analytic normals and vertex colours. */
class Builder {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []
  readonly idx: number[] = []

  /**
   * A frustum (or cone when r1 is 0) along the segment a to b, with `seg` sides, coloured
   * c at a and cTop at b. Normals point out from the axis.
   */
  tube(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, seg: number, c: THREE.Color, cTop: THREE.Color, phase = 0): this {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const invLen = 1 / len
    const ax = dx * invLen, ay = dy * invLen, az = dz * invLen
    let ux: number, uy: number, uz: number
    if (Math.abs(ay) < 0.95) {
      ux = az; uy = 0; uz = -ax
    } else {
      ux = 0; uy = -az; uz = ay
    }
    const invU = 1 / Math.sqrt(ux * ux + uy * uy + uz * uz)
    ux *= invU; uy *= invU; uz *= invU
    const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux
    const slope = (r0 - r1) * invLen
    const invNormLen = 1 / Math.sqrt(1 + slope * slope)
    const sax = ax * slope, say = ay * slope, saz = az * slope
    const step = (Math.PI * 2) / seg
    const ar = c.r, ag = c.g, ab = c.b, br = cTop.r, bg = cTop.g, bb = cTop.b
    const pos = this.pos, nor = this.nor, col = this.col, idx = this.idx
    const base = pos.length / 3
    for (let i = 0; i < seg; i++) {
      const t = (i + phase) * step
      const cA = Math.cos(t), sA = Math.sin(t)
      const dX = ux * cA + vx * sA, dY = uy * cA + vy * sA, dZ = uz * cA + vz * sA
      const nX = (dX + sax) * invNormLen, nY = (dY + say) * invNormLen, nZ = (dZ + saz) * invNormLen
      // Bottom ring vertex (base + 2*i) and top ring vertex (base + 2*i + 1)
      pos.push(
        a.x + dX * r0, a.y + dY * r0, a.z + dZ * r0,
        b.x + dX * r1, b.y + dY * r1, b.z + dZ * r1,
      )
      nor.push(nX, nY, nZ, nX, nY, nZ)
      col.push(ar, ag, ab, br, bg, bb)
    }
    for (let i = 0; i < seg; i++) {
      const i1 = i + 1 === seg ? 0 : i + 1
      const botA = base + i * 2, topA = botA + 1
      const botB = base + i1 * 2, topB = botB + 1
      idx.push(botA, botB, topB)
      // A cone's tip quad collapses to one triangle; skip the degenerate half.
      if (r1 !== 0) idx.push(botA, topB, topA)
    }
    return this
  }

  /** One triangle with a single colour and its face normal. */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, col: THREE.Color, colTip = col, alignWinding = false): this {
    const nn = b.clone().sub(a).cross(c.clone().sub(a)).normalize()
    const flip = nn.y < 0
    if (flip) nn.negate()
    const base = this.pos.length / 3
    for (const [p, cc] of [[a, col], [b, colTip], [c, col]] as const) {
      this.pos.push(p.x, p.y, p.z)
      this.nor.push(nn.x, nn.y, nn.z)
      this.col.push(cc.r, cc.g, cc.b)
    }
    if (alignWinding && flip) this.idx.push(base, base + 2, base + 1)
    else this.idx.push(base, base + 1, base + 2)
    return this
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setIndex(this.idx)
    return g
  }
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const C = (hex: number) => new THREE.Color(hex)
const UP = (y0: number, y1: number) => [V(0, y0, 0), V(0, y1, 0)] as const

/** The solid foot round a stem's flare, in unscaled mesh space: a giant redwood's (#1044). */
const feet: Record<number, { height: number; radius: number }> = {
  [SPECIES.redwood]: SceneryCatalog.redwood.foot,
}

/** What draws each species the forest plants by kind (#1044): the species decides, nothing is rolled. */
const PLANTED_KIND: Record<number, ConiferKind | 'sierraPine' | 'redwood' | 'redwoodYoung' | 'redwoodLog' | 'redwoodStump'> = {
  [SPECIES.alpinePine]: 'sierraPine', [SPECIES.aspen]: 'aspen', [SPECIES.cottonwood]: 'cottonwood', [SPECIES.willow]: 'willow',
  [SPECIES.redwood]: 'redwood', [SPECIES.redwoodYoung]: 'redwoodYoung', [SPECIES.redwoodLog]: 'redwoodLog', [SPECIES.redwoodStump]: 'redwoodStump',
}

/**
 * How a vehicle meets a planted species at a scale (issue 533): a solid post at its stem, a
 * spring that bends it and pushes back (SpringFlora, with world.scenerySpringPhysics on), or
 * nothing. The one rule `rebuild` plants colliders and springs by.
 */
export function treeContact(species: number, scale: number, springs: boolean): 'solid' | 'spring' | 'none' {
  if (springs && (species === SPECIES.bush || (species === SPECIES.cactus && scale < 1))) return 'spring'
  // A fallen log has no stem: a capsule lies along it (syncColliders). An old stump is a cylinder.
  return stems[species] || species === SPECIES.redwoodLog || species === SPECIES.redwoodStump ? 'solid' : 'none'
}

// Standalone queries (no Trees renderer) still need a crown. Live worlds pass
// the measured height of the exact variant, including legacy bank substitutions.
const patchTops = new Map<number, number>()
function unitTop(species: number, scale: number, hash: number, altitude: number, sierra: boolean): number {
  if (sierra || PLANTED_KIND[species]) {
    const kind = PLANTED_KIND[species] ?? standKind(species)
    const variant = plantedConiferVariant(kind, scale, hash >>> 20, altitude)
    return coniferVariants(!!coniferDeepCrowns.value)[variant].top
  }
  let top = patchTops.get(species)
  if (top === undefined) {
    const g = GEOMETRY[species]()
    g.computeBoundingBox()
    patchTops.set(species, top = g.boundingBox!.max.y)
    g.dispose()
  }
  return top
}

function standKind(species: number): ConiferKind {
  return species === SPECIES.alpineKrum ? 'krum' : species === SPECIES.alpineHemlock ? 'pine' : species === SPECIES.broadleaf ? 'alder' : 'fir'
}

/** One piece of the solid wood. Leaves beyond the central leader stay soft. */
export interface TreeSolid {
  shape: 'capsule' | 'cylinder' | 'cone' | 'ball'
  /** Its centre. */
  x: number; y: number; z: number
  /** A capsule's unit axis. A cylinder stands upright. */
  ax: number; ay: number; az: number
  /** Half a cylinder's height, or half a capsule's length between the centres of its round ends. */
  half: number
  radius: number
  /** Drivable flared root-skirt ramp (#2092): uses low-friction terrain groups so wheels climb it cleanly. */
  ramp?: boolean
}
export const blankSolid = (): TreeSolid => ({ shape: 'ball', x: 0, y: 0, z: 0, ax: 0, ay: 1, az: 0, half: 0, radius: 0, ramp: false })
const SOLIDS = [blankSolid(), blankSolid(), blankSolid()]
function setSolid(o: TreeSolid, shape: TreeSolid['shape'], x: number, y: number, z: number, ax: number, ay: number, az: number, half: number, radius: number, ramp = false): void {
  o.shape = shape; o.x = x; o.y = y; o.z = z; o.ax = ax; o.ay = ay; o.az = az; o.half = half; o.radius = radius; o.ramp = ramp
}

/**
 * The solids tree `i` puts in the world with its foot at (x, z): the one description its colliders
 * are made from (`Trees.syncColliders`) and a saved spot is checked against (treeClearance.ts), so
 * the two cannot drift apart. Written into `out`; returns how many, 0 for a plant with no stem.
 * Whether a species is solid at all (a bush on a springy world is not) is `treeContact`'s to say.
 */
export function treeSolidsOf(
  data: Pick<TerrainData, 'trees' | 'treeOriginalSlots' | 'seed'>, i: number, x: number, z: number, sierraWorld: boolean,
  out: TreeSolid[] = SOLIDS, drawnTop?: number,
): number {
  const { trees, treeOriginalSlots, seed } = data
  out[0] ??= blankSolid()
  out[1] ??= blankSolid()
  const k = i * TREE_STRIDE, species = trees[k + 4], scale = trees[k + 3], ground = trees[k + 1]
  if (species === SPECIES.redwoodStump) {
    // An old stump: the upright cylinder its model is grown inside, from a metre under the ground.
    const size = redwoodStumpSize(REDWOOD_STUMP.seed), top = size.height * scale
    setSolid(out[0], 'cylinder', x, ground - REDWOOD_STUMP.sink * scale + (top - 1) * 0.5, z, 0, 1, 0, (top + 1) * 0.5, size.radius * scale)
    return 1
  }
  if (species === SPECIES.redwoodLog) {
    // A fallen log: a capsule lying along it from behind its root plate to its broken end, and a
    // ball for the root plate. Level, as it is drawn (forest.ts lays it on level ground).
    const dir = LOG_HEADINGS[logHeading(trees[k], trees[k + 2], seed)]
    const y = ground + (REDWOOD_LOG.axisY - REDWOOD_LOG.sink) * scale
    const from = REDWOOD_LOG.rootAt * scale, to = REDWOOD_LOG.half * scale, mid = (from + to) * 0.5, radius = REDWOOD_LOG.radius * scale
    setSolid(out[0], 'capsule', x + dir[0] * mid, y, z + dir[1] * mid, dir[0], 0, dir[1], (to - from) * 0.5 - radius, radius)
    setSolid(out[1], 'ball', x + dir[0] * from, y + 0.3 * scale, z + dir[1] * from, 0, 1, 0, 0, REDWOOD_LOG.rootRadius * scale)
    return 2
  }
  const stem = stems[species]
  if (!stem) return 0
  // The same bark and lean the driver sees at bumper height, with vertical sides.
  const hash = hash2(treeOriginalSlots?.[i] ?? i, 7, seed)
  const { x: dx, z: dz, radius, girth } = stemCircle(species, scale, hash, sierraWorld)
  const sink = FOOT_SINK[species]
  const height = species === SPECIES.cactus || species === SPECIES.snag ? stem.height
    : drawnTop || unitTop(species, scale, hash, ground, sierraWorld)
  const top = (height - sink) * scale
  // A small tree must still present a vertical wall at bonnet height. Start
  // the taper inside the post's footprint, without an overhanging shelf.
  const join = Math.min(top, Math.max(1.55, (stem.height - sink) * scale))
  const foot = feet[species]
  let count = 1
  if (foot) {
    // Flared giant redwood root skirt (#2092): replace the sheer vertical foot wall with a
    // smooth conical ramp matching the buttress flare (`REDWOOD_FLARE_RADIUS * girth`) plus soil
    // apron, buried underground for zero snagging lip, merging into the upright stem above bumper height.
    const skirtRadius = (REDWOOD_FLARE_RADIUS + 0.35) * girth
    const skirtJoin = Math.min(join - 0.1, Math.max(1.25, (skirtRadius - radius) * ROOT_SKIRT_SLOPE_TAN))
    setSolid(out[0], 'cylinder', x + dx, ground + (skirtJoin + join) * 0.5, z + dz, 0, 1, 0, (join - skirtJoin) * 0.5, radius)
    const cone = rootSkirtCone(x, ground, z, skirtRadius)
    setSolid(out[count++], 'cone', cone.x, cone.y, cone.z, 0, 1, 0, cone.half, cone.radius, true)
  } else {
    setSolid(out[0], 'cylinder', x + dx, ground + (join - 1) / 2, z + dz, 0, 1, 0, (join + 1) / 2, radius)
  }
  if (top > join) {
    const crown = out[count] ??= blankSolid()
    count++
    setSolid(crown, 'cone', x + dx, ground + (join + top) / 2, z + dz, 0, 1, 0, (top - join) / 2, radius)
  }
  return count
}

const capsuleAxis = new THREE.Vector3()
const capsuleUp = new THREE.Vector3(0, 1, 0)
const capsuleQuat = new THREE.Quaternion()
export function treeCollider(solid: Readonly<TreeSolid>, standing: boolean): RAPIER.ColliderDesc {
  const shape = solid.shape === 'capsule'
    ? RAPIER.ColliderDesc.capsule(solid.half, solid.radius)
      .setRotation(capsuleQuat.setFromUnitVectors(capsuleUp, capsuleAxis.set(solid.ax, solid.ay, solid.az)))
    : solid.shape === 'cone' ? RAPIER.ColliderDesc.cone(solid.half, solid.radius)
    : solid.shape === 'cylinder' ? RAPIER.ColliderDesc.cylinder(solid.half, solid.radius) : RAPIER.ColliderDesc.ball(solid.radius)
  if (solid.ramp) {
    return shape.setTranslation(solid.x, solid.y, solid.z).setFriction(ROOT_SKIRT_FRICTION).setRestitution(0).setCollisionGroups(ROOT_SKIRT_GROUPS)
  }
  return shape.setTranslation(solid.x, solid.y, solid.z).setFriction(standing ? 0.05 : 0.25).setCollisionGroups(standing ? TIMBER_GROUPS : groups(GROUP_TERRAIN, GROUP_ALL))
}

/** The farthest any part of a tree's solid lies from its foot, metres at scale 1: a fallen log's root plate. */
const SOLID_REACH = Math.max(REDWOOD_LOG.half, REDWOOD_LOG.rootRadius - REDWOOD_LOG.rootAt)

/**
 * Every solid a tree within `reach` of (x, z) puts in the world, read from `data.trees` (no list
 * is kept). `visit` gets one shared object: read it before returning. Each solid is given at its
 * nearest wrapped image. A linear pass over the trees, so for a saved spot at entry, not per frame.
 */
export function forEachTreeSolidNear(
  data: Pick<TerrainData, 'trees' | 'treeOriginalSlots' | 'seed' | 'size' | 'settings'>, springs: boolean,
  x: number, z: number, reach: number, visit: (solid: Readonly<TreeSolid>) => void, tops?: Float32Array,
): void {
  const { trees, size } = data, half = size * 0.5, sierraWorld = sierraForestActive(data)
  for (let i = 0, k = 0; k < trees.length; i++, k += TREE_STRIDE) {
    const scale = trees[k + 3]
    if (treeContact(trees[k + 4], scale, springs) !== 'solid') continue
    let dx = trees[k] - x, dz = trees[k + 2] - z
    if (dx > half || dx < -half) dx -= size * Math.round(dx / size)
    if (dz > half || dz < -half) dz -= size * Math.round(dz / size)
    const far = reach + SOLID_REACH * Math.max(1, scale)
    if (dx * dx + dz * dz > far * far) continue
    const count = treeSolidsOf(data, i, x + dx, z + dz, sierraWorld, SOLIDS, tops?.[i])
    for (let s = 0; s < count; s++) visit(SOLIDS[s])
  }
}

/** A species' drawn shape at unit scale, for tests that measure it. */
export function treeShape(species: number, canopy?: 'near' | 'far', sierra = false, glacial = false): THREE.BufferGeometry {
  // A species the forest plants by kind (#1044) is drawn per tree by the stand renderer, never as
  // a patch: its shape is its grown variant's.
  const planted = PLANTED_KIND[species]
  if (planted) return coniferVariants()[plantedConiferVariant(planted, 1, 0)].base
  if (sierra && canopy) {
    const form = species === SPECIES.alpineKrum ? 'krum' : species === SPECIES.alpineFir || species === SPECIES.conifer ? 'fir' : 'hemlock'
    return sierraTreeGeometry(stems[species], form, species, canopy === 'near', glacial)
  }
  return canopy ? alpineConifer(species, canopy === 'near') : GEOMETRY[species]()
}

/** Select the draw style without translating the saved species or its collision shape. */
export function treeUsesCanopy(data: Pick<TerrainData, 'settings'>, species: number): boolean {
  return species >= SPECIES.alpineFir
    || (alpineLandscapeEnabled(data) && (species === SPECIES.conifer || species === SPECIES.broadleaf))
}

/** Species that are stone, not plants: the owner's rule on vegetation (issue 533) is not theirs. */
export const TREE_MINERALS: readonly number[] = [SPECIES.crystal]

/** What a tree can be planted in, on every world this system plants (#1067). */
const TREE_GROUND: FootLayers = { alpine: true, badlands: true, shore: true }

/** Continuous fluted root flare. Analytic slope keeps lighting continuous across rings. */
function rooted(species: number, bark: THREE.Color, crown = bark): Builder {
  const b = new Builder()
  const { height, radius, tip, lean } = stems[species]
  const invHeight = 1 / height
  const drBase = (tip - radius) * invHeight
  const leanSlope = lean * invHeight
  const rings = [-0.5, 0, 0.28, 0.65, 1.2, height]
  const br = bark.r, bg = bark.g, bb = bark.b
  const cr = crown.r, cg = crown.g, cb = crown.b
  const pos = b.pos, nor = b.nor, col = b.col, idx = b.idx
  function vertex(y: number, side: number, expY: number) {
    const a = side * (Math.PI / 6)
    const ca = Math.cos(a), sa = Math.sin(a)
    const root = flare(radius, Math.cos(3 * a), expY)
    const r = radius + (tip - radius) * y * invHeight + root
    const dr = drBase - 2 * root
    const da = -radius * 0.65 * 1.35 * Math.sin(3 * a) * expY
    const invR = 1 / r
    const nx = ca + sa * da * invR
    const ny = -dr - leanSlope * nx
    const nz = sa - ca * da * invR
    const invN = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    pos.push(leanSlope * y + r * ca, y, r * sa)
    nor.push(nx * invN, ny * invN, nz * invN)
    const tCrown = y > 0 ? y * invHeight : 0
    // Bark all the way down: the ground's colour at the foot is the shader's (rootInGround, #1067).
    col.push(br + (cr - br) * tCrown, bg + (cg - bg) * tCrown, bb + (cb - bb) * tCrown)
  }
  const base = pos.length / 3
  for (let row = 0; row < rings.length; row++) {
    const y = rings[row]
    const expY = Math.exp(-y * 2)
    for (let i = 0; i < 12; i++) vertex(y, i, expY)
  }
  for (let row = 1; row < rings.length; row++) {
    const rLo = base + (row - 1) * 12
    const rHi = base + row * 12
    for (let i = 0; i < 12; i++) {
      const i1 = i === 11 ? 0 : i + 1
      idx.push(rLo + i, rHi + i, rHi + i1, rLo + i, rHi + i1, rLo + i1)
    }
  }
  return b
}

/** A conifer about 11 m tall: a trunk and three stacked cones. */
function conifer(): THREE.BufferGeometry {
  const bark = C(0x4a3524), low = C(0x1f4a2a), high = C(0x3f7a3c)
  return rooted(SPECIES.conifer, bark)
    .tube(...UP(1.8, 6.0), 2.9, 0.5, 6, low, high)
    .tube(...UP(4.6, 8.6), 2.2, 0.35, 6, low, high)
    .tube(...UP(7.4, 11.2), 1.5, 0, 6, low, high)
    .build()
}

/** Asymmetric whorls of overlapping boughs. The silhouette comes from the same folded
 * fans at both distances, with smaller sprays and inner wood resolved up close. */
function alpineConifer(species: number, near: boolean): THREE.BufferGeometry {
  const fir = species === SPECIES.alpineFir || species === SPECIES.conifer
  const stunted = species === SPECIES.alpineKrum
  const legacyCrown = species === SPECIES.conifer ? 2.9 : species === SPECIES.broadleaf ? 3.3 : 0
  const height = legacyCrown ? (fir ? 11.2 : 8.2) : stunted ? 7.6 : fir ? 15.8 : 13.8
  const spread = legacyCrown || (stunted ? 3.8 : fir ? 4.45 : 4.65)
  const bend = stunted ? 1.9 : fir ? 0.48 : 0.98
  const stem = stems[species]
  const bark = C(fir ? 0x594938 : 0x55453b)
  const shade = C(stunted ? 0x30472e : 0x25412c)
  const needles = C(fir ? 0x4e6b43 : 0x52664a)
  const tree = near ? rooted(species, bark) : new Builder()
    .tube(V(-stem.lean * 0.12, -0.5, 0), V(0, 0.55, 0), stem.radius * 1.56, stem.radius, 6, bark, bark)
    .tube(V(0, 0.55, 0), V(stem.lean, stem.height, 0), stem.radius, stem.tip, 6, bark, bark)
  const crownStart = tree.pos.length
  const sprayStarts: number[] | undefined = near ? [] : undefined
  const roll = (i: number, salt: number) => (hash2(i, salt, species * 1193) & 65535) / 65535
  const axis = (t: number) => V(stem.lean + bend * t ** 2, stem.height + (height - stem.height) * t, 0.45 * t ** 3)
  tree.tube(axis(0), axis(0.59), stem.tip, stem.tip * 0.47, near ? 8 : 5, bark, bark)
  tree.tube(axis(0.59), axis(1), stem.tip * 0.47, 0, near ? 7 : 5, bark, bark)

  function spray(start: THREE.Vector3, end: THREE.Vector3, width: number, pitch: number, tint: THREE.Color) {
    const d = end.clone().sub(start)
    const cross = V(-d.z, pitch * Math.hypot(d.x, d.z), d.x).normalize().multiplyScalar(width)
    const shoulder = start.clone().lerp(end, 0.42)
    const top = shoulder.clone().add(V(0, width * 0.25, 0))
    const left = shoulder.clone().add(cross), right = shoulder.clone().sub(cross)
    sprayStarts?.push(tree.pos.length / 3)
    tree.tri(start, top, left, shade, tint, true)
    tree.tri(start, right, top, shade, tint, true)
    tree.tri(left, top, end, tint, tint, true)
    tree.tri(top, right, end, tint, tint, true)
  }

  const whorls = stunted ? 4 : 5
  for (let layer = 0; layer < whorls; layer++) {
    const along = layer / (whorls - 1)
    const around = stunted && layer >= 2 ? 2 : 3
    for (let limb = 0; limb < around; limb++) {
      const i = layer * 3 + limb
      const t = 0.045 + 0.80 * along + (roll(i, 1) - 0.5) * 0.078
      const angle = layer * 2.39996 + limb * Math.PI * 2 / around + (roll(i, 2) - 0.5) * 0.70
      const dx = Math.cos(angle), dz = Math.sin(angle)
      const bias = stunted ? 0.83 + 0.30 * dx : 0.93 + 0.11 * dx
      const reach = spread * (1 - t) ** 0.72 * bias * (0.82 + 0.22 * roll(i, 3))
      const depth = reach * (0.23 + 0.19 * roll(i, 4))
      const base = axis(t)
      const elbow = base.clone().add(V(dx * reach * 0.54, depth * 0.13, dz * reach * 0.54))
      const tip = base.clone().add(V(dx * reach, depth * 0.22, dz * reach))
      const side = limb % 2 ? 1 : -1
      const pitch = (roll(i, 5) - 0.5) * 0.60
      if (near) {
        const rootWidth = 0.11 * (1 - 0.75 * t)
        tree.tube(base, elbow, rootWidth, rootWidth * 0.45, 4, bark, bark)
      }

      const tint = shade.clone().lerp(needles, 0.56 + 0.44 * roll(i, 6))
      spray(base, tip, reach * 0.41, pitch + side * 0.54, tint)
      // A pendant fan crosses the first and descends into the gap above the next whorl.
      const hanging = base.clone().lerp(elbow, 0.19)
      const skirt = base.clone().lerp(tip, 0.87).add(V(-dz * side * reach * 0.19, -depth, dx * side * reach * 0.19))
      spray(hanging, skirt, reach * 0.42, pitch - side * 1.42, shade.clone().lerp(tint, 0.68))

      if (near) for (let fork = 0; fork < 3; fork++) {
        const sign = fork % 2 ? -side : side
        const split = base.clone().lerp(tip, 0.23 + fork * 0.20)
        const angleOff = angle + sign * (0.52 + 0.43 * roll(i, 9 + fork))
        const extension = reach * (0.40 - fork * 0.064)
        const end = split.clone().add(V(Math.cos(angleOff) * extension, -depth * (0.56 + 0.23 * fork), Math.sin(angleOff) * extension))
        spray(split, end, extension * 0.42, sign * 1.08, tint)
      }
    }
  }

  // The tip grows out of the upper whorl. Short overlapping sprays fill in the leader.
  const tip = axis(1)
  const leaderSprays = near ? 3 : 2
  for (let i = 0; i < leaderSprays; i++) {
    const a = i * Math.PI * 2 / 3 + 0.4
    const base = axis(0.81 + i * 0.025)
    const end = tip.clone().add(V(Math.cos(a) * spread * 0.10, -0.045 * height, Math.sin(a) * spread * 0.10))
    spray(base, end, spread * 0.13, i === 0 ? 0.46 : -0.96, needles)
  }

  // Legacy slots retain their original crown radius. The purpose-built trees stay
  // inside their placement clearance even after the renderer's widest girth.
  const crownRadius = legacyCrown || ALPINE_CROWN_RADIUS / 1.15
  for (let at = crownStart; at < tree.pos.length; at += 3) {
    const radius = Math.hypot(tree.pos[at], tree.pos[at + 2])
    if (radius <= crownRadius) continue
    tree.pos[at] *= crownRadius / radius
    tree.pos[at + 2] *= crownRadius / radius
  }
  const geometry = tree.build()
  if (sprayStarts) {
    const uv = new Float32Array(geometry.getAttribute('position').count * 2)
    for (let at = 0; at < uv.length; at += 2) {
      uv[at] = NEEDLE_BARK_U
      uv[at + 1] = 0.5
    }
    const root = needleSprayU(0), middle = needleSprayU(0.42), tip = needleSprayU(1)
    const sprayUV = [
      root, 0.5, middle, 0.5, middle, 0.04,
      root, 0.5, middle, 0.96, middle, 0.5,
      middle, 0.04, middle, 0.5, tip, 0.5,
      middle, 0.5, middle, 0.96, tip, 0.5,
    ]
    for (const vertex of sprayStarts) uv.set(sprayUV, vertex * 2)
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  }
  return geometry
}

/** A rounder broadleaf tree about 8 m tall: a trunk and a lumpy crown. */
function broadleaf(): THREE.BufferGeometry {
  const bark = C(0x5a4030), low = C(0x3d6b28), mid = C(0x5e8f34), high = C(0x7aa844)
  return rooted(SPECIES.broadleaf, bark)
    .tube(...UP(2.6, 4.6), 1.4, 3.3, 6, low, mid)
    .tube(...UP(4.6, 6.6), 3.3, 2.6, 6, mid, mid, 0.5)
    .tube(...UP(6.6, 8.2), 2.6, 0, 6, mid, high, 0.5)
    .build()
}

/** A low bush about 1.5 m tall. 15 triangles. */
function bush(): THREE.BufferGeometry {
  const low = C(0x35552a), high = C(0x5f7f3a)
  return new Builder()
    .tube(...UP(-0.2, 0.7), 1.0, 1.25, 5, low, low)
    .tube(...UP(0.7, 1.5), 1.25, 0, 5, low, high)
    .build()
}

/** A saguaro-like cactus about 5.5 m tall with two arms. */
function cactus(): THREE.BufferGeometry {
  const base = C(0x3f6a33), top = C(0x6a9a48)
  return rooted(SPECIES.cactus, base, top)
    .tube(V(0, 4.8, 0), V(0, 5.4, 0), 0.36, 0, 12, top, top)
    // Right arm: an elbow out, then up.
    .tube(V(0, 1.9, 0), V(1.05, 2.15, 0), 0.26, 0.24, 4, base, base)
    .tube(V(1.05, 2.0, 0), V(1.05, 3.7, 0), 0.24, 0.2, 4, base, top)
    // Left arm, higher and shorter.
    .tube(V(0, 2.8, 0), V(-0.85, 3.0, 0.2), 0.22, 0.2, 4, base, base)
    .tube(V(-0.85, 2.85, 0.2), V(-0.85, 4.1, 0.2), 0.2, 0.16, 4, base, top)
    .build()
}

/** A palm about 9 m tall: a leaning trunk and seven drooping fronds. */
function palm(): THREE.BufferGeometry {
  const bark = C(0x7a5a3a), barkTop = C(0x9a7a52), leaf = C(0x3f7a2a), leafTip = C(0x8fae3e)
  const b = rooted(SPECIES.palm, bark, barkTop)
  const crown = V(2.1, 8.6, 0)
  const FRONDS = 7
  for (let i = 0; i < FRONDS; i++) {
    const a = (i / FRONDS) * Math.PI * 2 + 0.3
    const dx = Math.cos(a), dz = Math.sin(a)
    // Each frond rises a little, then droops: two triangles, a broad base and a tip.
    const mid = crown.clone().add(V(dx * 2.4, 0.5, dz * 2.4))
    const tip = crown.clone().add(V(dx * 4.4, -1.4, dz * 4.4))
    const w = V(-dz * 0.7, 0, dx * 0.7)
    b.tri(crown, mid.clone().add(w), mid.clone().sub(w), leaf, leaf)
    b.tri(mid.clone().add(w), tip, mid.clone().sub(w), leaf, leafTip)
  }
  return b.build()
}

/** A charred dead trunk about 6 m tall with two broken branches. */
function snag(): THREE.BufferGeometry {
  const char = C(volcanicInk.coal), ash = C(volcanicInk.bark)
  return rooted(SPECIES.snag, char, ash)
    .tube(V(0, 3.0, 0), V(1.5, 4.4, 0.3), 0.18, 0.05, 4, char, ash)
    .tube(V(0, 4.2, 0), V(-1.1, 5.3, -0.6), 0.14, 0.04, 4, char, ash)
    .build()
}

/** A cluster of three crystal shards about 2.6 m tall. 45 triangles. */
function crystal(): THREE.BufferGeometry {
  const deep = C(0x0f5a5c), bright = C(0x7ff8ee)
  const b = new Builder()
  const shard = (base: THREE.Vector3, top: THREE.Vector3, r: number) => {
    const neck = base.clone().lerp(top, 0.72)
    b.tube(base, neck, r, r * 0.9, 4, deep, bright)
    b.tube(neck, top, r * 0.9, 0, 4, bright, bright)
  }
  shard(V(0, -0.3, 0), V(0.15, 2.6, 0.1), 0.42)
  shard(V(0.5, -0.3, 0.2), V(1.3, 1.6, 0.6), 0.3)
  shard(V(-0.4, -0.3, -0.1), V(-1.0, 1.3, -0.7), 0.26)
  return b.build()
}

const GEOMETRY: Record<number, () => THREE.BufferGeometry> = {
  [SPECIES.conifer]: conifer,
  [SPECIES.alpineFir]: () => alpineConifer(SPECIES.alpineFir, true),
  [SPECIES.alpineHemlock]: () => alpineConifer(SPECIES.alpineHemlock, true),
  [SPECIES.alpineKrum]: () => alpineConifer(SPECIES.alpineKrum, true),
  [SPECIES.broadleaf]: broadleaf,
  [SPECIES.bush]: bush,
  [SPECIES.cactus]: cactus,
  [SPECIES.palm]: palm,
  [SPECIES.snag]: snag,
  [SPECIES.crystal]: crystal,
}

/** Whether a world was made with redwoods, or with what a grove leaves behind, as it was planted (#1044). */
function madeWithRedwoods(data: Pick<TerrainData, 'trees' | 'treePlan'>): boolean {
  const plan = plannedTrees(data)
  for (let i = 4; i < plan.length; i += TREE_STRIDE) {
    if (plan[i] === SPECIES.redwood || plan[i] === SPECIES.redwoodYoung || plan[i] === SPECIES.redwoodLog || plan[i] === SPECIES.redwoodStump) return true
  }
  return false
}


interface CanopyPatch {
  mesh: THREE.InstancedMesh
  near: THREE.BufferGeometry
  far: THREE.BufferGeometry
  extraTriangles: number
  distance2: number
}

const nearestCanopyPatch = (a: CanopyPatch, b: CanopyPatch) => a.distance2 - b.distance2

/** Whole to 50, 74 and 98 m at the three shadow levels, as the drawn patches' shadows were. */
const PATCH_SHADOWS = new PlantShadowReach(() => 26 + 24 * shadowQuality.value)

export class Trees implements System {
  private readonly group = new THREE.Group()
  /** Shadows of the canopy and bank willow patches; the per-tree conifers keep their own path. */
  private readonly shadows = new PlantShadows(this.group, PATCH_SHADOWS)
  private readonly shadowKinds = new Map<number, number>()
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide })
  /** Crystals glow teal so they read against the lava at night. */
  private readonly glow = new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: 0.35, metalness: 0, emissive: new THREE.Color(0x19d6c6), emissiveIntensity: 1.6,
  })
  private springs?: SpringFlora
  /** Each springy species' chain, cut once from its drawn shape (issue 710). */
  private readonly chains = new Map<number, ChainShape>()
  private readonly chainPatches: number[] = []
  private readonly capsules = new Map<number, { pieces: RAPIER.Collider[]; wx: number; wz: number }>()
  private readonly solids = [blankSolid(), blankSolid(), blankSolid()]
  /** Mesh-space tops shared by collision streaming and saved-pose clearance. */
  tops = new Float32Array(0)
  private lastX = Infinity
  private lastZ = Infinity
  private patches: THREE.InstancedMesh[] = []
  private patchCX = new Float64Array(0)
  private patchCY = new Float64Array(0)
  private patchCZ = new Float64Array(0)
  private patchR = new Float64Array(0)
  private patchOx = new Float64Array(0)
  private patchOz = new Float64Array(0)
  private patchHorizBase: number[] = []
  private patchTopAngleR = 0
  private patchMaxD2: number[] = []
  private patchMaxD2DrawDist = -1
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()
  private readonly lastCamMat = new Float64Array(16)
  private lastProj0 = NaN
  private needleMaterial?: THREE.MeshStandardNodeMaterial
  private canopyWarmMeshes?: [THREE.InstancedMesh, THREE.InstancedMesh]
  private shrubWarmMesh?: THREE.InstancedMesh
  private canopyView?: {
    box: THREE.Box3
    nearby: CanopyPatch[]
    patches: WeakMap<THREE.InstancedMesh, CanopyPatch>
  }
  private lastForestReach = -1
  private readonly lastForestLight = new THREE.Vector3()
  private lastCanopyDetail = -1
  private lastCanopyMobile = false
  private lastImpostorShadows = true
  private lastCamQx = NaN
  private lastCamQy = NaN
  private lastCamQz = NaN
  private lastCamQw = NaN
  private cullDirty = true
  private lastUpdCamX = NaN
  private lastUpdCamY = NaN
  private lastUpdCamZ = NaN
  private lastUpdHx = NaN
  private lastUpdHz = NaN
  private lastUpdHR = NaN
  private lastUpdEyeDist = NaN
  private lastUpdDrawDist = NaN
  /** Spatial 8x8 index of tree slots that carry a solid stem collider, for O(local) syncColliders. */
  private stemBuckets: Int32Array[] = []
  private drawDistance = 1600
  /** Alpine conifers drawn per tree with hero, mid and impostor levels (issue 762). */
  private conifers?: ConiferForest
  private coniferSlots: readonly number[] = []
  private readonly flex = new TreeFlex()
  /** Large ferns on a redwood grove's floor (#1044); only on a world with redwoods. */
  private ferns?: GroveFerns
  private fernMaterial?: THREE.MeshStandardNodeMaterial
  private coniferAtlasTexture?: THREE.DataTexture
  /** Borrowed by the living hollow. The forest owns the paint and its updates. */
  groveAtlas() { return this.coniferAtlasTexture ??= this.paintConiferAtlas() }
  private atlasWorker?: Worker
  private finerAtlas?: AtlasLevels
  private coniferMaterial?: THREE.MeshStandardNodeMaterial
  private shrubMaterial?: THREE.MeshStandardNodeMaterial
  private renderer?: () => THREE.WebGPURenderer | undefined
  /** The far conifers were baked between the frames of a crossing: the preparation that follows it there leaves them as they are. */
  private bakedInPieces = false
  private inView: () => boolean = () => false
  private warmHidden?: WarmHidden
  /** The far conifers' pictures being painted in view, a kind a frame (paintConifers). */
  private painting?: Generator<void, void>
  private disposed = false
  /** Plants currently planted. */
  count = 0

  constructor(private readonly scene: THREE.Scene, private readonly sampler: HeightSampler, private readonly camera: THREE.Camera, private readonly world: RAPIER.World,
    /** The caller runs `rebuildSteps()` itself, a piece at a time. */
    deferBuild = false) {
    // Canopies glow with the sun behind them (issue 430, surfaceLook.ts). A vertex is foliage by how
    // much greener than red it is, so bark and charred wood stay opaque. Nothing with terrain.subsurfaceLook off.
    const leaf = vertexColor()
    useSubsurfaceLighting(this.material, leaf.g.sub(leaf.r).mul(CANOPY_GREEN).clamp().mul(CANOPY_SHARE), LEAF_TINT, false)
    useRoughEnvironment(this.material)
    this.group.name = 'trees'
    this.material.name = 'trees'
    this.material.userData.foliage = true
    this.glow.name = 'tree-crystals'
    if (resolvedQualityProfile() === 'mobile') {
      this.material.userData.leanFog = 'fx'
      this.glow.userData.leanFog = 'fx'
    }
    this.group.matrixAutoUpdate = false
    this.group.matrixWorldAutoUpdate = false
    // Bushes and small cacti bend on their springs (issue 710): only meshes with a chain patch look
    // their instances up; every other tree is placed as before and keeps its temporal history.
    this.material.positionNode = landChainPosition()
    rootInGround(this.material, { layers: TREE_GROUND })
    Object.assign(this.material, { stationaryPositionHistory: stationaryHistory() })
    applyCurve(this.material, 'instance')
    applyCurve(this.glow, 'instance')
    scene.add(this.group)
    if (!deferBuild) this.rebuild()
  }

  /** Hide patches further than this from the camera. */
  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private geometryFor(species: number, canopy?: 'near' | 'far', sierra = false, glacial = false): THREE.BufferGeometry {
    const glacialWillow = glacial && species === SPECIES.bush
    const tier = canopy === 'near' ? 1 : canopy === 'far' ? 2 : 0
    const variant = glacial && sierra ? 6 : sierra ? 3 : 0
    const key = (variant + tier) * SPECIES_COUNT + species
    let g = this.geometries.get(key)
    if (!g) {
      // Alpine bank willows are generated leafy shrubs (broadleafTree.ts), not folded blades.
      g = sierra && species === SPECIES.bush && !canopy
        ? willowShrub(1, SIERRA_CROWN_HEIGHT.willow + FOOT_SINK[SPECIES.bush], SIERRA_WILLOW_RADIUS / 1.15)
        : treeShape(species, canopy, sierra, glacial)
      this.geometries.set(key, g)
    }
    return g
  }

  private prepareCanopyMaterial(near: THREE.BufferGeometry, far: THREE.BufferGeometry, sierra: boolean, glacial: boolean): void {
    if (!this.needleMaterial) {
      const material = new THREE.MeshStandardNodeMaterial({
        vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide,
        map: sierra ? sierraNeedleAtlas(glacial) : null,
        alphaMap: sierra ? null : alpineNeedleAtlas(), alphaTest: sierra ? SIERRA_NEEDLE_CUTOFF : 0.42,
      })
      material.name = sierra ? 'Sierra needle shoots' : 'Alpine close needles'
      material.userData.foliage = true
      const leaf = vertexColor()
      useSubsurfaceLighting(material, leaf.g.sub(leaf.r).mul(CANOPY_GREEN).clamp().mul(CANOPY_SHARE), LEAF_TINT, false)
      useRoughEnvironment(material)
      if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
      material.positionNode = landChainPosition()
      rootInGround(material, { layers: TREE_GROUND })
      material.maskShadowNode = plantShadowMask(PATCH_SHADOWS)
      Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(material, 'instance')
      this.needleMaterial = material
      this.canopyWarmMeshes = [new THREE.InstancedMesh(near, material, 1), new THREE.InstancedMesh(far, sierra ? material : this.material, 1)]
      for (const mesh of this.canopyWarmMeshes) {
        mesh.name = 'Alpine canopy warmup'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = mesh.receiveShadow = true
        mesh.scale.setScalar(0.001)
        mesh.setColorAt(0, C(0xffffff))
        this.group.add(mesh)
      }
    }
  }

  /**
   * The renderer the far conifers' impostors are baked with, behind the loading cover, and whether the
   * player can see the world: a forest that comes to stand then is baked in view, a kind a frame, and `warm`
   * has the shaders of its far draw built before it is shown.
   */
  setRenderer(renderer: () => THREE.WebGPURenderer | undefined, inView: () => boolean = () => false, warm?: WarmHidden): void {
    this.renderer = renderer
    this.inView = inView
    this.warmHidden = warm
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.conifers) yield* this.conifers.warmMeshes(this.camera)
    yield* this.shadows.warm(this.camera)
    if (this.ferns) yield* this.ferns.warmMeshes(this.camera)
    if (this.shrubMaterial) {
      if (!this.shrubWarmMesh) {
        const shrubPatch = this.patches.find(mesh => mesh.material === this.shrubMaterial)
        if (shrubPatch) {
          const mesh = new THREE.InstancedMesh(shrubPatch.geometry, this.shrubMaterial, 1)
          mesh.name = 'Alpine bank shrub warmup'
          mesh.visible = false
          mesh.frustumCulled = false
          mesh.castShadow = mesh.receiveShadow = true
          mesh.scale.setScalar(0.001)
          mesh.setColorAt(0, C(0xffffff))
          this.group.add(mesh)
          this.shrubWarmMesh = mesh
        }
      }
      if (this.shrubWarmMesh) {
        this.camera.getWorldDirection(this.shrubWarmMesh.position).multiplyScalar(4).add(this.camera.position)
        yield this.shrubWarmMesh
      }
    }
    if (!this.canopyWarmMeshes) return
    for (const mesh of this.canopyWarmMeshes) {
      this.camera.getWorldDirection(mesh.position).multiplyScalar(4).add(this.camera.position)
      yield mesh
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** The grove ferns' places on this ground, found while the forest before still stood. */
  private fernsAhead?: { data: TerrainData; sites: Float32Array }

  rebuild(): void {
    drain(this.rebuildSteps())
  }

  /**
   * Find the grove ferns' places for the `rebuild` that follows, a few rows at a time (#542). A brush stroke has the whole forest
   * planted again in view, and that search held the picture for a tenth of a second on a slow phone. Nothing is taken down here.
   */
  *planSteps(): Generator<SliceStep, void> {
    const { data } = this.sampler
    this.fernsAhead = undefined
    if (this.disposed || !forestKindsPlanted(data)) return
    this.fernsAhead = { data, sites: yield* groveFernSiteSteps(data, this.sampler) }
  }

  /**
   * The first step clears the old forest and sorts the new trunks, so that `syncColliders` has them
   * solid from there on; the others plant. A rebuild spread over frames takes the first with the
   * ground itself: no old trunk may stand on new ground (#993).
   */
  *rebuildSteps(): Generator<SliceStep, void> {
    if (this.disposed) return
    this.clear()
    const data = this.sampler.data
    if (scenerySpringPhysics.value) this.springs = new SpringFlora(this.world, data.size)
    const trees = data.trees
    this.count = trees.length / TREE_STRIDE
    this.tops = new Float32Array(this.count)
    if (!this.count) return
    const half = data.size * 0.5
    const invCell = PATCHES / data.size
    const ascent = alpineAscentActive(data)
    const sierra = sierraForestActive(data)
    const glacial = isFreshwaterWorld(data)
    const detailed = alpineLandscapeEnabled(data)
    const renderPatches = detailed ? PATCHES * 4 : PATCHES
    const speciesCount = ascent || sierra ? SPECIES_COUNT : SPECIES.alpineFir
    const renderCell = renderPatches / data.size
    // Keep legacy shrub batches on the original grid when only the two tree slots get new meshes.
    const legacySlots = detailed && !ascent && !sierra ? PATCHES * PATCHES * speciesCount : 0
    const buckets = new Array<number[] | undefined>(legacySlots + renderPatches * renderPatches * speciesCount)
    const stemLists: number[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
    const conifers: number[] = []
    for (let i = 0; i < this.count; i++) {
      const base = i * TREE_STRIDE
      const x = trees[base]
      const z = trees[base + 2]
      const sp = Math.min(speciesCount - 1, Math.max(0, trees[base + 4] | 0))
      // Desert uses the procedural 3-tier BiomeFloraSystem (#802) instead of legacy bare cacti/palms.
      if (Math.round(data.settings.look) === LOOK_DESERT && (sp === SPECIES.cactus || sp === SPECIES.palm)) continue
      const px = Math.min(PATCHES - 1, Math.max(0, Math.floor((x + half) * invCell)))
      const pz = Math.min(PATCHES - 1, Math.max(0, Math.floor((z + half) * invCell)))
      const pIdx = pz * PATCHES + px
      let slot = pIdx * speciesCount + sp
      if (treeContact(sp, trees[base + 3], !!this.springs) === 'solid') stemLists[pIdx].push(i)
      // Alpine conifers, and the small bank broadleaf (an alder there), draw per tree.
      if (sierra && (treeUsesCanopy(data, sp) || sp === SPECIES.broadleaf)) {
        conifers.push(i)
        continue
      }
      if (ascent || sierra || treeUsesCanopy(data, sp)) {
        const rx = Math.min(renderPatches - 1, Math.max(0, Math.floor((x + half) * renderCell)))
        const rz = Math.min(renderPatches - 1, Math.max(0, Math.floor((z + half) * renderCell)))
        slot = legacySlots + (rz * renderPatches + rx) * speciesCount + sp
      }
      ;(buckets[slot] ??= []).push(i)
    }
    const sorted = this.stemBuckets = stemLists.map(list => Int32Array.from(list))
    yield
    // Cleared or sorted afresh meanwhile: that planting stands, and this one is over.
    if (this.stemBuckets !== sorted) return
    // While the tree prep worker is still painting and growing (coniferPrep.ts), the forest waits
    // for it: the covered entry or the first update plants it. Otherwise plant now, as before.
    this.deferredConifers = undefined
    if (conifers.length) {
      if (conifersPrepPending(!!coniferDeepCrowns.value)) this.deferredConifers = conifers
      else yield* this.plantConiferSteps(conifers)
    }
    yield
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    const tint = new THREE.Color()
    const inv255 = 1 / 255
    const piOver255 = Math.PI / 255
    for (let b = 0; b < buckets.length; b++) {
      const list = buckets[b]
      if (!list) continue
      const species = b % speciesCount
      const material = species === SPECIES.crystal ? this.glow : sierra && species === SPECIES.bush ? this.shrubMaterialFor() : this.material
      const isCanopy = treeUsesCanopy(data, species)
      const glacialWillow = glacial && species === SPECIES.bush
      const geometry = this.geometryFor(species, isCanopy ? 'far' : undefined, sierra && (isCanopy || species === SPECIES.bush), glacial)
      const mesh = new THREE.InstancedMesh(geometry, material, list.length)
      const near = isCanopy ? this.geometryFor(species, 'near', sierra, glacial) : null
      let shapeBounds: THREE.Box3 | undefined
      let instanceBounds: THREE.Box3 | undefined
      if (near) {
        const far = mesh.geometry
        this.prepareCanopyMaterial(near, far, sierra, glacial)
        if (sierra) mesh.material = this.needleMaterial!
        if (!near.boundingBox) near.computeBoundingBox()
        if (!far.boundingBox) far.computeBoundingBox()
        shapeBounds = near.boundingBox!.clone().union(far.boundingBox!)
        instanceBounds = new THREE.Box3()
        const canopyView = this.canopyView ??= { box: new THREE.Box3(), nearby: [], patches: new WeakMap() }
        canopyView.patches.set(mesh, {
          mesh, near, far, extraTriangles: list.length * (near.index!.count - far.index!.count) / 3, distance2: 0,
        })
        // The camera cull below includes horizon curvature in the world-space box.
        mesh.frustumCulled = false
      } else if (glacialWillow) {
        if (!geometry.boundingBox) geometry.computeBoundingBox()
        shapeBounds = geometry.boundingBox!
        instanceBounds = new THREE.Box3()
        mesh.frustumCulled = false
      }
      // A springy species on chains (issue 710): its instances are bent by key from the slots.
      const chained = !!this.springs && plantChainContact.value > 0 && (species === SPECIES.bush || species === SPECIES.cactus)
      const patch = chained ? landChainPatch() : -1
      if (chained) { mesh.userData.chainPatch = patch; this.chainPatches.push(patch) }
      const casts = isCanopy || glacialWillow ? this.shadowKind(species, geometry, mesh.material as THREE.Material) : -1
      const box = new THREE.Box3()
      const sink = FOOT_SINK[species] ?? 0.4
      if (stems[species] && !geometry.boundingBox) geometry.computeBoundingBox()
      const top = shapeBounds?.max.y ?? geometry.boundingBox?.max.y ?? 0
      let willowBendPad = 0
      for (let k = 0; k < list.length; k++) {
        const i = list[k]
        const base = i * TREE_STRIDE
        const x = trees[base], y = trees[base + 1], z = trees[base + 2]
        const s = trees[base + 3]
        const h = hash2(data.treeOriginalSlots?.[i] ?? i, 7, data.seed)
        const halfYaw = species === SPECIES.alpineKrum
          ? -0.33 + ((h & 255) * inv255 - 0.5) * 0.48
          : (h & 255) * piOver255
        q.set(0, Math.sin(halfYaw), 0, Math.cos(halfYaw))
        const girth = s * (0.85 + 0.3 * (((h >>> 8) & 255) * inv255))
        const drawHeight = glacialWillow ? sierraHeadlandWillowHeight(x, z, s) : s
        m.compose(p.set(x, y - sink * s, z), q, sc.set(girth, drawHeight, girth))
        mesh.setMatrixAt(k, m)
        this.tops[i] = top
        if (casts >= 0) this.shadows.plant(casts, x, p.y, z, halfYaw * 2, girth, drawHeight)
        if (this.springs && treeContact(species, s, true) === 'spring') {
          const isBush = species === SPECIES.bush
          const height = (isBush ? 1.5 : 5.4) * s
          const radius = (isBush ? 1.1 : 0.42) * girth
          if (chained) {
            // Cut from its own drawn shape and bent on its joints; the instance stays as placed.
            const shape = this.chainFor(species)
            const chain = plantChain(shape, girth, s, halfYaw * 2)
            const key = landChainKey(patch, k), rootY = p.y, root = { x, y: rootY, z }
            this.springs.register({ x, y: p.y, z, yaw: halfYaw * 2, radius: height + radius, chain, wake: height + radius + 16,
              visible: () => true, shapes: () => shrubShapes(height, radius),
              // The root at the patch's current image: a patch is moved a world's width across the seam.
              draw: (_tilt, lean) => {
                root.x = x + mesh.position.x; root.z = z + mesh.position.z
                setLandChainLean(key, lean?.x ?? 0, lean?.z ?? 0, chain.neck, shape.neck, root)
              } })
          } else {
            this.springs.register({ x, y: p.y, z, yaw: halfYaw * 2, radius: height + radius,
              visible: () => true, draw: instanceTilt(mesh, k, m),
              shapes: () => shrubShapes(height, radius) })
          }
        }
        const v = 0.78 + 0.4 * (((h >>> 16) & 255) * inv255)
        mesh.setColorAt(k, tint.setRGB(v, v * (0.95 + 0.1 * (((h >>> 24) & 255) * inv255)), v * 0.92))
        if (shapeBounds && instanceBounds) box.union(instanceBounds.copy(shapeBounds).applyMatrix4(m))
        else box.expandByPoint(p.set(x, y, z))
        // Leave room for both whole-instance tilt and the shader's curved spring deflection.
        if (glacialWillow && this.springs) willowBendPad = Math.max(willowBendPad, 2.4 * drawHeight)
      }
      if (glacialWillow) {
        box.expandByScalar(willowBendPad)
      } else if (!isCanopy) box.expandByScalar(20)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingBox = box
      mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.matrixWorldAutoUpdate = false
      mesh.updateMatrix()
      mesh.matrixWorld.copy(mesh.matrix)
      this.patches.push(mesh)
      this.group.add(mesh)
    }
    this.shadows.ready(data.size)
    const nPatches = this.patches.length
    this.patchCX = new Float64Array(nPatches)
    this.patchCY = new Float64Array(nPatches)
    this.patchCZ = new Float64Array(nPatches)
    this.patchR = new Float64Array(nPatches)
    this.patchOx = new Float64Array(nPatches)
    this.patchOz = new Float64Array(nPatches)
    for (let i = 0; i < nPatches; i++) {
      const bs = this.patches[i].boundingSphere!
      this.patchCX[i] = bs.center.x
      this.patchCY[i] = bs.center.y
      this.patchCZ[i] = bs.center.z
      this.patchR[i] = bs.radius
    }
    this.lastUpdCamX = NaN
    this.cullDirty = true
    markStaticCurveTree(this.group)
  }

  /** Hand Alpine conifers to the per-tree forest with the planting's own pose, scale and tint. */
  private *plantConiferSteps(slots: readonly number[]): Generator<SliceStep, void> {
    const started = performance.now()
    const data = this.sampler.data, trees = data.trees
    const planted: PlantedConifer[] = []
    const sierra = sierraForestActive(data)
    const frame = sierra ? sierraBasinFrame({ seed: data.seed, settings: data.settings, size: data.size }) : undefined
    // Where the forest is planted by kind (#1044) the species decides what is drawn.
    const byKind = forestKindsPlanted(data)
    for (const i of slots) {
      const base = i * TREE_STRIDE
      const species = trees[base + 4], s = trees[base + 3]
      const h = hash2(data.treeOriginalSlots?.[i] ?? i, 7, data.seed)
      const halfYaw = species === SPECIES.alpineKrum ? krumHalfYaw(h, true) : (h & 255) * Math.PI / 255
      // A log keeps its proportions: its collider is cut to them.
      const girth = species === SPECIES.redwoodLog || species === SPECIES.redwoodStump ? s : s * (0.85 + 0.3 * (((h >>> 8) & 255) / 255))
      let kind = standKind(species)
      let yaw = halfYaw * 2
      // Riparian broadleaves (Track 1): drawing only, see riparianKindFor.
      let variant: number
      if (byKind) {
        // A willow leans out over the water it was planted beside.
        if (species === SPECIES.willow) yaw = willowLeanYaw(this.sampler, trees[base], trees[base + 2]) ?? yaw
        // A log lies the way its place says, the way its collider and the bots' grid read it.
        if (species === SPECIES.redwoodLog) yaw = logHeading(trees[base], trees[base + 2], data.seed) * Math.PI / 8
        variant = plantedConiferVariant(PLANTED_KIND[species] ?? kind, s, h >>> 20, trees[base + 1])
      } else {
        if (sierra) {
          const pick = riparianKindFor(kind, s, h, trees[base], trees[base + 1], trees[base + 2], frame, this.sampler)
          if (pick) { kind = pick.kind; if (pick.yaw !== undefined) yaw = pick.yaw }
        }
        variant = coniferVariant(kind, s, h >>> 20, trees[base + 1])
      }
      planted.push({
        x: trees[base], y: trees[base + 1] - (FOOT_SINK[species] ?? 0.4) * s, z: trees[base + 2], yaw,
        girth, height: s, tint: 0.84 + 0.3 * (((h >>> 16) & 255) / 255), variant,
      })
    }
    yield
    this.coniferAtlasTexture ??= this.paintConiferAtlas()
    yield
    const prepare = (material: THREE.MeshStandardNodeMaterial) => {
      if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
      usePlantIrradiance(material)
      Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(material, 'instance')
    }
    // Built once per tree system: a rebuild of the world reuses its pipeline. One material for
    // hero and mid trees (the impostor fade inside it); phones leave the bark bump out, at
    // their pixel size it is invisible and it adds three texture reads.
    if (!this.coniferMaterial) {
      const material = coniferMaterial(this.coniferAtlasTexture, { fade: true, relief: resolvedQualityProfile() === 'mobile' ? 0 : BARK_RELIEF })
      rootInGround(material, { layers: TREE_GROUND, wood: coniferLeaf().oneMinus(), trunk: trunkFoot })
      prepare(material)
      this.coniferMaterial = material
    }
    // Grown or wrapped here once, so the forest finds them made.
    const variants = yield* coniferVariantSteps(!!coniferDeepCrowns.value)
    for (let j = 0; j < slots.length; j++) this.tops[slots[j]] = variants[planted[j].variant].top
    this.coniferSlots = slots
    this.conifers = new ConiferForest(planted, data.size, this.coniferMaterial, !!coniferDeepCrowns.value, madeWithRedwoods(data))
    // Field evidence for the trees' startup: main-thread planting, and what the worker took off it.
    const prep = conifersPrepTiming
    console.info(`[conifers] planted ${planted.length} in ${Math.round(performance.now() - started)} ms on the main thread; `
      + `atlas ${prep.fromWorker.atlas ? 'from' : 'not from'} the worker, variants ${prep.fromWorker.variants ? 'from' : 'not from'} it`
      + (prep.paintMs !== undefined ? ` (worker paint ${Math.round(prep.paintMs)} ms, grow ${Math.round(prep.growMs ?? 0)} ms)` : ''))
    this.conifers.group.matrixAutoUpdate = false
    this.group.add(this.conifers.group)
    // A world changed in play has no covered draw to come. Without its pictures a forest draws whole
    // trees to the horizon: 3.4 million triangles on Alpine in place of 0.24 (#1247).
    this.bakeConifers(true)
    this.conifers.group.updateMatrixWorld(true)
    // Pictures of another size than is asked for now still serve until the next covered draw bakes the right ones.
    this.conifers.takeUpPictures()
    this.cullDirty = true
    yield
    yield* this.plantGroveFernSteps()
  }

  /** The ferns of the redwood groves, where the forest is planted by kind (#1044). */
  private *plantGroveFernSteps(): Generator<SliceStep, void> {
    const data = this.sampler.data
    if (this.ferns || !forestKindsPlanted(data)) return
    const started = performance.now(), ahead = this.fernsAhead
    this.fernsAhead = undefined
    const sites = ahead?.data === data ? ahead.sites : yield* groveFernSiteSteps(data, this.sampler)
    if (!sites.length) return
    yield
    this.fernMaterial ??= groveFernMaterial()
    this.ferns = new GroveFerns(sites, data.size, this.fernMaterial)
    this.ferns.group.matrixAutoUpdate = false
    this.group.add(this.ferns.group)
    this.ferns.group.updateMatrixWorld(true)
    this.cullDirty = true
    console.info(`[ferns] planted ${this.ferns.count} grove ferns in ${Math.round(performance.now() - started)} ms`)
  }

  /** The leafy bank shrub's material: the conifer sprays with the springs' bending. */
  private shrubMaterialFor(): THREE.MeshStandardNodeMaterial {
    if (!this.shrubMaterial) {
      this.coniferAtlasTexture ??= this.paintConiferAtlas()
      // No bark relief: a 1.5 m willow's stems are too thin for it to show.
      const material = coniferMaterial(this.coniferAtlasTexture, { relief: 0 })
      material.name = 'Bank shrub leaves'
      if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
      usePlantIrradiance(material)
      material.positionNode = landChainPosition()
      rootInGround(material, { layers: TREE_GROUND, wood: attribute('leaf', 'float').oneMinus() })
      material.maskShadowNode = plantShadowMask(PATCH_SHADOWS)
      Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(material, 'instance')
      this.shrubMaterial = material
    }
    return this.shrubMaterial
  }

  /**
   * The 1024 atlas now, on this thread (about 0.2 s), and where the level asks for it the
   * 2048 atlas in a worker (about a second), adopted at the next covered draw. If it is not
   * ready before play, the session keeps 1024: nothing is uploaded in view.
   *
   * The 0.2 s is paid here only when the tree prep worker failed, passed its deadline or could not
   * start. The lobby then has one long step while the first world is built, and nothing worse: the
   * levels painted here are the ones the worker would have sent (#866).
   */
  private paintConiferAtlas(): THREE.DataTexture {
    // Painted in the tree prep worker while the terrain generated, when it got there (coniferPrep.ts).
    // While it is still working, a one-texel stand-in: settleConiferAtlas fills in the real levels
    // before anything is drawn with it (a texture's image may change freely before its first upload).
    const prepared = takePreparedAtlas()
    if (!prepared && conifersPrepPending(!!coniferDeepCrowns.value)) {
      this.atlasAwaitingPrep = true
      return coniferAtlas(1, [{ data: new Uint8Array([60, 90, 60, 0]), width: 1, height: 1 }])
    }
    const texture = coniferAtlas(1, prepared ?? undefined)
    if (coniferAtlasRes() === 2 && typeof Worker !== 'undefined') {
      try {
        const worker = new Worker(new URL('./conifers/coniferAtlasWorker.ts', import.meta.url), { type: 'module' })
        this.atlasWorker = worker
        worker.onmessage = (event: MessageEvent<{ levels: AtlasLevels }>) => {
          if (this.disposed || this.atlasWorker !== worker) return
          this.finerAtlas = event.data.levels
          worker.terminate()
          this.atlasWorker = undefined
        }
        worker.onerror = () => { worker.terminate(); if (this.atlasWorker === worker) this.atlasWorker = undefined }
        worker.postMessage({ res: 2 })
      } catch {
        this.atlasWorker = undefined
      }
    }
    return texture
  }

  /** Behind the cover only: swap in the finer paint and rebake the impostors from it. */
  private adoptFinerAtlas(): void {
    const levels = this.finerAtlas
    if (!levels || !this.coniferAtlasTexture) return
    this.finerAtlas = undefined
    replaceAtlasLevels(this.coniferAtlasTexture as THREE.DataTexture, levels)
    this.conifers?.unbake()
    console.info(`[conifers] adopted the ${levels[0].width} px needle atlas painted in a worker`)
  }

  /** How much the planted firs about a place hide of a line between two others there. Undefined where none are planted tree by tree. */
  boughsNear(x: number, z: number) { return this.conifers?.boughsNear(x, z) }

  /**
   * Bake the far conifers once the renderer exists, behind the cover. With `readyOnly`, only where the
   * session has painted these pictures already: placing the trees is all that is left, and may be done in view.
   */
  private bakeConifers(readyOnly = false): void {
    const renderer = this.renderer?.()
    if (!this.conifers || !renderer) return
    const how = this.pictures(), ready = this.conifers.picturesReady(how[0], how[2])
    if ((readyOnly && !ready) || !this.conifers.needsBake(how[0], how[2])) return
    this.stopPainting()
    this.conifers.bake(renderer, ...how)
    // Field evidence for the bake's cost (CPU submission and pipeline setup, behind the cover).
    if (!ready) console.info(`[conifers] impostors baked in ${Math.round(this.conifers.bakeMs)} ms at ${how[0]} px`)
    this.cullDirty = true
  }

  /**
   * A forest can come to stand in view with no pictures of its own: another planet's world, or redwoods where there
   * were none, reached without a cover (a host's change, a new seed). Paint them then, one kind a frame. Until they
   * are done every tree to the horizon is a whole one, and the world is slow for as long as that lasts (#1247).
   */
  private paintConifers(): void {
    const forest = this.conifers, renderer = this.renderer?.()
    if (!forest || forest.baked || !renderer || !this.inView()) return
    // Once for a forest: a painter that failed is spent, and is not started again every frame.
    this.painting ??= forest.bakeSteps(renderer, ...this.pictures(), true, this.warmHidden)
    if (!this.painting.next().done || !forest.baked) return
    console.info(`[conifers] impostors painted in view, ${Math.round(forest.bakeMs)} ms of work a kind a frame`)
    this.cullDirty = true
  }

  /** The forest is going, or a cover does all of it at once: take back the half-painted pictures. */
  private stopPainting(): void {
    this.painting?.return()
    this.painting = undefined
  }

  /** What the far conifers' pictures are painted with now: the arguments of ConiferForest's bake() after the renderer. */
  private pictures(): [frame: number, prepare: (material: THREE.MeshStandardNodeMaterial) => void, views: 2 | 3, receiveShadow: boolean] {
    // Twelve variants pack 4 by 3 blocks: 80 px frames keep the desktop atlas near 2560 by 1920.
    // A world with redwoods packs sixteen 4 by 4 (coniferVariants.ts has the cost).
    const mobileProfile = resolvedQualityProfile() === 'mobile'
    const frame = mobileProfile ? 64 : 80
    const shadowReach = coniferShadowReach(mobileProfile, shadowQuality.value, coniferMidReach.value)
    const impostorShadows = coniferImpostorsReceiveShadow(
      mobileProfile, shadowReach, coniferMidReach.value,
      Number(params.get('light.landShadow')?.value ?? 0) > 0,
      Number(params.get('weather.cloudShadows')?.value ?? 0) > 0,
    )
    return [frame, material => {
      if (mobileProfile) material.userData.leanFog = 'fx'
      usePlantIrradiance(material)
      Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(material)
    }, coniferImpostorViews.value <= 2 ? 2 : 3, impostorShadows]
  }

  /**
   * For a world built round a driver, with no cover to bake behind (#993). Until the far conifers have their pictures
   * every tree is a mesh, out to the farthest drawn. Last of the rebuild, so that the finer paint may have come.
   */
  *slowSteps(): Generator<SliceStep> {
    const deep = !!coniferDeepCrowns.value
    if (this.deferredConifers && conifersPrepPending(deep)) yield prefetchConiferPrep(deep)
    yield* this.plantReadySteps()
    const forest = this.conifers, renderer = this.renderer?.()
    if (!forest || !renderer) return
    this.adoptFinerAtlas()
    // The covered draw warms the result. Waiting for a visible frame here would hold up that draw.
    this.stopPainting()
    const painting = this.painting = forest.bakeSteps(renderer, ...this.pictures())
    try { yield* painting } finally {
      if (this.painting === painting) this.painting = undefined
    }
    if (this.conifers === forest && forest.baked) this.bakedInPieces = this.cullDirty = true
  }

  /** Ensure all tree patches are visible during covered discovery so every species material compiles up front. */
  prepareCoveredDraw(): void {
    // The forest must exist before the covered draw: plant it now, worker or not.
    this.plantDeferredConifers(true)
    // Finer paint that came too late for a crossing waits for the next cover: it means the whole bake again.
    if (this.bakedInPieces) this.bakedInPieces = false
    else this.adoptFinerAtlas()
    this.bakeConifers()
    for (let i = 0; i < this.patches.length; i++) this.patches[i].visible = true
    this.cullDirty = true
  }

  // Only the player's swept impact can wake a tree. Use the existing small
  // set of streamed colliders instead of scanning the forest every step.
  readonly strike = (wood: RAPIER.Collider, ix: number, iz: number): void => {
    if (!treeFlex.value || !this.conifers || !this.springs) return
    if (treeFlex.value === 1 && resolvedQualityProfile() === 'mobile') return
    for (const [i, tree] of this.capsules) {
      if (!tree.pieces.includes(wood)) continue
      if (!stems[this.sampler.data.trees[i * TREE_STRIDE + 4]]) return
      const index = this.coniferSlots.indexOf(i)
      if (index >= 0) this.flex.strike(index, ix, iz)
      return
    }
  }

  interact(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    if (this.flex.size) this.flex.step(dt)
    this.springs?.step(body, dt, extraBodies)
  }

  hasFloraBody(bodyHandle: number): boolean {
    return this.springs?.hasBody(bodyHandle) ?? false
  }

  impulseFloraByBody(bodyHandle: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    return this.springs?.impulseByBody(bodyHandle, ix, iy, iz, hitY) ?? false
  }

  floraLocalOffset(bodyHandle: number, worldPoint: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean {
    return this.springs?.attachOffset(bodyHandle, worldPoint, out) ?? false
  }

  floraAnchorWorld(bodyHandle: number, localOffset: { x: number; y: number; z: number }, out: THREE.Vector3): boolean {
    return this.springs?.anchorWorld(bodyHandle, localOffset, out) ?? false
  }

  blastFlora(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    return this.springs?.blast(at, radius, strength) ?? 0
  }

  gustFlora(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number, strength: number): number {
    return this.springs?.gust(origin, dir, range, coneCos, strength) ?? 0
  }

  pickFloraInCone(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number) {
    return this.springs?.pickInCone(origin, dir, range, coneCos) ?? null
  }

  /** `made` is told of each new trunk, with its tree's own place in the world's list (#993). */
  syncColliders(px: number, pz: number, made?: (trunk: RAPIER.Collider, x: number, z: number) => void): void {
    if (this.disposed || !Number.isFinite(px + pz)) return
    if (!!this.springs !== !!scenerySpringPhysics.value) this.rebuild()
    const dpx = px - this.lastX, dpz = pz - this.lastZ
    if (dpx * dpx + dpz * dpz < 144) return
    this.lastX = px
    this.lastZ = pz
    const data = this.sampler.data, { trees, size } = data
    const sierraWorld = sierraForestActive(data)
    const half = size * 0.5
    const invSize = 1 / size
    // Stream the entire vertical column. A climb in place never needs a resync.
    // 1. Prune active trees that have moved beyond the 65 m radius (~15-30 entries vs ~4,000 trees).
    if (this.capsules.size > 0) {
      for (const [i, existing] of this.capsules) {
        const k = i * TREE_STRIDE
        let dx = trees[k] - px, dz = trees[k + 2] - pz
        if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
        if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
        if (dx * dx + dz * dz > 4225) {
          for (const piece of existing.pieces) this.world.removeCollider(piece, true)
          this.capsules.delete(i)
        }
      }
    }
    if (!this.stemBuckets.length) return
    const solids = this.solids
    const invCell = PATCHES / size
    let minIx = Math.floor((px - 65 + half) * invCell)
    let maxIx = Math.floor((px + 65 + half) * invCell)
    let minIz = Math.floor((pz - 65 + half) * invCell)
    let maxIz = Math.floor((pz + 65 + half) * invCell)
    if (maxIx - minIx >= PATCHES) { minIx = 0; maxIx = PATCHES - 1 }
    if (maxIz - minIz >= PATCHES) { minIz = 0; maxIz = PATCHES - 1 }
    // 2. Visit only the 1-4 spatial patch buckets overlapping the 65 m collider radius.
    const patchMask = PATCHES - 1
    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = iz & patchMask
      const row = wz * PATCHES
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = ix & patchMask
        const bucket = this.stemBuckets[row + wx]
        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b]
          const k = i * TREE_STRIDE
          const species = trees[k + 4]
          if (!stems[species] && species !== SPECIES.redwoodLog && species !== SPECIES.redwoodStump) continue
          let dx = trees[k] - px, dz = trees[k + 2] - pz
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
          if (dx * dx + dz * dz > 4225) continue
          const x = px + dx, z = pz + dz
          const existing = this.capsules.get(i)
          if (existing && existing.wx === x && existing.wz === z) continue
          const count = treeSolidsOf(data, i, x, z, sierraWorld, solids, this.tops[i])
          if (!count) continue
          if (existing) {
            existing.wx = x; existing.wz = z
            for (let j = 0; j < count; j++) existing.pieces[j].setTranslation(solids[j])
          } else {
            const pieces: RAPIER.Collider[] = []
            for (let j = 0; j < count; j++) pieces.push(this.world.createCollider(treeCollider(solids[j], !!stems[species])))
            this.capsules.set(i, { pieces, wx: x, wz: z })
            if (made) for (const piece of pieces) made(piece, trees[k], trees[k + 2])
          }
        }
      }
    }
  }

  /** Conifer slots waiting for the tree prep worker (rebuild). */
  private deferredConifers?: number[]

  /** The atlas is a stand-in until the prep worker answers (paintConiferAtlas). */
  private atlasAwaitingPrep = false

  /** Put the real needle atlas into the stand-in: the worker's levels if they came, painted here if not. */
  private settleConiferAtlas(): void {
    if (!this.atlasAwaitingPrep || !this.coniferAtlasTexture) return
    this.atlasAwaitingPrep = false
    replaceAtlasLevels(this.coniferAtlasTexture as THREE.DataTexture, takePreparedAtlas() ?? coniferAtlasLevels(1))
  }

  /** Plant the forest held for the prep worker: with its result if it came, on this thread if not. */
  private plantDeferredConifers(force: boolean): void {
    if (!force && conifersPrepPending(!!coniferDeepCrowns.value)) return
    drain(this.plantHeldSteps())
  }

  /** The held forest a piece at a time, while nobody waits for it (#866). Nothing while the prep worker is still at work. */
  *plantReadySteps(): Generator<SliceStep, void> {
    if (!conifersPrepPending(!!coniferDeepCrowns.value)) yield* this.plantHeldSteps()
  }

  private *plantHeldSteps(): Generator<SliceStep, void> {
    this.settleConiferAtlas()
    const slots = this.deferredConifers
    if (!slots) return
    this.deferredConifers = undefined
    yield* this.plantConiferSteps(slots)
  }

  update(): void {
    if (this.disposed) return
    // Planted as soon as the worker has answered (or failed, or passed its deadline).
    this.plantDeferredConifers(false)
    this.paintConifers()
    const patches = this.patches
    const nPatches = patches.length
    if (nPatches === 0 && !this.conifers) return
    const c = this.camera.position
    const q = this.camera.quaternion
    const camX = c.x, camY = c.y, camZ = c.z
    if (!Number.isFinite(camX + camY + camZ)) return
    this.shadows.update(this.camera)
    const drawDist = this.drawDistance
    const hs = horizonState()
    const curved = hs.invR > 0
    const hx = hs.x, hz = hs.z, hR = hs.R, eyeDist = curved ? hs.eyeAngleMargin * hR : 0
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    const poseMoved = camX !== this.lastUpdCamX || camY !== this.lastUpdCamY || camZ !== this.lastUpdCamZ
      || q.x !== this.lastCamQx || q.y !== this.lastCamQy || q.z !== this.lastCamQz || q.w !== this.lastCamQw
    if (hasFrustum && (poseMoved || this.cullDirty)) {
      this.camera.updateMatrixWorld()
      this.lastCamQx = q.x; this.lastCamQy = q.y; this.lastCamQz = q.z; this.lastCamQw = q.w
    }
    const camInv = this.camera.matrixWorldInverse.elements
    const canopyView = this.canopyView
    const sierra = canopyView ? sierraForestActive(this.sampler.data) : false
    const glacial = isFreshwaterWorld(this.sampler.data)
    const profile = canopyView || glacial ? resolvedQualityProfile() : undefined
    const mobile = profile === 'mobile'
    const canopyDetail = profile ? qualityBudget(profile).detail : 0
    const forestMobile = resolvedQualityProfile() === 'mobile'
    const forestShadowReach = plantShadowReach.value > 0 ? coniferShadowReach(forestMobile, shadowQuality.value, coniferMidReach.value) : 0
    const impostorShadows = coniferImpostorsReceiveShadow(
      forestMobile, forestShadowReach, coniferMidReach.value,
      Number(params.get('light.landShadow')?.value ?? 0) > 0,
      Number(params.get('weather.cloudShadows')?.value ?? 0) > 0,
    )
    const clearing = this.ferns && groveFloor(this.sampler.data)
    let changed = this.cullDirty || poseMoved || canopyDetail !== this.lastCanopyDetail
      || clearing !== this.ferns?.clearing
      || mobile !== this.lastCanopyMobile
      || impostorShadows !== this.lastImpostorShadows
      || (!!this.conifers && (forestShadowReach !== this.lastForestReach
        || (forestShadowReach > 0 && this.lastForestLight.distanceToSquared(shadowLight) >= 1e-5)))
      || proj0 !== this.lastProj0
      || hx !== this.lastUpdHx || hz !== this.lastUpdHz || hR !== this.lastUpdHR
      || eyeDist !== this.lastUpdEyeDist || drawDist !== this.lastUpdDrawDist
    if (!changed && hasFrustum) {
      for (let i = 0; i < 16; i++) {
        if (camInv[i] !== this.lastCamMat[i]) { changed = true; break }
      }
    }
    if (!changed) {
      if (this.flex.size && this.conifers) this.flex.draw(this.conifers)
      return
    }
    if (this.conifers) {
      // Per-tree levels: quality rows set the reaches (src/core/quality.ts PRESET_TABLE).
      this.lastForestReach = forestShadowReach
      this.lastForestLight.copy(shadowLight)
      this.conifers.update(this.camera, hasFrustum ? this.frustumFor() : null, {
        // The hand-over band: 20 m on a desktop, a share of the short mesh reach on a phone
        // (coniferForest.ts, coniferHandoverBand), so the screen-door cross-fade reads as a dissolve
        // without standing a grove in both forms over the whole screen.
        heroReach: coniferHeroReach.value, heroCount: coniferHeroCount.value, midReach: coniferMidReach.value,
        band: coniferHandoverBand(forestMobile, coniferMidReach.value),
        shadowReach: forestShadowReach, shadows: forestShadowReach > 0,
        far: coniferImpostorFar(forestMobile, drawDist),
        impostorShadows,
      })
      if (this.flex.size) this.flex.draw(this.conifers)
      this.ferns?.update(this.camera, hasFrustum ? this.frustumFor() : null, coniferMidReach.value, clearing)
    }
    this.cullDirty = false
    this.lastCanopyDetail = canopyDetail
    this.lastCanopyMobile = mobile
    this.lastImpostorShadows = impostorShadows
    this.lastProj0 = proj0
    this.lastUpdCamX = camX; this.lastUpdCamY = camY; this.lastUpdCamZ = camZ
    this.lastUpdHx = hx; this.lastUpdHz = hz; this.lastUpdHR = hR
    this.lastUpdEyeDist = eyeDist; this.lastUpdDrawDist = drawDist
    if (hasFrustum) {
      for (let i = 0; i < 16; i++) this.lastCamMat[i] = camInv[i]
      if (nPatches === 0) return
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
    } else if (nPatches === 0) {
      return
    }
    const size = this.sampler.data.size
    const half = size * 0.5
    const invSize = 1 / size
    const horizBase = this.patchHorizBase
    if (curved && (this.patchTopAngleR !== hR || horizBase.length !== nPatches)) {
      this.patchTopAngleR = hR
      horizBase.length = nPatches
      for (let i = 0; i < nPatches; i++) {
        const s = patches[i].boundingSphere!
        const top = s.center.y + s.radius
        horizBase[i] = Math.acos(hR / (hR + (top > 0 ? top : 0) + 2)) * hR + s.radius
      }
    }
    const maxD2s = this.patchMaxD2
    if (this.patchMaxD2DrawDist !== drawDist || maxD2s.length !== nPatches) {
      this.patchMaxD2DrawDist = drawDist
      maxD2s.length = nPatches
      for (let i = 0; i < nPatches; i++) {
        const maxD = drawDist + this.patchR[i]
        maxD2s[i] = maxD * maxD
      }
    }
    const patchCX = this.patchCX, patchCY = this.patchCY, patchCZ = this.patchCZ, patchR = this.patchR
    const patchOx = this.patchOx, patchOz = this.patchOz
    const inv2R = curved ? 0.5 / hR : 0
    const canopyReach = Math.min(drawDist, (mobile ? 760 : 1050) * canopyDetail)
    const detailReach = (mobile ? 52 : 76) * canopyDetail * canopyDetail
    let triangles = (mobile ? 36_000 : 90_000) * canopyDetail
    if (canopyView) canopyView.nearby.length = 0
    for (let i = 0; i < nPatches; i++) {
      const p = patches[i]
      const scx = patchCX[i], scy = patchCY[i], scz = patchCZ[i]
      const relX = camX - scx, relZ = camZ - scz
      const ox = relX > -half && relX < half ? 0 : size * Math.round(relX * invSize)
      const oz = relZ > -half && relZ < half ? 0 : size * Math.round(relZ * invSize)
      if (ox !== patchOx[i] || oz !== patchOz[i]) {
        patchOx[i] = ox
        patchOz[i] = oz
        p.position.set(ox, 0, oz)
        p.updateMatrix()
        p.matrixWorld.copy(p.matrix)
      }
      const cx = scx + ox, cz = scz + oz
      const dx = cx - camX, dy = scy - camY, dz = cz - camZ
      if (dx * dx + dy * dy + dz * dz >= maxD2s[i]) {
        p.visible = false
        continue
      }
      if (curved) {
        const hdx = cx - hx, hdz = cz - hz
        const hDist = eyeDist + horizBase[i]
        if (hdx * hdx + hdz * hdz > hDist * hDist) {
          p.visible = false
          continue
        }
      }
      const canopy = canopyView?.patches.get(p)
      if (canopy && canopyView) {
        const box = canopyView.box.copy(p.boundingBox!)
        box.min.x += ox; box.max.x += ox
        box.min.z += oz; box.max.z += oz
        if (curved) {
          const farX = Math.max(Math.abs(box.min.x - hx), Math.abs(box.max.x - hx))
          const farZ = Math.max(Math.abs(box.min.z - hz), Math.abs(box.max.z - hz))
          box.min.y -= Math.min(hR, (farX * farX + farZ * farZ) * inv2R)
        }
        const ex = Math.max(box.min.x - camX, camX - box.max.x, 0)
        const ey = Math.max(box.min.y - camY, camY - box.max.y, 0)
        const ez = Math.max(box.min.z - camZ, camZ - box.max.z, 0)
        const distance2 = ex * ex + ey * ey + ez * ez
        p.visible = distance2 < canopyReach * canopyReach && (!hasFrustum || this.frustum.intersectsBox(box))
        // Keep the current tier through a short overlap band to avoid chatter on the boundary.
        const reach = detailReach + (p.geometry === canopy.near ? 8 : 0)
        if (p.visible && distance2 < reach * reach) {
          canopy.distance2 = distance2
          canopyView.nearby.push(canopy)
        } else {
          p.geometry = canopy.far
          p.material = sierra ? this.needleMaterial! : this.material
        }
        continue
      }
      if (hasFrustum) {
        const r = patchR[i]
        // Round-world curvature drops distant patches straight down in Y; expand the bounding
        // sphere downward by the conservative curve drop so visible horizon trees never clip.
        let drop = 0
        if (curved) {
          const dFar = Math.sqrt(dx * dx + dz * dz) + r
          drop = Math.min(hR, dFar * dFar * inv2R)
        }
        this.cullSphere.center.set(cx, scy - drop * 0.5, cz)
        this.cullSphere.radius = r + drop * 0.5 + 12
        p.visible = this.frustum.intersectsSphere(this.cullSphere)
      } else {
        p.visible = true
      }
    }
    if (canopyView) {
      // Admit the closest visible patches first.
      canopyView.nearby.sort(nearestCanopyPatch)
      for (const patch of canopyView.nearby) {
        const cost = patch.extraTriangles
        if (cost <= triangles) {
          triangles -= cost
          patch.mesh.geometry = patch.near
          patch.mesh.material = this.needleMaterial!
        } else {
          patch.mesh.geometry = patch.far
          patch.mesh.material = sierra ? this.needleMaterial! : this.material
        }
      }
    }
  }

  private frustumFor(): THREE.Frustum {
    this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    return this.frustum.setFromProjectionMatrix(this.projScreen)
  }

  private chainFor(species: number): ChainShape {
    let c = this.chains.get(species)
    if (!c) {
      const { position, top } = geometryPoints(this.geometryFor(species))
      this.chains.set(species, (c = chainShape(position, top)))
    }
    return c
  }

  /** The one shape a species of patch casts. */
  private shadowKind(species: number, geometry: THREE.BufferGeometry, material: THREE.Material): number {
    let kind = this.shadowKinds.get(species)
    if (kind === undefined) this.shadowKinds.set(species, (kind = this.shadows.kind(`Tree ${species}`, geometry, material)))
    return kind
  }

  private clear(): void {
    this.springs?.dispose()
    this.springs = undefined
    for (const patch of this.chainPatches) clearLandChainPatch(patch)
    this.chainPatches.length = 0
    for (const p of this.patches) {
      this.group.remove(p)
      // Freed only once its replacement has drawn: disposed here, the shared program would go with it and be built again in play.
      retire(p)
    }
    for (const entry of this.capsules.values()) {
      for (const piece of entry.pieces) this.world.removeCollider(piece, true)
    }
    this.capsules.clear()
    this.lastX = this.lastZ = Infinity
    this.patches = []
    this.shadows.clear()
    this.shadowKinds.clear()
    this.flex.clear()
    this.coniferSlots = []
    this.stopPainting()
    this.conifers?.dispose()
    this.conifers = undefined
    this.bakedInPieces = false
    this.ferns?.dispose()
    this.ferns = undefined
    this.deferredConifers = undefined
    this.canopyView = undefined
    if (this.shrubWarmMesh) {
      this.shrubWarmMesh.removeFromParent()
      retire(this.shrubWarmMesh)
      this.shrubWarmMesh = undefined
    }
    if (this.canopyWarmMeshes) {
      for (const mesh of this.canopyWarmMeshes) {
        mesh.removeFromParent()
        retire(mesh)
      }
      this.canopyWarmMeshes = undefined
    }
    if (this.needleMaterial) {
      if (this.needleMaterial.map) deferTextureDispose(this.needleMaterial.map)
      if (this.needleMaterial.alphaMap) deferTextureDispose(this.needleMaterial.alphaMap)
      this.needleMaterial.dispose()
      this.needleMaterial = undefined
    }
    this.patchCX = new Float64Array(0)
    this.patchCY = new Float64Array(0)
    this.patchCZ = new Float64Array(0)
    this.patchOx = new Float64Array(0)
    this.patchOz = new Float64Array(0)
    this.patchHorizBase = []
    this.patchTopAngleR = 0
    this.patchMaxD2 = []
    this.patchMaxD2DrawDist = -1
    this.lastUpdCamX = NaN
    this.stemBuckets = []
    this.count = 0
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clear()
    this.chains.clear()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    this.material.dispose()
    this.glow.dispose()
    this.coniferMaterial?.dispose()
    this.shrubMaterial?.dispose()
    this.fernMaterial?.dispose()
    if (this.coniferAtlasTexture) {
      deferTextureDispose(this.coniferAtlasTexture)
      this.coniferAtlasTexture = undefined
    }
    if (this.atlasWorker) {
      this.atlasWorker.terminate()
      this.atlasWorker = undefined
    }
  }
}

