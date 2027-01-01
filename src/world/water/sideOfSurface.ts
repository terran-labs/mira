/**
 * Which side of the sea's surface a fragment is on, as seen from the camera: for transparent
 * things that must be drawn in two halves, the half beyond the surface before the water (so the
 * water's refraction and its depth tint apply to it, as to the sea bed it lights) and the half on
 * the camera's side after it (crisp, as now).
 *
 * The owner, on v26.11.2405: a submerged vehicle's headlight beams were "not being distorted"
 * while "the actual illuminated terrain is refracted perfectly". The beams are additive and drawn
 * after the water; the bed is opaque and drawn before it. acrossSurface.ts moves whole vehicle
 * parts across the water's render order by their centres, but one instanced batch holds every
 * vehicle's beams and one beam can be half in and half out, so the split is made per fragment.
 *
 * The surface is the sea's swell exactly as the physics floats on it (liquidWaves.ts, the same
 * ten sines at the same phases), in deep water: near a shore the drawn swell shoals away, and
 * there the split can sit up to the swell's height off the drawn surface. The two halves' weights
 * add to one at every fragment, so drawing both is drawing the thing once.
 *
 * Every water, not only the sea (#563, the owner 17 December 2026: no special path for the sea as
 * opposed to an alpine lake). Where the terrain's water field is live (water/localSurface.ts) a
 * fragment is weighed against the water under it, wherever the camera is: a lake's level and chop or
 * the sea's swell, by the share of each, shoaled by depth as the physics floats on them. A fragment
 * over dry ground is in the air. Without a field (labs, a world before its field is built) the one
 * plane set by setWaterSplitSurface is used, as before.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, float, floor, mix, output, positionWorld, renderGroup, select, sin, smoothstep, texture, uniform, vec2, vec4 } from 'three/tsl'
import { worldGravity } from '../../../shared/params'
import { MAX_SURF_BREAKS, SURF_GROUP_K_RATIO, SURF_HARMONIC_ALPHA, SURF_HARMONIC_R, packSurfUniformFrame, surfMaxAmplitude } from '../../../shared/water/surfBreaks'
import { NO_BED, type WaterBed } from './bed'
import { liquidWaves, type LiquidBody } from './liquidWaves'
import { SEA_COMPONENTS, waterTime, waveScale } from './seaWaves'
import { waterSeaFrozen } from './params'
import { cameraInWater, cameraInWaterNode } from './daylight'
import { BELOW_WATER_SHIFT, orderFor } from './acrossSurface'
import { inlandChopNode, inlandShoal, localWaterNode, seaShoal, shoalNode, waterFieldParams } from './localSurface'
import { waterField } from '../weather/waterLevelMap'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const SEA: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false }
/** Half width of the soft band at the surface, metres: no hard seam between the halves. */
export const SIDE_BAND = 0.1
const INV_SIDE_SPAN = 1 / (2 * SIDE_BAND)

const invSideHermite = (dy: N): THREE.Node<'float'> => {
  const s = float(SIDE_BAND).sub(dy).mul(INV_SIDE_SPAN).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

const splitState = { active: 0, level: -1e9, swell: 0, managed: 0 }
const splitVec = new THREE.Vector4(0, -1e9, 0, 0)
let splitDirty = true
const waterSplitParamsNode = uniform(splitVec).setGroup(renderGroup).onRenderUpdate(() => {
  if (splitDirty) {
    splitDirty = false
    splitVec.set(splitState.active, splitState.level, splitState.swell, splitState.managed)
  }
  return splitVec
})
/**
 * The heights a world-space batch's content can reach while any of it is alive (a particle
 * cloud, a ribbon of quads), for culling its far-side clone. `read` fills `out` and returns
 * true, or returns false when the extent is not known (the clone is then always drawn).
 * `out.empty` set means nothing is alive: there is nothing for the clone to draw.
 */
export interface WaterHalfExtent {
  read(out: { min: number; max: number; empty: boolean }): boolean
}
interface TrackedHalf {
  parent: THREE.Mesh
  beyond: THREE.Mesh
  boundsRadius?: number
  extent?: WaterHalfExtent
}
const trackedList: TrackedHalf[] = []
let lastSplitActive = false
let halvesDirty = true
/** Margin above/below sea level covering max sea swell and SIDE_BAND before skipping a far-side clone. */
const SWELL_CULL_MARGIN = 4
/**
 * The culling margin now: at least SWELL_CULL_MARGIN, and more when the sea's swell is higher
 * (the sum of its wave amplitudes, the most the drawn surface can stand off its level, plus a
 * metre for SIDE_BAND and slack). A storm sea higher than 4 m used to be culled against 4 m.
 */
function liveCullMargin(): number {
  if (splitState.swell < 0.5) return SWELL_CULL_MARGIN
  const comps = liquidWaves(SEA).components
  let sum = surfMaxAmplitude(waterSeaFrozen.value, false)
  for (let i = 0; i < comps.length; i++) sum += Math.abs(comps[i]?.amplitude ?? 0)
  return Math.max(SWELL_CULL_MARGIN, sum + 1)
}
/**
 * Set by the gear warm-up (gear/warm.ts) while it is armed after a graphics change: every
 * clone is drawn then, as in covered precompile, so a clone culled on land still has its
 * pipelines for the new targets before the camera first goes under or a cloud first dips in.
 */
let halvesHeld = false
export function holdWaterHalves(held: boolean): void {
  if (held === halvesHeld) return
  halvesHeld = held
  halvesDirty = true
}
const extentScratch = { min: 0, max: 0, empty: false }
/**
 * The camera's side of the sea from the last live sync: `drawAll` when there is none (covered
 * precompile passes no camera height, a warm-up holds the clones, or no surface is split), else
 * which side it is clearly on and the band [lo, hi] the surface can reach.
 */
const liveSide = { drawAll: true, above: false, below: false, hi: 0, lo: 0 }

/**
 * Whether a far-side clone whose content spans `extent` must draw at the last live sync: false
 * only when the camera and all of that content are clearly on the same side of the sea, or the
 * batch holds nothing. For a clone this module does not track (the headlight cones, whose
 * visibility their owner sets each frame).
 */
export function farHalfWanted(extent: WaterHalfExtent): boolean {
  if (liveSide.drawAll || (!liveSide.above && !liveSide.below)) return true
  const e = extentScratch
  e.empty = false
  if (!extent.read(e)) return true
  return !e.empty && !(liveSide.above && e.min > liveSide.hi) && !(liveSide.below && e.max < liveSide.lo)
}

/**
 * Update the shared transparent-effect split plane for this frame's water surface. `whereDry`: with a
 * water field, a fragment the field calls dry ground is weighed against `level` too, not left in the
 * air. For a frozen sea with open leads (#1019): the field holds the lakes and knows no water in the sea,
 * and below the sea's level the only thing in sight is what lies in a lead, since the ice hides the rest.
 */
export function setWaterSplitSurface(active: boolean, level: number, withSwell: boolean, whereDry = false): void {
  const nextActive = active && Number.isFinite(level) ? 1 : 0
  const nextLevel = Number.isFinite(level) ? level : -1e9
  const nextSwell = active && withSwell ? 1 : 0
  const nextManaged = nextActive && whereDry ? 2 : 1
  if (
    splitState.managed !== nextManaged || splitState.active !== nextActive
    || splitState.level !== nextLevel || splitState.swell !== nextSwell
  ) {
    splitState.managed = nextManaged
    splitState.active = nextActive
    splitState.level = nextLevel
    splitState.swell = nextSwell
    splitDirty = true
  }
  syncedSwellFrame = -1
}

/** Clear managed split state on world tear-down so non-water scenes stay unsplit. */
export function resetWaterSplitSurface(): void {
  splitState.active = 0
  splitState.level = -1e9
  splitState.swell = 0
  splitState.managed = 0
  splitDirty = true
  syncedSwellFrame = -1
  setWaterSplitBed(null)
  halvesDirty = true
  syncWaterHalves()
}

/** True when transparent effect batches should also draw their far-side water pass. */
export function hasWaterSplit(): boolean {
  return splitState.active > 0.5 || waterField.live
}

/** True unless the world's water manager has explicitly turned water splitting off (dry/lava/frozen worlds). */
export function mayHaveWaterSplit(): boolean {
  return splitState.managed < 0.5 || splitState.active > 0.5 || waterField.live
}

const swellVecs = Array.from({ length: SEA_COMPONENTS }, () => new THREE.Vector4())
const splitSurfGeomVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
const splitSurfDirVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4(1, 0, 0, 1))
const splitSurfPhaseVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
const splitSurfWorldVec = new THREE.Vector4(2048, 1 / 2048, 3.0, 1 / 4.5)
/** Shared terrain bed height texture for surf-break shoaling inside the water-split shader (#599). */
const splitBedMap: N = texture(NO_BED)
const splitBedFrameVec = new THREE.Vector4(1 / 2048, 0, 0, 1)
const splitBedFrame = uniform(splitBedFrameVec).setGroup(renderGroup).onRenderUpdate(() => splitBedFrameVec)

/** Wire the active terrain bed texture into the water-split shader so surf breaks shoal identically to surface.ts. */
export function setWaterSplitBed(bed: WaterBed | null): void {
  if (!bed) {
    if (splitBedMap.value !== NO_BED) splitBedMap.value = NO_BED
    if (
      splitBedFrameVec.x !== 1 / 2048 || splitBedFrameVec.y !== 0
      || splitBedFrameVec.z !== 0 || splitBedFrameVec.w !== 1
    ) {
      splitBedFrameVec.set(1 / 2048, 0, 0, 1)
    }
    return
  }
  if (splitBedMap.value !== bed.texture) splitBedMap.value = bed.texture
  const invSize = 1 / Math.max(1e-3, bed.size)
  const w = Math.max(1, bed.texture.image?.width ?? 1)
  const halfTexel = 0.5 / w
  if (
    splitBedFrameVec.x !== invSize || splitBedFrameVec.y !== halfTexel
    || splitBedFrameVec.z !== bed.reference || splitBedFrameVec.w !== w
  ) {
    splitBedFrameVec.set(invSize, halfTexel, bed.reference, w)
  }
}

let splitSurfActiveVal = 0
let swellMarginVal = SWELL_CULL_MARGIN
let syncedSwellFrame = -1

/** Refresh all 10 sea swell vectors and the cull margin once per render frame when swell is active. */
function syncSwell(frame?: { frameId?: number }): void {
  if (splitState.managed > 0.5 && (splitState.active < 0.5 || splitState.swell < 0.5)) return
  const fid = frame?.frameId ?? -1
  if (fid >= 0 && fid === syncedSwellFrame) return
  syncedSwellFrame = fid
  const comps = liquidWaves(SEA).components
  let sum = surfMaxAmplitude(waterSeaFrozen.value, false)
  for (let i = 0; i < SEA_COMPONENTS; i++) {
    const c = comps[i]
    if (c) {
      swellVecs[i].set(c.kx, c.kz, c.phase, c.amplitude)
      sum += Math.abs(c.amplitude)
    } else {
      swellVecs[i].set(0, 0, 0, 0)
    }
  }
  splitSurfActiveVal = packSurfUniformFrame(waterTime(), worldGravity.value, waterSeaFrozen.value, false, splitSurfGeomVecs, splitSurfDirVecs, splitSurfPhaseVecs, splitSurfWorldVec, waveScale())
  swellMarginVal = sum + 1.0
}

/** The sea's swell components now, one vec4 (kx, kz, phase, amplitude) each, refreshed once per frame. */
const swell = swellVecs.map((v) =>
  uniform(v).setGroup(renderGroup).onRenderUpdate((frame) => {
    syncSwell(frame)
    return v
  }),
)
const splitSurfActive = uniform(0).setGroup(renderGroup).onRenderUpdate((frame) => {
  syncSwell(frame)
  return splitSurfActiveVal
})
const splitSurfWorld = uniform(splitSurfWorldVec).setGroup(renderGroup).onRenderUpdate((frame) => {
  syncSwell(frame)
  return splitSurfWorldVec
})
// Plain renderGroup uniforms pack into NodeUniformsGroup (VERTEX | FRAGMENT | COMPUTE visibility);
// avoid uniformArray().setGroup(renderGroup) here because Three.js caches shared renderGroup
// BindGroupLayouts without stage visibility across vertex-stage and fragment-stage waterHalfWeight callers.
const splitSurfGeom = splitSurfGeomVecs.map((v) =>
  uniform(v).setGroup(renderGroup).onRenderUpdate((frame) => {
    syncSwell(frame)
    return v
  }),
)
const splitSurfDir = splitSurfDirVecs.map((v) =>
  uniform(v).setGroup(renderGroup).onRenderUpdate((frame) => {
    syncSwell(frame)
    return v
  }),
)
const splitSurfPhase = splitSurfPhaseVecs.map((v) =>
  uniform(v).setGroup(renderGroup).onRenderUpdate((frame) => {
    syncSwell(frame)
    return v
  }),
)

// Pure typed TSL helpers (zero closed-over uniforms) keep the 10x swell and surf-break
// evaluations emitted once per shader instead of JS-unrolled across every water-split caller (#151).
const evalSwellSlotFn = Fn(([xz, u]: [N, N]) => {
  const out = float(0).toVar()
  // Uniform guard skips inactive wave fan slots (~50% on steady sea).
  If(u.w.greaterThan(0.0001), () => {
    out.assign(u.w.mul(sin(u.x.mul(xz.x).add(u.y.mul(xz.y)).add(u.z))))
  })
  return out
}).setLayout({
  name: 'waterSplitSwell',
  type: 'float',
  inputs: [
    { name: 'xz', type: 'vec2' },
    { name: 'u', type: 'vec4' },
  ],
})

const evalSurfBreakSlotFn = Fn(([xz, surfWorld, geom, sPhase, sDir]: [N, N, N, N, N]) => {
  const out = float(0).toVar()
  If(sPhase.z.greaterThan(0.0001), () => {
    const invTile = surfWorld.y
    const tile = surfWorld.x
    const rawDx = xz.x.sub(geom.x)
    const rawDz = xz.y.sub(geom.y)
    const dx = rawDx.sub(floor(rawDx.mul(invTile).add(0.5)).mul(tile)).toVar()
    const dz = rawDz.sub(floor(rawDz.mul(invTile).add(0.5)).mul(tile)).toVar()
    const along = dx.mul(sDir.x).add(dz.mul(sDir.y)).toVar()
    const across = dz.mul(sDir.x).sub(dx.mul(sDir.y)).toVar()
    const r2 = along.mul(along).mul(geom.z).add(across.mul(across).mul(geom.w)).toVar()
    If(r2.lessThan(1), () => {
      const tM = float(1).sub(r2).toVar()
      const mask = tM.mul(tM).mul(float(1).add(r2.mul(2)))
      const theta = sDir.z.mul(along).add(sPhase.x).toVar()
      const uEnv = float(0.5).add(float(0.5).mul(sin(sDir.z.mul(SURF_GROUP_K_RATIO).mul(along).add(sPhase.y))))
      const sEnv = float(0.4).add(float(0.6).mul(uEnv.mul(uEnv)))
      const wv = sin(theta).sub(sin(theta.mul(2).add(SURF_HARMONIC_ALPHA)).mul(SURF_HARMONIC_R))
      out.assign(sPhase.z.mul(mask).mul(sEnv).mul(wv))
    })
  })
  return out
}).setLayout({
  name: 'waterSplitSurf',
  type: 'float',
  inputs: [
    { name: 'xz', type: 'vec2' },
    { name: 'surfWorld', type: 'vec4' },
    { name: 'geom', type: 'vec4' },
    { name: 'sPhase', type: 'vec4' },
    { name: 'sDir', type: 'vec4' },
  ],
})

/** Height of the terrain before planet curvature, including dry land. */
export function splitBedHeightNode(xz: N): N {
  return splitBedMap.sample(xz.mul(splitBedFrame.x).add(splitBedFrame.y.add(0.5))).level(float(0)).r.add(splitBedFrame.z)
}

// The sea vertices use the three corners of the bed triangle (sampleBedHeight
// in both sea materials). A bilinear sample rounds off a steep bank.
function triangleBed(xz: N): N {
  const scale = splitBedFrame.x.mul(splitBedFrame.w).toVar()
  const g = xz.mul(scale).toVar(), i: N = floor(g).toVar(), f = g.sub(i).toVar()
  const high = f.x.add(f.y).greaterThan(1)
  const weights = select(high, vec2(1).sub(f.yx), f).toVar()
  const at = (offset: N) => splitBedHeightNode(i.add(offset).div(scale))
  return at(select(high, vec2(1), vec2(0))).mul(float(1).sub(weights.x).sub(weights.y))
    .add(at(vec2(1, 0)).mul(weights.x)).add(at(vec2(0, 1)).mul(weights.y))
}

function swellHeightNode(xz: N, baseLevel: N): N {
  let swellSum: N = evalSwellSlotFn(xz, swell[0])
  for (let i = 1; i < swell.length; i++) {
    swellSum = swellSum.add(evalSwellSlotFn(xz, swell[i]))
  }
  const h: N = swellSum.toVar()
  If(splitSurfActive.greaterThan(0.5), () => {
    const bedY = splitBedHeightNode(xz)
    const sShoal = smoothstep(0, 1, baseLevel.sub(bedY).sub(splitSurfWorld.z).mul(splitSurfWorld.w)).toVar()
    If(sShoal.greaterThan(0.0001), () => {
      let surfSum: N = evalSurfBreakSlotFn(xz, splitSurfWorld, splitSurfGeom[0], splitSurfPhase[0], splitSurfDir[0])
      for (let i = 1; i < MAX_SURF_BREAKS; i++) {
        surfSum = surfSum.add(evalSurfBreakSlotFn(xz, splitSurfWorld, splitSurfGeom[i], splitSurfPhase[i], splitSurfDir[i]))
      }
      h.addAssign(surfSum.mul(sShoal))
    })
  })
  return h
}

/** Height of the sea's surface over (x, z) for a sea at rest height `level`: the deep-water swell. */
export function seaSurfaceNode(xz: N, level: N): N {
  return Fn(() => level.add(swellHeightNode(xz, level)))()
}

const beyondSurfaceLiveFn = Fn(([pos]: [N]) => {
  const out = float(0).toVar()
  withLiveSurface(pos, undefined, (surf) => {
    const below = invSideHermite(pos.y.sub(surf)).toVar()
    out.assign(mix(below, float(1).sub(below), cameraInWaterNode))
  })
  return out
})

/**
 * Weight of a fragment at world position `world` in the half beyond the sea surface from the
 * camera: 1 below the surface seen from above, or above it seen from below; 0 on the camera's
 * side; eased across SIDE_BAND. Uses live managed water state when active, or `level` for standalone
 * callers; when neither exists, returns 0 so unsplit scenes draw once on the near pass.
 */
export function beyondSurfaceNode(world: N, level?: N): N {
  if (level === undefined) return beyondSurfaceLiveFn(world)
  const compute = Fn(([pos]: [N]) => {
    const out = float(0).toVar()
    withLiveSurface(pos, level, (surf) => {
      const below = invSideHermite(pos.y.sub(surf)).toVar()
      out.assign(mix(below, float(1).sub(below), cameraInWaterNode))
    })
    return out
  })
  return compute(world)
}

/** Dynamic upper bound on |swellHeightNode| + soft surface transition band (CONE_WATERLINE_SOFT = 0.75 m). */
const waterSplitSwellMarginNode = uniform(SWELL_CULL_MARGIN).setGroup(renderGroup).onRenderUpdate((frame) => {
  syncSwell(frame)
  return swellMarginVal
})
const seaLevelDelta = uniform(0).setGroup(renderGroup).onRenderUpdate(() =>
  splitState.swell > 0.5 && Number.isFinite(waterField.seaLevel) ? splitState.level - waterField.seaLevel : 0,
)

/**
 * Run `body` with the live surface height over `pos`, only where a water surface is live this frame.
 * `at` is what the surface was made of there: its rest level, its depth and the sea's share of it.
 * `afloat`: `pos` belongs to something lying on the water, so its waves count however high that point of it stands;
 * its y is not read.
 */
export function withLiveSurface(pos: N, level: N | undefined, body: (surface: N, wet: N, at: { rest: N; depth: N; seaShare: N }) => void, afloat = false, bedWeight?: N): void {
  // A node of its own for each use: one shared by two blocks is declared in the first and missing in the second.
  const always = () => float(1).greaterThan(0.5)
  const managed = level !== undefined ? waterSplitParamsNode.w.greaterThan(0.5) : float(1).greaterThan(0.5)
  const active = level !== undefined ? select(managed, waterSplitParamsNode.x, float(1)) : waterSplitParamsNode.x
  const fieldLive = waterFieldParams.x.greaterThan(0.5).and(level !== undefined ? managed : float(1).greaterThan(0.5)).toVar()
  If(fieldLive.or(active.greaterThan(0.5)), () => {
    // The water this fragment belongs to: with the terrain's water field, the water under it, wherever
    // the camera is (#563); without one, the single plane set for the frame. Then that water's waves,
    // emitted once: the inland chop by its share, the sea's swell and surf by its share, each shoaled
    // by the depth there as the physics shoals them (deep water, or no field: whole).
    const baseLevel = (level !== undefined ? select(managed, waterSplitParamsNode.y, level) : waterSplitParamsNode.y).toVar()
    const wet = float(1).toVar(), depth = float(1e3).toVar(), seaShare = float(1).toVar()
    const wantSwell = (level !== undefined ? select(managed, waterSplitParamsNode.z, float(1)) : waterSplitParamsNode.z).toVar()
    If(fieldLive, () => {
      // Above every water in the world the fragment is in the air: no loads.
      wet.assign(0)
      wantSwell.assign(1)
      If(afloat ? always() : pos.y.lessThan(waterFieldParams.w.max(waterSplitParamsNode.y).add(waterSplitSwellMarginNode)), () => {
        const water = localWaterNode(vec2(pos.x, pos.z)).toVar()
        const rise = seaLevelDelta.mul(water.w)
        baseLevel.assign(water.y.add(rise))
        depth.assign(water.z.add(rise))
        // A floating leaf sees a weaker wave than the sea when the coarse
        // water field blends in a nearby bank (#1944).
        if (bedWeight) depth.assign(mix(depth, baseLevel.sub(triangleBed(pos.xz)), bedWeight.mul(water.w)))
        wet.assign(depth.greaterThan(0).toFloat())
        seaShare.assign(water.w)
        // Dry by the field, but the open leads of a frozen sea are here: flat water at the sea's level.
        If(waterSplitParamsNode.w.greaterThan(1.5).and(wet.lessThan(0.5)), () => {
          baseLevel.assign(waterSplitParamsNode.y); depth.assign(0); seaShare.assign(0); wet.assign(1)
        })
      })
    })
    const surface = float(-1e6).toVar()
    If(wet.greaterThan(0.5), () => {
      const waveOffset = float(0).toVar()
      // Skip the waves where the fragment is clear of the band they could reach either way.
      If(afloat ? always() : abs(pos.y.sub(baseLevel)).lessThan(waterSplitSwellMarginNode), () => {
        const xz = vec2(pos.x, pos.z)
        const inland = float(0).toVar(), sea = float(0).toVar()
        If(fieldLive.and(seaShare.lessThan(0.9999)), () => {
          inland.assign(inlandChopNode(xz).mul(shoalNode(depth, inlandShoal)))
        })
        // Skip the 10-sine swell when calm (sum <= 0.0001) or with no sea share here.
        If(wantSwell.greaterThan(0.5).and(waterSplitSwellMarginNode.greaterThan(1.0001)).and(seaShare.greaterThan(0.0001)), () => {
          sea.assign(swellHeightNode(xz, baseLevel).mul(select(fieldLive, shoalNode(depth, seaShoal), float(1))))
        })
        waveOffset.assign(inland.add(sea.sub(inland).mul(seaShare)))
      })
      surface.assign(baseLevel.add(waveOffset))
    })
    body(surface, wet, { rest: baseLevel, depth, seaShare })
  })
}

/** Metres `surfaceOffsetNode` reports above the surface where no water surface is live: far above any band. */
export const NO_SURFACE_OFFSET = 1e6

const surfaceOffsetLiveFn = Fn(([pos]: [N]) => {
  const out = vec2(0, NO_SURFACE_OFFSET).toVar()
  withLiveSurface(pos, undefined, (surf, wet) => {
    If(wet.greaterThan(0.5), () => { out.assign(vec2(1, pos.y.sub(surf))) })
  })
  return out
})

/**
 * Where a fragment is against the same surface `beyondSurfaceNode` splits on, whatever side the
 * camera is on: a vec2 of (1 where a water surface is live this frame, else 0; metres the
 * fragment is above that surface, NO_SURFACE_OFFSET where none is live). For a thing that
 * belongs to one side of the water by what it is, not by where it is seen from: a headlight
 * beam in the air stops at the water (cones.ts).
 */
export function surfaceOffsetNode(world: N, level?: N): N {
  if (level === undefined) return surfaceOffsetLiveFn(world)
  const compute = Fn(([pos]: [N]) => {
    const out = vec2(0, NO_SURFACE_OFFSET).toVar()
    withLiveSurface(pos, level, (surf, wet) => {
      If(wet.greaterThan(0.5), () => { out.assign(vec2(1, pos.y.sub(surf))) })
    })
    return out
  })
  return compute(world)
}

/** Per-fragment weight for either the near (camera-side) or far (beyond-water) half of a split batch.
 * Pass `'auto'` (with a single shared material between parent and beyond-water mesh attached via
 * `attachWaterHalf`) to select near/far per object so both halves share ONE GPU shader module and pipeline. */
export function waterHalfWeight(world: N, half: 'near' | 'far' | 'auto', level?: N): N {
  const beyond = beyondSurfaceNode(world, level)
  const isFar = half === 'auto'
    ? uniform(0).onObjectUpdate(({ object }: { object?: THREE.Object3D | null }) => (object?.userData?.waterFarHalf ? 1 : 0))
    : uniform(half === 'far' ? 1 : 0)
  return mix(float(1).sub(beyond), beyond, isFar)
}

/**
 * Attach a shared batch's beyond-water clone as a child so parent transforms and scene child counts
 * stay intact, while drawing before the water surface and skipping AcrossSurface whole-mesh flips.
 *
 * When `boundsRadius` is provided (for localized vehicle/plume meshes), `syncWaterHalves(cameraY)`
 * skips drawing the beyond-water clone whenever both the camera and the entire mesh sit cleanly on
 * the same side of the sea surface.
 */
export function attachWaterHalf(parent: THREE.Mesh, beyond: THREE.Mesh, baseOrder: number, boundsRadius?: number, extent?: WaterHalfExtent): () => void {
  parent.userData.splitAcrossWater = true
  beyond.userData.splitAcrossWater = true
  beyond.userData.waterFarHalf = true
  beyond.name = `${parent.name || 'fx'}-beyond-water`
  beyond.renderOrder = orderFor(baseOrder, true)
  beyond.frustumCulled = boundsRadius !== undefined ? parent.frustumCulled : false
  beyond.castShadow = false
  beyond.receiveShadow = parent.receiveShadow
  beyond.visible = hasWaterSplit()
  parent.add(beyond)
  const entry: TrackedHalf = { parent, beyond, boundsRadius, extent }
  trackedList.push(entry)
  halvesDirty = true
  return () => {
    const idx = trackedList.indexOf(entry)
    if (idx >= 0) trackedList.splice(idx, 1)
    beyond.removeFromParent()
  }
}

/**
 * Sync every attached beyond-water clone's visibility with whether a water surface is active.
 * Pass `cameraY` during live world rendering to cull localized far-side clones that lie wholly
 * on the camera's side of the sea; omit `cameraY` during covered precompile so every beyond-water
 * pipeline builds cleanly up front.
 */
export function syncWaterHalves(cameraY?: number): void {
  const active = hasWaterSplit()
  const count = trackedList.length
  if (!active || cameraY === undefined || !Number.isFinite(cameraY) || halvesHeld) {
    liveSide.drawAll = true
    if (!active && !lastSplitActive && !halvesDirty) return
    lastSplitActive = active
    halvesDirty = false
    for (let i = 0; i < count; i++) trackedList[i].beyond.visible = active
    return
  }
  lastSplitActive = true
  halvesDirty = false
  const margin = liveCullMargin()
  // An effect whose centre is over dry ground can still extend into a raised lake.
  // From air only cull effects above all water. From below, keep both halves:
  // height alone cannot tell whether the whole effect stays under the water.
  const field = waterField.live
  const hi = (field ? Math.max(waterField.maxLevel, splitState.level) : splitState.level) + margin
  const lo = splitState.level - margin
  const camAbove = field ? cameraInWater.value === 0 : cameraY > hi
  const camBelow = !field && cameraY < lo
  liveSide.drawAll = false; liveSide.above = camAbove; liveSide.below = camBelow
  liveSide.hi = hi; liveSide.lo = lo
  for (let i = 0; i < count; i++) {
    const entry = trackedList[i]
    const parent = entry.parent
    if (!parent.visible) continue
    const beyond = entry.beyond
    const boundsRadius = entry.boundsRadius
    // A world-space batch: its content's live height range (WaterHalfExtent), not its origin.
    if (entry.extent && (camAbove || camBelow)) {
      const want = farHalfWanted(entry.extent)
      if (beyond.visible !== want) beyond.visible = want
      continue
    }
    if (boundsRadius === undefined || (!camAbove && !camBelow)) {
      if (!beyond.visible) beyond.visible = true
      continue
    }
    let objY: number
    const p = parent.parent
    if (p === null || (p.parent === null && (p as { isScene?: boolean }).isScene && p.position.y === 0 && p.quaternion.x === 0 && p.quaternion.z === 0)) {
      objY = parent.position.y
    } else {
      parent.updateWorldMatrix(true, false)
      objY = parent.matrixWorld.elements[13]
    }
    const want = !(camAbove && objY - boundsRadius > hi) && !(camBelow && objY + boundsRadius < lo)
    if (beyond.visible !== want) beyond.visible = want
  }
}

/** CPU twin of the half weight, for tests: `cameraBelow` 0 or 1, `surface` the sea surface there. */
export function beyondSurface(y: number, surface: number, cameraBelow: number): number {
  const u = Math.min(1, Math.max(0, (SIDE_BAND - (y - surface)) / (2 * SIDE_BAND)))
  const below = u * u * (3 - 2 * u)
  return below + (1 - 2 * below) * cameraBelow
}

/**
 * Materials whose output carries the near or far half weight (`weighWaterHalf`): drawn once by a
 * mesh and once by its beyond-water clone, they add up to the thing drawn once.
 */
const weighedMaterials = new WeakSet<THREE.Material>()
/** True when `material` was given the per-pixel half weight by `weighWaterHalf`. */
export const isWaterHalfMaterial = (material: THREE.Material | THREE.Material[] | null | undefined): boolean =>
  !!material && !Array.isArray(material) && weighedMaterials.has(material)

/** Keep the split registration when a clone retains its source's weighted output graph. */
export function inheritWaterHalf(source: THREE.Material, clone: THREE.Material): void {
  if (weighedMaterials.has(source)) weighedMaterials.add(clone)
}

type WaterHalfBlend = 'additive' | 'premultiplied' | 'alpha'
/**
 * Shared weighed output nodes keyed by `(baseOutputNode, blendMode)` so per-vehicle materials
 * sharing a default or cached `fadeGlowWithWater` output node keep one Three.js program cache key.
 */
const weighedOutputs = new WeakMap<object, Partial<Record<WaterHalfBlend, N>>>()

/**
 * Give a see-through node material the per-pixel water half weight (issue 507), wrapping its final
 * output, so the mesh wearing it and a clone of it attached with `attachFollowingWaterHalf` each draw
 * their own side of the sea's surface, split per fragment instead of the whole mesh flipping at once.
 * How the weight applies follows the blend: additive scales the light; premultiplied (One,
 * OneMinusSrcAlpha) scales light and cover together, so the halves add up exactly; ordinary alpha
 * scales the cover. Call once, when the material is built, before it is first drawn or warmed: the
 * near and far halves then share this one material and its one pipeline.
 */
export function weighWaterHalf<M extends THREE.Material>(material: M): M {
  const m = material as unknown as { isNodeMaterial?: boolean; outputNode: N | null }
  if (!m.isNodeMaterial || !material.transparent || weighedMaterials.has(material)) return material
  const mode: WaterHalfBlend = material.blending === THREE.AdditiveBlending
    ? 'additive'
    : (material.blending === THREE.CustomBlending && material.blendSrc === THREE.OneFactor)
      ? 'premultiplied'
      : 'alpha'
  const base: N = m.outputNode ?? output
  let byMode = weighedOutputs.get(base)
  if (!byMode) {
    byMode = {}
    weighedOutputs.set(base, byMode)
  }
  let wrapped = byMode[mode]
  if (!wrapped) {
    const weight = waterHalfWeight(positionWorld, 'auto')
    wrapped = Fn(() => {
      const colour = vec4(base).toVar()
      const w = float(weight).toVar()
      if (mode === 'additive') return vec4(colour.rgb.mul(w), colour.a)
      if (mode === 'premultiplied') return colour.mul(w)
      return vec4(colour.rgb, colour.a.mul(w))
    })()
    byMode[mode] = wrapped
  }
  m.outputNode = wrapped
  weighedMaterials.add(material)
  return material
}

/**
 * A beyond-water clone for a mesh whose material changes over its life (a vehicle part the showroom
 * re-dresses at every shading tier, issue 507). The clone's material is the parent's, read live, so
 * it can never fall out of step with a tier change and shares the parent's pipeline. The split
 * applies only while the parent wears a material with the half weight (`weighWaterHalf`): otherwise
 * the clone draws nothing and the parent is sorted across the water as a whole, as before.
 * Clear of the water on the camera's side the clone is culled by `boundsRadius` (syncWaterHalves).
 */
export function attachFollowingWaterHalf(parent: THREE.Mesh, boundsRadius: number): () => void {
  const beyond = new THREE.Mesh(parent.geometry, parent.material)
  Object.defineProperty(beyond, 'material', { get: () => parent.material, set: () => {}, configurable: true })
  const detach = attachWaterHalf(parent, beyond, parent.renderOrder, boundsRadius)
  let shown = beyond.visible
  Object.defineProperty(beyond, 'visible', {
    get: () => shown && weighedMaterials.has(parent.material as THREE.Material),
    set: (v: boolean) => { shown = v },
    configurable: true,
  })
  // While split, the part keeps its own order: if the whole-mesh sort had moved it behind the
  // water before its material was weighted (a tier change mid crossing), it is moved back here.
  const base = parent.renderOrder
  Object.defineProperty(parent.userData, 'splitAcrossWater', {
    get: () => {
      const split = weighedMaterials.has(parent.material as THREE.Material)
      if (split && parent.renderOrder === base - BELOW_WATER_SHIFT) parent.renderOrder = base
      return split
    },
    set: () => {},
    configurable: true, enumerable: true,
  })
  return () => {
    detach()
    delete parent.userData.splitAcrossWater
  }
}
