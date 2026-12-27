import { wingScan } from '../../../shared/previewParams'
import { Fn, If, vec3, vec4 } from 'three/tsl'
import { WingTipAnchors } from './wingTips'
import { smoothBuggyWheel, distantBuggyBody, distantBuggyArm } from './buggyGeometry'
import { markRideInterior } from '../effects/rideVisibility'
import { BUGGY_TYRE_SEGMENTS, buggyTreadExtent } from './buggyTread'
import {hotExposureNode} from './hotExposure'
import { fastFractal3 } from '../effects/fastFractal'

import {addStatorGlow,applyShowroom,markReducedShowroomDetail,setRole} from './showroom'
import { DynamicMeshBatch } from './dynamicBatch'
import { createForceFieldState, forceField, hitForceFieldState, type ForceFieldState } from './forceField'
import { graphicsLevel, levelNumber, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import * as THREE from 'three/webgpu'
import { buggyBody } from '../buggygen/body'
import { drain, type SliceStep } from '../../core/sliced'
import { buggyHeadlights, headlightScale, headlightsEnabled, headlightBrightness, headlightDrl } from '../effects/headlights'
import { headlightCones } from '../effects/cones'
import { luminousEnergyNode, pickEnergyColor } from '../effects/energyTint'
import { params } from '../../../shared/params'
import { buildParts } from '../buggygen/parts'
import { buggyEntry, type BuggyEntry } from '../buggygen/entry'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { applyInlineRideFade } from '../effects/rideVisibility'
import { positionWorld } from 'three/tsl'
import { attribute, clamp, dot, float, length, min, normalView, positionViewDirection, sin, time, uniform, vec2 } from 'three/tsl'
import {isSharedGeometry,mergeStatic,mergedMaterial,mergedSurfaces,registerVehicleDetail,detailLevel} from './mergeStatic'
import type { BuggySkin } from './BuggySkin'
import { MotorSparks } from './motorSparks'
import { motorSparkAmount } from './motorDrive'
import { decorateBuggyDistance } from './buggyDistanceShading'

/** Axle mounts: Unity `axelPos`/`AxelPos` mirrored per wheel, z flipped to our -Z forward. */
const axleMounts = (x: number, y: number, z: number) =>
  [new THREE.Vector3(-x, y, -z), new THREE.Vector3(x, y, -z), new THREE.Vector3(-x, y, z), new THREE.Vector3(x, y, z)]

/**
 * Mira hub motor geometry, in the stator's own frame (wheel axle along X). The stator is a
 * wing across the hub whose two tips (z = +-STATOR_TIP) nearly touch the inside of the rotor
 * ring (inner radius about 0.344 m). Those tips are the interface points.
 */
const STATOR_TIP = .33
/** Halos sit just inside the open outer face of the hub, where a player can see them. */
const STATOR_FACE = .2
/** Length of the strut along its span (+Y in its own frame, narrow root at the origin). */
const STRUT_SPAN = .828
const INV_STRUT_SPAN = 1 / STRUT_SPAN

/**
 * Tail and brake lamps (#537). Calibrated for the chroma-aware soft-knee bloom overhaul so
 * running tail lamps cast a tasteful ruby halo at dusk, night, and dark underwater depths
 * while braking flares noticeably wider and brighter.
 */
const TAIL_LAMP = 6.5
/** The headlight lenses' glow at the old full brightness (setting 1). */
const HEAD_LAMP = new THREE.Color().setRGB(2.447059, 2.858824, 3)
/** Size of one cell of the wings' lattice (m): twice the canopy's, for a surface seen from further off. */
const WING_CELL = .24
const BRAKE_LAMP = 15.5

/** Small deterministic generator, so sparks do not differ between identical runs. */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * terra.buggy.prefab: the buggy at its true size (Lod scale 1). Axle mounts are the
 * prefab's AxelPos (.55, .15, 1.2); `rest` is where a wheel sits before the first frame.
 */
const LAYOUT = { mounts: axleMounts(.55, .15, 1.2), rest: new THREE.Vector3(1.1, -.2, 1.3) }

// A mesh by its flag rather than its constructor, which stays safe if two Three module
// instances meet in a merged preview.
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return (object as THREE.Mesh).isMesh === true
}

/** A generated piece as a shadowed mesh. Pieces arrive with their own normals (creases kept). */
function pieceMesh(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  if (!geometry.attributes.normal) geometry.computeVertexNormals()
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

/**
 * The body's lamp faces split into headlights (ahead of the centre, -Z) and tail lamps, which
 * need different emission. Normals are kept.
 */
function splitLamps(geometry: THREE.BufferGeometry): { head: THREE.BufferGeometry; tail: THREE.BufferGeometry } {
  const g = geometry.index ? geometry.toNonIndexed() : geometry
  const pos = g.attributes.position, nor = g.attributes.normal
  const head = { p: [] as number[], n: [] as number[] }, tail = { p: [] as number[], n: [] as number[] }
  for (let t = 0; t < pos.count; t += 3) {
    const out = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3 < 0 ? head : tail
    for (let k = t; k < t + 3; k++) {
      out.p.push(pos.getX(k), pos.getY(k), pos.getZ(k))
      if (nor) out.n.push(nor.getX(k), nor.getY(k), nor.getZ(k))
    }
  }
  const make = (o: typeof head) => {
    const b = new THREE.BufferGeometry()
    b.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3))
    if (nor) b.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3))
    return b
  }
  return { head: make(head), tail: make(tail) }
}

/**
 * Base colours (linear) of the body's surfaces, as the original model set them. Paint and
 * accent are repainted by setColors; trim (the cockpit tub) is the one role drawn in its own colour.
 */
const SURFACE_COLOUR: Record<string, [number, number, number]> = {
  paint: [.03, .07, .55], accent: [1, .35, .02], chrome: [.9, .92, .95], frame: [.012, .014, .018], trim: [.035, .038, .045],
}

/** Shock foot on the arm, in the arm's frame (from the original Shock node's extras). */
const SHOCK_FOOT: [number, number, number] = [0, .2, -.07]

/** A body source: anything that builds role-tagged `body` pieces (src/vehicles/buggygen/body.ts). */
export interface BuggyBodySource { build(detail: 0 | 1 | 2): { part: string; role: string; geometry: THREE.BufferGeometry }[] }

/** Geometries owned by the module-level buggy template caches; never disposed by a single skin. */
const sharedBuggyGeometries = new WeakSet<THREE.BufferGeometry>()

function release(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>()
  root.traverse(o => {
    if (isMesh(o)) {
      if (!sharedBuggyGeometries.has(o.geometry) && !isSharedGeometry(o.geometry)) geometries.add(o.geometry)
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (!m.userData?.sharedWingMaterial) materials.add(m)
    }
  })
  geometries.forEach(g => g.dispose())
  materials.forEach(m => m.dispose())
}

interface CachedStaticMesh {
  geometry: THREE.BufferGeometry
  name: string
  castShadow: boolean
  receiveShadow: boolean
  surfaceKeys?: string[]
  surfaceKey?: string
}

interface CachedMergedPart<K extends string> {
  geometry: THREE.BufferGeometry
  keys?: K[]
  key?: K
}

interface CachedWingTemplate {
  geometry: THREE.BufferGeometry
  base: Float32Array
}

interface CachedOutlineSeg {
  ax: number; ay: number; dx: number; dy: number
}

interface CachedBuggyTemplate {
  staticBodyMeshes: CachedStaticMesh[]
  canopyMeshes: { geometry: THREE.BufferGeometry; receiveShadow: boolean }[]
  stator: CachedMergedPart<'chrome' | 'frame'>
  strut: CachedMergedPart<'chrome' | 'accent' | 'frame'>
  shock: CachedMergedPart<'accent' | 'chrome'>
  shockTops: [number, number, number][]
  wings: CachedWingTemplate[]
  wingOutlineSegs: CachedOutlineSeg[]
  wingInvSpan: number
}

const buggyTemplateCache = new WeakMap<BuggyBodySource, CachedBuggyTemplate>()

function extractMergedPart<K extends string>(
  group: THREE.Group,
  shareGeometry: boolean,
): CachedMergedPart<K> {
  mergeStatic(group, true)
  const merged = group.children[0] as THREE.Mesh
  const geometry = merged.geometry
  if (shareGeometry) sharedBuggyGeometries.add(geometry)
  const mat = merged.material as THREE.Material
  const sources = mergedSurfaces.get(mat)
  const part: CachedMergedPart<K> = sources
    ? { geometry, keys: sources.map(s => s.userData.templateKey as K) }
    : { geometry, key: mat.userData.templateKey as K }
  mat.dispose()
  if (sources) for (const s of sources) s.dispose()
  return part
}

const getBuggyTemplate = (bodySource: BuggyBodySource): CachedBuggyTemplate => drain(buggyTemplateSteps(bodySource))

/** The template every buggy shares, a piece at a time: made behind the lobby before the first buggy (#866). */
export function* buggyTemplateSteps(bodySource: BuggyBodySource = buggyBody): Generator<SliceStep, CachedBuggyTemplate> {
  const cached = buggyTemplateCache.get(bodySource)
  if (cached) return cached

  const bodyPieces = bodySource.build(0).filter(p => p.part === 'body')
  yield
  const fitted = buildParts(0, bodyPieces.map(p => p.geometry))
  yield
  const pieces: { part: string; role: string; geometry: THREE.BufferGeometry }[] = [...bodyPieces, ...fitted.pieces]
  const of = (part: string) => pieces.filter(p => p.part === part)
  const tag = <T extends THREE.MeshStandardMaterial>(m: T, key: string): T => { m.userData.templateKey = key; return m }

  const dummySurfaces = new Map<string, THREE.MeshStandardMaterial>()
  const dummySurface = (key: string): THREE.MeshStandardMaterial => {
    let m = dummySurfaces.get(key)
    if (m) return m
    m = tag(new THREE.MeshStandardMaterial({ roughness: .36, metalness: .3 }), key)
    dummySurfaces.set(key, m)
    return m
  }
  const body = new THREE.Group()
  for (const p of [...of('body'), ...of('sockets'), ...of('interior')]) {
    if (p.role === 'lamp') {
      const { head, tail } = splitLamps(p.geometry)
      if (head.attributes.position.count) body.add(pieceMesh(head, dummySurface('headlight')))
      else head.dispose()
      if (tail.attributes.position.count) body.add(pieceMesh(tail, dummySurface('taillight')))
      else tail.dispose()
      p.geometry.dispose()
    } else body.add(pieceMesh(p.geometry, dummySurface(p.role)))
  }
  const staticBody = new THREE.Group()
  staticBody.add(body)
  mergeStatic(staticBody, true)
  const staticBodyMeshes: CachedStaticMesh[] = []
  staticBody.traverse(o => {
    if (!isMesh(o)) return
    sharedBuggyGeometries.add(o.geometry)
    const mat = o.material as THREE.Material
    const sources = mergedSurfaces.get(mat)
    staticBodyMeshes.push(sources
      ? { geometry: o.geometry, name: o.name, castShadow: o.castShadow, receiveShadow: o.receiveShadow, surfaceKeys: sources.map(s => s.userData.templateKey as string) }
      : { geometry: o.geometry, name: o.name, castShadow: o.castShadow, receiveShadow: o.receiveShadow, surfaceKey: mat.userData.templateKey as string })
    mat.dispose()
  })
  for (const m of dummySurfaces.values()) m.dispose()
  yield

  const dummyGlass = new THREE.MeshStandardMaterial({ color: 0x192c44, metalness: .65, roughness: .18 })
  dummyGlass.userData.separate = true
  const canopy = new THREE.Group()
  for (const p of of('canopy')) canopy.add(pieceMesh(p.geometry, dummyGlass))
  mergeStatic(canopy, true)
  const canopyMeshes: { geometry: THREE.BufferGeometry; receiveShadow: boolean }[] = []
  canopy.traverse(o => {
    if (!isMesh(o)) return
    sharedBuggyGeometries.add(o.geometry)
    canopyMeshes.push({ geometry: o.geometry, receiveShadow: o.receiveShadow })
  })
  dummyGlass.dispose()

  const statorGroup = new THREE.Group()
  for (const p of of('stator')) {
    const key = p.role === 'chrome' ? 'chrome' : 'frame'
    statorGroup.add(pieceMesh(p.geometry, tag(new THREE.MeshStandardMaterial(), key)))
  }
  const stator = extractMergedPart<'chrome' | 'frame'>(statorGroup, false)

  const strutGroup = new THREE.Group()
  for (const p of of('strut')) {
    const key = p.role === 'chrome' ? 'chrome' : p.role === 'accent' ? 'accent' : 'frame'
    strutGroup.add(pieceMesh(p.geometry, tag(new THREE.MeshStandardMaterial(), key)))
  }
  const strut = extractMergedPart<'chrome' | 'accent' | 'frame'>(strutGroup, true)

  const shockGroup = new THREE.Group()
  for (const p of of('shock')) {
    const key = p.role === 'accent' ? 'accent' : 'chrome'
    shockGroup.add(pieceMesh(p.geometry, tag(new THREE.MeshStandardMaterial(), key)))
  }
  const shock = extractMergedPart<'accent' | 'chrome'>(shockGroup, true)

  yield
  const wingGroup = new THREE.Group()
  for (const p of of('wings')) wingGroup.add(pieceMesh(p.geometry, new THREE.MeshStandardMaterial()))
  mergeStatic(wingGroup, true)
  const wingMeshes: THREE.Mesh[] = []
  wingGroup.traverse(o => { if (isMesh(o)) wingMeshes.push(o) })
  const outline = planformOutline(wingMeshes)
  const wings: CachedWingTemplate[] = []
  for (const o of wingMeshes) {
    const pos = o.geometry.attributes.position, plan = new Float32Array(pos.count * 2)
    for (let i = 0; i < pos.count; i++) { plan[i * 2] = Math.abs(pos.getX(i)); plan[i * 2 + 1] = pos.getZ(i) }
    o.geometry.setAttribute('wingPlan', new THREE.BufferAttribute(plan, 2))
    wings.push({ geometry: o.geometry, base: new Float32Array(pos.array) })
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose()
  }
  const wingOutlineSegs: CachedOutlineSeg[] = []
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length]
    if (a.x < .05 && b.x < .05) continue
    const dx = b.x - a.x, dy = b.y - a.y
    wingOutlineSegs.push({ ax: a.x, ay: a.y, dx, dy })
  }
  const wingInvSpan = 1 / Math.max(0.001, ...outline.map(point => point.x))

  const template: CachedBuggyTemplate = {
    staticBodyMeshes,
    canopyMeshes,
    stator,
    strut,
    shock,
    shockTops: fitted.shockTops,
    wings,
    wingOutlineSegs,
    wingInvSpan,
  }
  buggyTemplateCache.set(bodySource, template)
  return template
}

const sharedWheelGeometryCache = new Map<number, THREE.BufferGeometry>()
function getSharedWheelGeometry(segments: number): THREE.BufferGeometry {
  let g = sharedWheelGeometryCache.get(segments)
  if (!g) {
    const group = smoothBuggyWheel(segments)
    const mesh = group.children[0] as THREE.Mesh
    g = mesh.geometry
    sharedBuggyGeometries.add(g)
    const mat = mesh.material as THREE.Material
    const sources = mergedSurfaces.get(mat)
    mat.dispose()
    if (sources) for (const s of sources) s.dispose()
    sharedWheelGeometryCache.set(segments, g)
  }
  return g
}
function createWheelMaterial(): THREE.MeshStandardNodeMaterial {
  return mergedMaterial([
    setRole(new THREE.MeshStandardMaterial({ color: 0x171b20 }), 'tyre'),
    setRole(new THREE.MeshStandardMaterial({ color: 0xc4ccd6 }), 'chrome'),
  ])
}

let sharedMidArmGeometry: THREE.BufferGeometry | undefined
function getSharedMidArmGeometry(): THREE.BufferGeometry {
  if (!sharedMidArmGeometry) {
    const mesh = distantBuggyArm()
    sharedMidArmGeometry = mesh.geometry
    sharedBuggyGeometries.add(sharedMidArmGeometry)
    const mat = mesh.material as THREE.Material
    const sources = mergedSurfaces.get(mat)
    mat.dispose()
    if (sources) for (const s of sources) s.dispose()
  }
  return sharedMidArmGeometry
}
function createMidArmMaterial(): THREE.MeshStandardNodeMaterial {
  return mergedMaterial([
    setRole(new THREE.MeshStandardMaterial({ color: 0x23272d }), 'frame'),
    setRole(new THREE.MeshStandardMaterial({ color: 0xc4ccd6 }), 'chrome'),
  ])
}

interface WingLookState {
  readonly accentColor: THREE.Color
  readonly scanOpen: { value: number }
}

const DEFAULT_WING_LOOK: WingLookState = { accentColor: new THREE.Color(0x49e6ff), scanOpen: { value: 1 } }

/** Pure point-to-segment squared distance helper shared across all wing outline edges (#151, #445). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wingSegDistSq = Fn(([pv, seg]: [any, any]) => {
  const ap = pv.sub(seg.xy)
  const d = seg.zw
  const t = clamp(dot(ap, d).div(dot(d, d).max(1e-6)), 0, 1)
  const q = ap.sub(d.mul(t))
  return dot(q, q)
}).setLayout({
  name: 'wingSegDistSq',
  type: 'float',
  inputs: [
    { name: 'pv', type: 'vec2' },
    { name: 'seg', type: 'vec4' },
  ],
})

/** Pure smooth Hermite step helper shared across wing outline and scan-open transitions (#151, #445). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wingHermite = Fn(([x, e0, invSpanArg]: [any, any, any]) => {
  const t = clamp(x.sub(e0).mul(invSpanArg), 0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}).setLayout({
  name: 'wingHermite',
  type: 'float',
  inputs: [
    { name: 'x', type: 'float' },
    { name: 'e0', type: 'float' },
    { name: 'invSpanArg', type: 'float' },
  ],
})

/** Pooled single-pass buggy wing material keyed by `(contact, outlineKey)` so all buggies share 1 pipeline instead of 2 per buggy. */
const sharedWingMaterialPool = new Map<string, THREE.MeshBasicNodeMaterial>()

function getSharedWingMaterial(
  outlineSegs: readonly { ax: number; ay: number; dx: number; dy: number }[],
  invSpan: number,
  contact: boolean,
): THREE.MeshBasicNodeMaterial {
  const key = `${contact ? 1 : 0}:${invSpan.toFixed(4)}:${outlineSegs.map(s => `${s.ax.toFixed(3)},${s.ay.toFixed(3)},${s.dx.toFixed(3)},${s.dy.toFixed(3)}`).join(';')}`
  const existing = sharedWingMaterialPool.get(key)
  if (existing) return existing
  const p = attribute<'vec2'>('wingPlan', 'vec2')
  const readLook = (object: THREE.Object3D | null | undefined) =>
    (object?.userData?.wingLook as WingLookState | undefined) ?? DEFAULT_WING_LOOK
  const scanOpen = uniform(1).onObjectUpdate(({ object }) => readLook(object).scanOpen.value)
  const energyColor = uniform(DEFAULT_WING_LOOK.accentColor).onObjectUpdate(({ object }) => readLook(object).accentColor)
  const hermite = (x: THREE.Node<'float'>, e0: number, invSpanArg: number): THREE.Node<'float'> =>
    wingHermite(x, float(e0), float(invSpanArg)) as unknown as THREE.Node<'float'>
  const invHermite = (x: THREE.Node<'float'>, e1: number, invSpanArg: number): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpanArg))
  const outlineRim = () => {
    // Accumulate squared distance via shared pure `wingSegDistSq` helper; skip sqrt() and smoothstep() on wing interior (> 0.45 m from rim).
    const pv = p.toVar()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let distSq: any = float(1e8)
    for (let i = 0; i < outlineSegs.length; i++) {
      const s = outlineSegs[i]
      distSq = min(distSq, wingSegDistSq(pv, vec4(s.ax, s.ay, s.dx, s.dy)))
    }
    const d2 = distSq.toVar()
    const out = vec2(0, 0).toVar() // (edge, rim)
    If(d2.lessThan(0.2025), () => {
      const dist = d2.sqrt()
      const edge = invHermite(dist, 0, 1 / .45)
      const rim = float(0).toVar()
      If(d2.lessThan(0.0064), () => { rim.assign(invHermite(dist, 0, 12.5)) })
      out.assign(vec2(edge, rim))
    })
    return out
  }
  const field = forceField({ cell: WING_CELL, contact, perObject: true })
  const vWingFlowPhase = p.y.mul(2.2).add(p.x.mul(.35)).add(time.mul(3)).toVarying('vWingFlowPhase')
  // Long along the flow, fine across it, and carried aft at the old band's pace (#825).
  const vWingThread = vec3(p.x.mul(2.4), p.y.mul(.32).add(time.mul(.6)), time.mul(.16)).toVarying('vWingThread')
  // Single-pass wing evaluation: evaluates outlineRim, fresnel, flow, scanOpen, and waterHalfWeight
  // once, returning (eg, hotOut, energyA, tintA) for unified premultiplied-alpha compositing (#151, #445).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wingEval = Fn(([w, lat, ct]: [any, any, any]) => {
    const out = vec4(0).toVar() // (energyGlow, scanHot, energyAlpha, tintAlpha)
    If(w.greaterThan(0.001), () => {
      const er = outlineRim().toVar()
      const edge = er.x
      const rim = er.y
      const fg = field.grazing.toVar()
      const fresnel = fg.mul(fg).mul(fg.sqrt())
      const fb = sin(vWingFlowPhase).mul(.5).add(.5).toVar()
      const fb2 = fb.mul(fb).toVar()
      const thread = float(1).sub(fastFractal3(vWingThread, 2, 2.3, .5).abs().mul(2.6)).clamp(0, 1).toVar()
      const strand = thread.mul(thread).toVar()
      // The old band still passes; what it lights now is the threads, and a little of the sheet.
      const flow = fb2.mul(fb2).mul(fb2).mul(strand.mul(1.1).add(.3)).add(strand.mul(.2)).toVar()
      const absb = field.absorb.toVar()
      const lattice = lat.mul(flow.mul(.55).add(absb.mul(2.5)).add(.12))
      const glow = edge.mul(strand.mul(.6).add(.75)).add(rim.mul(strand.mul(1.1).add(1.4))).add(flow.mul(.3)).add(fresnel.mul(.9)).add(lattice).add(ct.mul(2.6)).add(absb.mul(1.6)).add(.02)
      const ta = clamp(edge.mul(.45).add(rim.mul(.35)).add(flow.mul(.08)).add(fresnel.mul(.3)).add(ct.mul(.35)).add(absb.mul(.25)).add(.05), 0, .8)
      const cover = float(1).toVar()
      const hotOut = float(0).toVar()
      const afterOut = float(0).toVar()
      If(scanOpen.lessThan(0.999), () => {
        const wobble = sin(p.y.mul(4).add(time.mul(3))).mul(.008)
        const behind = scanOpen.mul(1.12).sub(.06).sub(p.x.mul(invSpan)).add(wobble).toVar()
        cover.assign(0)
        If(behind.greaterThan(-.018), () => {
          If(behind.lessThan(.018), () => { cover.assign(hermite(behind, -.018, 1 / .036)) }).Else(() => { cover.assign(1) })
        })
        If(behind.greaterThan(-0.035).and(behind.lessThan(0.24)), () => {
          const fade = float(1).toVar()
          If(scanOpen.greaterThan(.88), () => { fade.assign(invHermite(scanOpen, .88, 1 / .119)) })
          const hot = float(0).toVar()
          const bAbs = behind.abs().toVar()
          If(bAbs.lessThan(.035), () => { hot.assign(invHermite(bAbs, 0, 1 / .035)) })
          const fresh = float(0).toVar()
          If(behind.lessThan(.09), () => {
            If(behind.greaterThan(0), () => { fresh.assign(invHermite(behind, 0, 1 / .09)) }).Else(() => { fresh.assign(1) })
          })
          const trail = float(1).toVar()
          If(behind.greaterThan(0), () => { trail.assign(invHermite(behind, 0, 1 / .24)) })
          hotOut.assign(hot.mul(fade))
          afterOut.assign(fresh.mul(.5).add(lat.mul(trail)).mul(fade))
        })
      })
      const eg = glow.add(hotOut).add(afterOut).toVar()
      const cw = cover.mul(w).toVar()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const energyA: any = clamp(eg, 0, 1).mul(cw)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tintA: any = ta.mul(cw)
      out.assign(vec4(eg, hotOut, energyA, tintA))
    })
    return out
  })
  const wingExp = hotExposureNode()
  const wingEnergyCol = energyColor.mul(wingExp).mul(float(1).add(luminousEnergyNode().mul(0.45)))
  const wingTintCol = energyColor.mul(.55).mul(wingExp)
  // Unified single-pass premultiplied blend: dst = (tintCol * tintA + energyCol * energyA) * 1 + dst * (1 - tintA),
  // matching the former NormalBlending tint underlay + AdditiveBlending energy pass in one pipeline and draw.
  // premultipliedAlpha stays false so Three.js does not premultiply colorNode by opacityNode a second time.
  const wing = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    premultipliedAlpha: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  })
  wing.name = 'buggy-wing-energy'
  wing.fog = false
  wing.forceSinglePass = true
  const res = wingEval(waterHalfWeight(positionWorld, 'auto'), field.lattice, field.contact).toVar()
  wing.colorNode = wingTintCol.mul(res.w).add(wingEnergyCol.mul(res.x).add(wingExp.mul(res.y)).mul(res.z))
  wing.opacityNode = res.w
  wing.userData.cloudedTransparency = true
  fadeGlowWithWater(wing, 'premultiplied')
  applyInlineRideFade(wing, 'premultiplied')
  wing.userData.sharedWingMaterial = true

  sharedWingMaterialPool.set(key, wing)
  return wing
}

/** Mira VhiclBuggy.cs 112-128: scale during deployment, then flex the original vertices. */
export function wingVertexMira(x: number, y: number, z: number, open: number, steer: number, pitch: number): [number, number, number] {
  open = THREE.MathUtils.clamp(open, 0, 1)
  if (open < 1) return [x * open, y * open, z]
  // Evaluate in Unity components (z forward, x mirrored by our 180 degree turn), as the original.
  const ux = -x, uz = -z
  let t = uz * ((steer * .05) + (pitch * .05 * (ux > 0 ? -1 : 1)))
  t *= Math.abs(ux) / 10
  t += ux * (pitch * .01)
  const sinT = Math.sin(t), cosT = Math.cos(t)
  const nx = y * sinT + ux * cosT
  return [-nx, y * cosT - nx * sinT, z]
}

/** Allocation-free writer for per-frame wing flex updates with hoisted steer/pitch terms. */
function wingVertexMiraInto(
  x: number, y: number, z: number, open: number, steerTerm: number, pitchTerm: number, pitchBend: number,
  out: THREE.TypedArray, offset: number,
): void {
  if (open < 1) { out[offset] = x * open; out[offset + 1] = y * open; out[offset + 2] = z; return }
  const ux = -x, uz = -z
  let t = uz * (steerTerm + (ux > 0 ? -pitchTerm : pitchTerm))
  t *= Math.abs(ux) * 0.1
  t += ux * pitchBend
  const sinT = Math.sin(t), cosT = Math.cos(t)
  const nx = y * sinT + ux * cosT
  out[offset] = -nx
  out[offset + 1] = y * cosT - nx * sinT
  out[offset + 2] = z
}

/** Convex outline of the wing planform in (|x|, z), so both mirrored halves share it. */
function planformOutline(meshes: THREE.Mesh[]): THREE.Vector2[] {
  const pts: THREE.Vector2[] = []
  for (const o of meshes) {
    const pos = o.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) pts.push(new THREE.Vector2(Math.abs(pos.getX(i)), pos.getZ(i)))
  }
  // Andrew's monotone chain.
  pts.sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (o: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: THREE.Vector2[] = [], upper: THREE.Vector2[] = []
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p) }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p) }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

/** Reused per frame so setWheel and setDrive allocate nothing. */
const scratch = {
  matrix: new THREE.Matrix4(), shock: new THREE.Matrix4(), foot: new THREE.Vector3(), axis: new THREE.Vector3(), side: new THREE.Vector3(), span: new THREE.Vector3(), thick: new THREE.Vector3(), chord: new THREE.Vector3(),
  point: new THREE.Vector3(), velocity: new THREE.Vector3(), color: new THREE.Color(), white: new THREE.Color(1, 1, 1), dt: 0, now: 0,
}

/**
 * The Mira buggy: body, fittings, canopy, cockpit tub, suspension, hub stators and flight wings,
 * all generated in code (src/vehicles/buggygen) with no model file. The body comes from
 * buggygen/body.ts (the control cage); the parts are fitted to that body and supply the shock
 * anchors. Built one microtask after construction so the vehicle has attached `object` first:
 * detail switching registers through its parent (registerVehicleDetail).
 */
export class MiraBuggySkin implements BuggySkin {
  readonly object = new THREE.Group()
  entry?: BuggyEntry
  readonly ready: Promise<void>
  /** The lamps are emissive faces of the body mesh (see build). */
  readonly ownLamps = true
  private disposed = false
  private detachDetail=()=>{}
  private detachShowroom=()=>{}
  private tyreBatch?: THREE.InstancedMesh
  private midTyres?: THREE.InstancedMesh
  private midArms?: DynamicMeshBatch
  private readonly distantBodies: THREE.Group[] = []
  /** Spinning part of each wheel (tyre and rotor ring). The wheel group itself only steers. */
  private readonly rollers = Array.from({length: 4}, () => new THREE.Group())
  // Mira hub motors: wing struts, stators (near and far detail), glow and sparks.
  private struts?: DynamicMeshBatch
  /**
   * Shock absorbers, one per wheel: each runs from its foot on the swinging arm (`shockFoot`,
   * in the arm's frame) to an anchor fixed inside the body (`shockTops`), and is scaled along
   * its length, so the spring closes up as the wheel rises. The parts supply the tops.
   */
  private shocks?: DynamicMeshBatch
  private readonly shockFoot = new THREE.Vector3()
  private readonly shockTops: THREE.Vector3[] = []
  private stators: THREE.InstancedMesh[] = []
  /** Per wheel emissive colour of the stator tips, premultiplied by effort. */
  private readonly statorGlow = new THREE.InstancedBufferAttribute(new Float32Array(12), 3).setUsage(THREE.StreamDrawUsage)
  private sparks?: MotorSparks
  private sparksAllowed = true
  private readonly effort = [0, 0, 0, 0]
  private readonly regen = [false, false, false, false]
  private readonly lastSpin = [0, 0, 0, 0]
  private readonly spinRate = [0, 0, 0, 0]
  private readonly sparkDebt = [0, 0, 0, 0]
  private readonly lastWheelPose = new Float64Array(4 * 5).fill(NaN)
  private cachedSpinAngle = NaN
  private cachedSpinCos = 1
  private cachedSpinSin = 0
  private cachedSteerAngle = NaN
  private cachedSteerCos = 1
  private cachedSteerSin = 0
  private readonly lastHaloOn = [true, true, true, true]
  private lastDriveTime = -1
  private readonly start = performance.now()
  private readonly random = mulberry32(0x5e3d)
  private readonly strutRest: number
  /** Emissive colour shared with the merged body (and its far LOD). */
  private tailLamps?: THREE.Color
  /** The headlight lenses' glow: HEAD_LAMP times the headlight setting (effects/headlights.ts), kept current by unlistenLamps. */
  private headLamps?: THREE.Color
  private headlightsOn = true
  private lampNight = 1
  private lampFade?: number
  /** Follows the headlight setting and active headlight state while this skin lives; removed in dispose. */
  private updateHeadLamps() {
    const level = this.lampFade ?? ((headlightsEnabled.value || headlightCones.value > 0) ? this.lampNight : 0)
    const drlParam = Math.max(0, headlightDrl.value)
    const switched = this.lampFade !== undefined ? this.lampFade > 0 : (headlightsEnabled.value || headlightCones.value > 0)
    // Always-on HDR DRL floor (HEAD_LAMP ~2.86 * 4.5 = ~12.9 -> clears bloom in daylight),
    // brightening further at night; setting light.headlightDrl = 0 restores night-only lamps.
    const gain = drlParam > 0 && switched
      ? 4.5 * drlParam + (5.5 - 4.5 * drlParam) * level
      : level * headlightScale().lamp * headlightBrightness.value
    this.headLamps?.copy(HEAD_LAMP).multiplyScalar(this.headlightsOn ? gain : 0)
  }
  private readonly unlistenLamps = params.onChange(id => {
    if (id === buggyHeadlights.def.id || id === headlightsEnabled.def.id || id === headlightBrightness.def.id || id === headlightCones.def.id || id === headlightDrl.def.id) this.updateHeadLamps()
  })
  private bodyColor = new THREE.Color(0x1768b4)
  private accentColor = new THREE.Color(0x49e6ff)
  private wingEnergyColor = new THREE.Color(0x49e6ff)
  private readonly bodyMaterials: THREE.MeshStandardMaterial[] = []
  private readonly accentMaterials: THREE.MeshStandardMaterial[] = []
  private readonly scanOpen = { value: 1 }
  private readonly wingLook: WingLookState = { accentColor: this.wingEnergyColor, scanOpen: this.scanOpen }
  private readonly wingFieldState: ForceFieldState = createForceFieldState()
  private readonly wheels = Array.from({length: 4}, () => new THREE.Group())
  /** Wheel scale from setTyreScale: width along the axle (x), radius in y and z. */
  private readonly tyreScale = new THREE.Vector3(1, 1, 1)
  private wings: { mesh: THREE.Mesh; base: Float32Array }[] = []
  private wingInput = [0, 0, 0]
  private readonly wingTips: WingTipAnchors[] = []
  private readonly tipPoint = new THREE.Vector3()
  private wingMesh?: THREE.Mesh
  private readonly detachWaterHalves: (() => void)[] = []

  constructor(private readonly bodySource: BuggyBodySource = buggyBody) {
    // Scripts find the skin by this name (tools/velocity-isolate.mjs).
    this.object.name = 'mira buggy skin'
    const r0 = LAYOUT.rest, m0 = LAYOUT.mounts[3]
    const dx0 = r0.x - m0.x, dy0 = r0.y - m0.y, dz0 = r0.z - m0.z
    this.strutRest = Math.sqrt(dx0 * dx0 + dy0 * dy0 + dz0 * dz0)
    this.wheels.forEach((w, i) => {
      this.object.add(w)
      w.add(this.rollers[i])

      const r = LAYOUT.rest
      this.setWheel(i, new THREE.Vector3(i % 2 ? r.x : -r.x, r.y, i < 2 ? -r.z : r.z), 0, 0)
    })
    this.object.visible = false
    this.ready = Promise.resolve().then(() => this.build())
  }

  private build(): void {
    if (this.disposed) return
    // The body and fitted parts are built and merged once per bodySource, then reused across every
    // buggy skin (player and bots) with per-vehicle materials so colours and lamps stay independent.
    const template = getBuggyTemplate(this.bodySource)
    // Body, fittings (skid plate, swellings, headlight lenses) and the cockpit tub: one material
    // per surface, each tagged with its role for the shared shading.
    const surfaces = new Map<string, THREE.MeshStandardMaterial>()
    const surface = (key: string): THREE.MeshStandardMaterial => {
      let m = surfaces.get(key)
      if (m) return m
      m = new THREE.MeshStandardMaterial({roughness: .36, metalness: .3})
      m.name = key
      const colour = SURFACE_COLOUR[key]
      if (colour) m.color.setRGB(...colour)
      if (key === 'paint') { this.bodyMaterials.push(m); setRole(m, 'paint') }
      else if (key === 'accent') { this.accentMaterials.push(m); setRole(m, 'accent') }
      else if (key === 'chrome') setRole(m, 'chrome')
      // Scoop interiors, socket wells: dark structural metal.
      else if (key === 'frame') { setRole(m, 'frame'); this.trimMaterials.push(m) }
      // Emission from terra.buggy.prefab; values above 1 are deliberate (no bloom here, so they
      // survive tone mapping as a hot core). addNightReadability later scales emission by
      // hotExposureNode, as the effects lamps use hotExposureDim, so they do not bleach under the
      // night exposure. mergeStatic reads the emissive Color by reference, so setLights can
      // change it after the merge.
      else if (key === 'headlight') { setRole(m, 'lamp'); m.color.set(0xe8f0ff); m.metalness = 0; this.headLamps = m.emissive; this.updateHeadLamps() }
      else if (key === 'taillight') { setRole(m, 'lamp'); m.color.set(0x400000); m.emissive.setRGB(TAIL_LAMP, 0, 0); m.metalness = 0; this.tailLamps = m.emissive }
      // The cockpit tub (buggygen/parts/interior.ts): matte, so it takes no highlight and stays
      // quiet from the seat (the owner, 4 December 2026, #213). Trim keeps its own numbers.
      else { setRole(m, 'trim'); m.roughness = 1; m.metalness = 0; if (key === 'trim') this.trimMaterials.push(m) }
      surfaces.set(key, m)
      return m
    }
    const staticBody = new THREE.Group()
    this.object.add(staticBody)
    for (const entry of template.staticBodyMeshes) {
      const mat = entry.surfaceKeys ? mergedMaterial(entry.surfaceKeys.map(surface)) : surface(entry.surfaceKey!)
      const mesh = new THREE.Mesh(entry.geometry, mat)
      mesh.name = entry.name
      mesh.castShadow = entry.castShadow
      mesh.receiveShadow = entry.receiveShadow
      staticBody.add(mesh)
    }
    // The cockpit tub fades in ride view without a wire: the outline is the shell's (issue 653).
    markRideInterior(staticBody, m => m.name === 'trim')
    // The canopy is one mesh, both halves, already in place: the shared force field. It stays
    // out of the body merge (one draw of its own), so the showroom tiers can blend it.
    const glass = setRole(new THREE.MeshStandardMaterial({color: 0x192c44, metalness: .65, roughness: .18}), 'canopy'); glass.name = 'Cockpit'; glass.userData.separate = true
    const canopy = new THREE.Group()
    for (const entry of template.canopyMeshes) {
      const mesh = new THREE.Mesh(entry.geometry, glass)
      mesh.name = 'Canopy'
      mesh.castShadow = false
      mesh.receiveShadow = entry.receiveShadow
      canopy.add(mesh)
    }
    // The force field stays in view from the seat: MiraBuggy sets userData.cockpit on the
    // vehicle, which tells the ride camera to hide nothing.
    // Transparent canopy glass never casts opaque shadows (matches HoverBody and Tank).
    canopy.name = 'Canopy'
    this.object.add(canopy)
    this.entry = buggyEntry(canopy)
    this.tyreBatch = new THREE.InstancedMesh(getSharedWheelGeometry(BUGGY_TYRE_SEGMENTS), createWheelMaterial(), 4)
    this.tyreBatch.name = 'Smooth tyres and chrome rings'
    this.tyreBatch.castShadow = this.tyreBatch.receiveShadow = true
    this.tyreBatch.frustumCulled = false
    this.tyreBatch.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.object.add(this.tyreBatch)
    this.buildHubMotors(template)
    const midBody = distantBuggyBody(this.bodyColor, this.accentColor, false)
    const farBody = distantBuggyBody(this.bodyColor, this.accentColor, true)
    this.object.add(midBody, farBody)
    this.distantBodies.push(midBody, farBody)
    this.midTyres = new THREE.InstancedMesh(getSharedWheelGeometry(12), createWheelMaterial(), 4)
    this.midTyres.name = 'Mid tyres'; this.midTyres.frustumCulled = false
    // Shadows land on the mid detail as on the full one (the near tyres): the same shader as theirs.
    this.midTyres.receiveShadow = true
    this.midTyres.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.midArms = new DynamicMeshBatch(getSharedMidArmGeometry(), createMidArmMaterial(), 4)
    this.midArms.name = 'Mid suspension'; this.midArms.frustumCulled = false
    this.midArms.castShadow = false; this.midArms.receiveShadow = true
    this.object.add(this.midTyres, this.midArms)
    midBody.visible = farBody.visible = this.midTyres.visible = this.midArms.visible = false
    this.wheels.forEach((w, i) => this.setWheel(i, w.position, w.rotation.y, this.rollers[i].rotation.x))
    // Both flight wings deform by vertex position, so they share one cached outline and clone only
    // their deformable vertex buffers per buggy.
    const wingGroup = new THREE.Group()
    const wingMat = getSharedWingMaterial(template.wingOutlineSegs, template.wingInvSpan, levelNumber(graphicsLevel.value) >= 2)
    for (const entry of template.wings) {
      const geom = entry.geometry.clone()
      const o = new THREE.Mesh(geom, wingMat)
      o.castShadow = false; o.receiveShadow = false; o.renderOrder = 0
      o.userData.wingLook = this.wingLook; o.userData.forceFieldState = this.wingFieldState
      const oBeyond = new THREE.Mesh(geom, wingMat)
      oBeyond.userData.wingLook = this.wingLook; oBeyond.userData.forceFieldState = this.wingFieldState
      this.detachWaterHalves.push(attachWaterHalf(o, oBeyond, 0, 6))
      this.coveredWingMeshes.push(o, oBeyond)
      this.wings.push({mesh: o, base: entry.base})
      ;(geom.attributes.position as THREE.BufferAttribute).setUsage(THREE.StreamDrawUsage)
      ;(geom.attributes.normal as THREE.BufferAttribute | undefined)?.setUsage(THREE.StreamDrawUsage)
      this.wingMesh = o
      this.wingTips.push(new WingTipAnchors(o))
      wingGroup.add(o)
    }
    this.object.add(wingGroup)
    this.setColors(this.bodyColor, this.accentColor, this.hasTrim ? this.trimColor : undefined)
    this.setWings(this.wingInput[0], this.wingInput[1], this.wingInput[2])
    const shadows:THREE.Mesh[]=[];this.object.traverse(o=>{if(o instanceof THREE.Mesh&&o.castShadow)shadows.push(o)})
    let lastDetail: 0 | 1 | 2 = 0
    let prevDetail: -1 | 0 | 1 | 2 = -1
    let prevStruts: boolean | null = null
    let prevFineSub: boolean | null = null
    let prevCast: boolean | null = null
    let prevTyreCast: boolean | null = null
    this.detachDetail=registerVehicleDetail(this.object,(distance,remote,level)=>{
      this.isRemote = remote
      lastDetail = detailLevel(distance, remote, lastDetail)
      const near = lastDetail === 0, mid = lastDetail === 1
      const isMobile = resolvedQualityProfile() === 'mobile'
      // Suspension arms are sub-pixel beyond 12 m (mobile) / 30 m (desktop) on remote buggies;
      // coil shocks and interior wheel-hub stators drop even earlier (8 m on mobile).
      const showStruts = near && (!remote || distance < (isMobile ? 12 : 30))
      const showFineSub = near && (!remote || distance < (isMobile ? 8 : 30))
      const showMidArms = mid && (!remote || !isMobile)
      const detailChanged = lastDetail !== prevDetail || showStruts !== prevStruts || showFineSub !== prevFineSub
      if (detailChanged) {
        prevDetail = lastDetail
        prevStruts = showStruts
        prevFineSub = showFineSub
        staticBody.visible = canopy.visible = wingGroup.visible = near
        this.tyreBatch!.visible = near
        this.struts!.visible = showStruts
        if (this.shocks) this.shocks.visible = showFineSub
        for (let i = 0; i < this.stators.length; i++) this.stators[i].visible = showFineSub && i === 0
        midBody.visible = this.midTyres!.visible = mid
        this.midArms!.visible = showMidArms
        farBody.visible = lastDetail === 2
        if (near || mid) this.syncAllWheels()
      }

      // Sparks are a close-up detail; other players' buggies only show them nearby.
      this.sparksAllowed=!remote||distance<(isMobile?14:level===2?40:20)
      const cast=!remote||distance<(level===2?(isMobile?14:20):0)
      const tyreCast = cast && (!remote || !isMobile)
      if (cast !== prevCast || tyreCast !== prevTyreCast) {
        prevCast = cast
        prevTyreCast = tyreCast
        for (let i = 0; i < shadows.length; i++) {
          shadows[i].castShadow = shadows[i] === this.tyreBatch ? tyreCast : cast
        }
      }
    })
    const reduced = [midBody, farBody, this.midTyres, this.midArms]
    for (const part of reduced) markReducedShowroomDetail(part)
    this.detachShowroom = applyShowroom(this.object, decorateBuggyDistance(
      reduced, { body: this.bodyColor, accent: this.accentColor },
      [staticBody, this.tyreBatch, this.struts!, this.shocks!],
    ))
    this.object.visible = true
  }

  private syncAllWheels(): void {
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i]
      const spin = this.lastWheelPose[i * 5 + 4]
      this.setWheel(i, w.position, w.rotation.y, Number.isFinite(spin) ? spin : 0, true)
    }
  }

  /**
   * Tyre size: scales each wheel's root, so the tyre, rotor ring, stator, glow and sparks all
   * grow together about the hub. The arm and shock run hub to body and only follow the hub.
   */
  setTyreScale(radius: number, width: number): void {
    this.tyreScale.set(width, radius, radius)
    this.syncAllWheels()
  }

  private isRemote = false

  /** The drawn tyre's reach from its hub, from the profile the tyre is built from (buggyTread.ts). */
  treadReach(index: number, normal: THREE.Vector3): number | null {
    const lp = this.lastWheelPose, off = index * 5
    const steer = lp[off + 3], spin = lp[off + 4]
    // Not posed yet: nothing drawn to seat.
    if (!Number.isFinite(steer) || !Number.isFinite(spin)) return null
    return buggyTreadExtent(normal, steer, spin, this.tyreScale.y, this.tyreScale.x)
  }

  setWheel(index: number, localPosition: THREE.Vector3, steerAngle: number, spinAngle: number, force = false): void {
    const wheel = this.wheels[index]
    if (!wheel) throw new RangeError('Wheel index must be 0 to 3')
    const pOff = index * 5
    const lp = this.lastWheelPose
    const eps = this.isRemote ? 1e-4 : 1e-5
    const posChanged = force || Math.abs(lp[pOff] - localPosition.x) > eps || Math.abs(lp[pOff + 1] - localPosition.y) > eps || Math.abs(lp[pOff + 2] - localPosition.z) > eps
    const steerChanged = force || Math.abs(lp[pOff + 3] - steerAngle) > eps
    const spinChanged = force || Math.abs(lp[pOff + 4] - spinAngle) > eps
    const scaleChanged = force || wheel.scale.x !== this.tyreScale.x || wheel.scale.y !== this.tyreScale.y || wheel.scale.z !== this.tyreScale.z
    if (!posChanged && !steerChanged && !spinChanged && !scaleChanged) {
      this.spinRate[index] = 0
      return
    }
    lp[pOff] = localPosition.x; lp[pOff + 1] = localPosition.y; lp[pOff + 2] = localPosition.z
    lp[pOff + 3] = steerAngle; lp[pOff + 4] = spinAngle
    if (posChanged) wheel.position.copy(localPosition)
    if (scaleChanged) wheel.scale.copy(this.tyreScale)
    // Same transform as the former single 'YXZ' Euler (steer, then spin), split so the Mira
    // stator can steer and travel with the wheel without spinning: Unity's prefab spins only
    // the `Roll` child (tyre and rotor ring), while `Rim` (the stator) sits on the steered root.
    if (steerChanged) wheel.rotation.set(0, steerAngle, 0)
    // Only compute and upload instance matrices for batches that are visible at the active detail level.
    const wantTyre = Boolean(this.tyreBatch?.visible)
    const wantMidTyre = Boolean(this.midTyres?.visible)
    const wantStrut = Boolean(this.struts?.visible)
    const wantMidArm = Boolean(this.midArms?.visible)
    const wantShock = Boolean(this.shocks?.visible)
    const wantStator = (posChanged || steerChanged || scaleChanged) && wantStrut && this.stators.length > 0 && this.stators[0].visible
    if (wantTyre || wantMidTyre || wantStator) {
      if (posChanged || steerChanged || scaleChanged) {
        // Direct pure-Y rotation + scale + translation into wheel.matrix (avoids Matrix4.compose per wheel).
        if (steerAngle !== this.cachedSteerAngle) {
          this.cachedSteerAngle = steerAngle
          this.cachedSteerCos = steerAngle === 0 ? 1 : Math.cos(steerAngle)
          this.cachedSteerSin = steerAngle === 0 ? 0 : Math.sin(steerAngle)
        }
        const cy = this.cachedSteerCos, sy = this.cachedSteerSin
        const sx = this.tyreScale.x, syS = this.tyreScale.y, sz = this.tyreScale.z
        const we = wheel.matrix.elements
        we[0] = cy * sx; we[1] = 0; we[2] = -sy * sx; we[3] = 0
        we[4] = 0; we[5] = syS; we[6] = 0; we[7] = 0
        we[8] = sy * sz; we[9] = 0; we[10] = cy * sz; we[11] = 0
        we[12] = localPosition.x; we[13] = localPosition.y; we[14] = localPosition.z; we[15] = 1
        wheel.matrixWorldNeedsUpdate = true
      }
      if (wantTyre || wantMidTyre) {
        // Right-multiply wheel.matrix by RotX(spinAngle) directly (cache cos/sin shared across all 4 wheels).
        if (spinAngle !== this.cachedSpinAngle) {
          this.cachedSpinAngle = spinAngle
          this.cachedSpinCos = Math.cos(spinAngle)
          this.cachedSpinSin = Math.sin(spinAngle)
        }
        const we = wheel.matrix.elements, me = scratch.matrix.elements
        const c = this.cachedSpinCos, s = this.cachedSpinSin
        me[0] = we[0]; me[1] = we[1]; me[2] = we[2]; me[3] = 0
        me[4] = we[4] * c + we[8] * s; me[5] = we[5] * c + we[9] * s; me[6] = we[6] * c + we[10] * s; me[7] = 0
        me[8] = we[8] * c - we[4] * s; me[9] = we[9] * c - we[5] * s; me[10] = we[10] * c - we[6] * s; me[11] = 0
        me[12] = we[12]; me[13] = we[13]; me[14] = we[14]; me[15] = 1
        if (wantTyre) { this.tyreBatch!.setMatrixAt(index, scratch.matrix); this.tyreBatch!.instanceMatrix.needsUpdate = true }
        if (wantMidTyre) { this.midTyres!.setMatrixAt(index, scratch.matrix); this.midTyres!.instanceMatrix.needsUpdate = true }
      }
      if (wantStator) {
        for (let i = 0; i < this.stators.length; i++) {
          const s = this.stators[i]
          if (s.visible) { s.setMatrixAt(index, wheel.matrix); s.instanceMatrix.needsUpdate = true }
        }
      }
    }
    if (posChanged && (wantStrut || wantMidArm || wantShock)) {
      const mount = LAYOUT.mounts[index]
      this.strutMatrix(localPosition, mount, scratch.matrix)
      if (wantStrut) this.struts!.setMatrixAt(index, scratch.matrix)
      if (wantMidArm) this.midArms!.setMatrixAt(index, scratch.matrix)
      if (wantShock) {
        // Foot carried by the arm, top fixed in the body; unit length along +Y in between.
        const foot = scratch.foot.copy(this.shockFoot).applyMatrix4(scratch.matrix)
        const axis = scratch.axis.copy(this.shockTops[index]).sub(foot)
        const side = scratch.side.set(0, 0, 1).cross(axis)
        if (side.lengthSq() < 1e-8) side.set(1, 0, 0)
        side.normalize()
        scratch.shock.makeBasis(side, axis, scratch.span.crossVectors(side, axis).normalize()).setPosition(foot)
        this.shocks!.setMatrixAt(index, scratch.shock)
      }
    }
    // Rotor speed for the spark direction, from successive spin angles.
    this.spinRate[index] = spinAngle - this.lastSpin[index]
    this.lastSpin[index] = spinAngle
  }

  /**
   * VhiclBuggy.cs Update: `axle.rotation = LookRotation(mount - wheel, body.up)`, set in world
   * space every frame, so the strut follows suspension travel but not steering (it overrides
   * the steered wheel root it hangs from). Unity's import of the .blend maps the mesh's Blender
   * Z (glb +Y, the span, narrow root at the origin) to local +Z and Blender Y (glb -Z, the
   * wing's thickness) to local +Y, so: glb +Y points from hub to body mount and glb -Z points
   * as near body up as it can. The chord (glb X) then lies fore and aft. The mesh is mirror
   * symmetric in X and Z, so left and right struts need no reflection, only this rotation.
   * Unity never scaled the strut, whose flared end runs a little into the body at rest; we
   * stretch it along the span only when the wheel droops further, so no gap opens.
   */
  private strutMatrix(hub: THREE.Vector3, mount: THREE.Vector3, out: THREE.Matrix4): void {
    const span = scratch.span.copy(mount).sub(hub), length = span.length()
    if (length < 1e-6) { out.makeTranslation(hub.x, hub.y, hub.z); return }
    span.multiplyScalar(1 / length)
    const sy = span.y
    const thick = scratch.thick.set(span.x * sy, sy * sy - 1, span.z * sy).normalize()
    const chord = scratch.chord.crossVectors(span, thick)
    const stretch = Math.max(1, (length + STRUT_SPAN - this.strutRest) * INV_STRUT_SPAN)
    out.makeBasis(chord, span.multiplyScalar(stretch), thick).setPosition(hub)
  }

  /** Mira only: the wing struts, the stators and the motor glow, from the cached generated parts. */
  private buildHubMotors(template: CachedBuggyTemplate): void {
    // Chrome is a bright, fairly smooth metal; the game has no environment map, so keep some
    // diffuse colour or it renders near black away from the sun.
    const chrome = () => new THREE.MeshStandardMaterial({color: 0xc4ccd6, metalness: .75, roughness: .22})
    // Accent.001 on the stator and strut is NOT the vehicle accent: VhiclBuggy.cs 76-77 has the
    // Rim's MaterialAccents line commented out, and the owner's screenshots of the original show
    // the hub wing dark with a chrome sheen. A dark metal also lets the accent glow read.
    const wingMetal = () => new THREE.MeshStandardMaterial({color: 0x59616c, roughness: .3, metalness: .55})
    const makeStatorMat = (key: 'chrome' | 'frame') =>
      key === 'chrome' ? setRole(chrome(), 'chrome') : setRole(wingMetal(), 'frame')
    // Rotor/stator interface: the stator's two tips, lit in proportion to motor effort. The
    // glow colour is a per-instance attribute, so four wheels stay one draw call.
    this.stators = [0].map(lod => {
      const geometry = template.stator.geometry.clone()
      const material = template.stator.keys
        ? mergedMaterial(template.stator.keys.map(makeStatorMat))
        : makeStatorMat(template.stator.key!) as unknown as THREE.MeshStandardNodeMaterial
      this.statorGlow.setUsage(THREE.StreamDrawUsage)
      geometry.setAttribute('statorGlow', this.statorGlow)
      addStatorGlow(material, STATOR_TIP)
      const mesh = new THREE.InstancedMesh(geometry, material, 4)
      mesh.name = 'Stators'
      mesh.castShadow = false; mesh.receiveShadow = true
      mesh.frustumCulled = false
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      mesh.visible = !lod
      this.object.add(mesh)
      return mesh
    })
    // The Box arm's suspension member: a heavy box arm with an accent rib and a coilover, modelled
    // in the original Axle's frame (hub at the origin, span along +Y), so strutMatrix places it
    // unchanged. Its three materials merge into one instanced draw for all four corners; the
    // spring and rib keep following the vehicle's accent colour through the merge.
    const makeStrutMat = (key: 'chrome' | 'accent' | 'frame') => {
      const m = key === 'chrome'
        ? setRole(chrome(), 'chrome')
        : key === 'accent'
          ? setRole(new THREE.MeshStandardMaterial({color: this.accentColor, roughness: .35, metalness: .55}), 'accent')
          : setRole(new THREE.MeshStandardMaterial({color: 0x23272d, roughness: .34, metalness: .7}), 'frame')
      if (key === 'accent') this.accentMaterials.push(m)
      return m
    }
    const strutMaterial = template.strut.keys
      ? mergedMaterial(template.strut.keys.map(makeStrutMat))
      : makeStrutMat(template.strut.key!)
    this.struts = new DynamicMeshBatch(template.strut.geometry, strutMaterial, 4)
    this.struts.name = 'Suspension arms'
    this.struts.castShadow = false; this.struts.receiveShadow = true
    this.struts.frustumCulled = false
    this.object.add(this.struts)
    // The shock: chrome rod and collar, spring in the accent colour, one instanced draw.
    if (template.shockTops.length !== 4) throw new Error('Buggy parts gave no shock anchors')
    this.shockFoot.fromArray(SHOCK_FOOT)
    for (const top of template.shockTops) this.shockTops.push(new THREE.Vector3(...top))
    const makeShockMat = (key: 'accent' | 'chrome') => {
      const m = key === 'accent'
        ? setRole(new THREE.MeshStandardMaterial({color: this.accentColor, roughness: .35, metalness: .55}), 'accent')
        : setRole(chrome(), 'chrome')
      if (key === 'accent') this.accentMaterials.push(m)
      return m
    }
    const shockMaterial = template.shock.keys
      ? mergedMaterial(template.shock.keys.map(makeShockMat))
      : makeShockMat(template.shock.key!)
    this.shocks = new DynamicMeshBatch(template.shock.geometry, shockMaterial, 4)
    this.shocks.name = 'Shocks'
    this.shocks.castShadow = false; this.shocks.receiveShadow = true
    this.shocks.frustumCulled = false
    this.object.add(this.shocks)
    this.sparks = new MotorSparks(8, 48)
    this.object.add(this.sparks.mesh)
    this.syncAllWheels()
  }

  fieldHit(worldPoint: THREE.Vector3, strength: number): void {
    if (!this.wingMesh?.visible) return
    hitForceFieldState(this.wingFieldState, this.wingMesh.worldToLocal(scratch.point.copy(worldPoint)), strength)
  }

  private lastBraking: boolean | null = null
  private lastWingOpen = NaN
  private lastWingSteer = NaN
  private lastWingPitch = NaN
  private lastWingScan: boolean | null = null

  setLights(braking: boolean, headlights = true, night = 1, fade?: number): void {
    if (braking === this.lastBraking && headlights === this.headlightsOn && night === this.lampNight && fade === this.lampFade) return
    if (braking !== this.lastBraking || night !== this.lampNight || fade !== this.lampFade || headlights !== this.headlightsOn) {
      this.lastBraking = braking
      const dark = Math.max(night, fade ?? night)
      this.tailLamps?.setRGB(braking ? BRAKE_LAMP : headlights ? TAIL_LAMP * (0.2 + 0.8 * dark) : 0, 0, 0)
    }
    if (headlights !== this.headlightsOn || night !== this.lampNight || fade !== this.lampFade) {
      this.lampFade = fade
      this.lampNight = night
      this.headlightsOn = headlights
      this.updateHeadLamps()
    }
  }

  setDrive(index: number, effort: number, regen = false, sparks = 0): void {
    if (!this.sparks) return
    effort = THREE.MathUtils.clamp(effort, 0, 1)
    this.effort[index] = effort; this.regen[index] = regen
    const showStator = this.stators.length > 0 && this.stators[0].visible
    if (!showStator && !this.sparksAllowed) {
      if (index === 3 && this.sparks.mesh.visible) this.sparks.commit(0, false)
      return
    }
    // Regeneration glows dimmer and cooler: the accent washed toward white.
    const c = scratch.color.copy(this.accentColor)
    if (regen) c.lerp(scratch.white, .5).multiplyScalar(.45)
    const lit = effort * effort
    if (showStator) {
      const r = c.r * lit, g = c.g * lit, b = c.b * lit
      const arr = this.statorGlow.array as Float32Array, o = index * 3
      if (Math.abs(arr[o] - r) > 1e-4 || Math.abs(arr[o + 1] - g) > 1e-4 || Math.abs(arr[o + 2] - b) > 1e-4) {
        this.statorGlow.setXYZ(index, r, g, b); this.statorGlow.needsUpdate = true
      }
    }
    if (!this.sparksAllowed) {
      if (index === 3 && this.sparks.mesh.visible) this.sparks.commit(0, false)
      return
    }
    const wheel = this.wheels[index], out = index % 2 ? 1 : -1
    const haloSize = lit > .004 ? .08 + .16 * effort : 0
    if (haloSize > 0 || this.lastHaloOn[index]) {
      this.lastHaloOn[index] = haloSize > 0
      if (!this.tyreBatch?.visible && !this.midTyres?.visible && !showStator) wheel.updateMatrix()
      const hr = c.r * lit, hg = c.g * lit, hb = c.b * lit
      const we = wheel.matrix.elements
      const faceX = out * STATOR_FACE
      const bx = we[0] * faceX + we[12], by = we[1] * faceX + we[13], bz = we[2] * faceX + we[14]
      const tx = we[8] * STATOR_TIP, ty = we[9] * STATOR_TIP, tz = we[10] * STATOR_TIP
      this.sparks.setHalo(index * 2, bx - tx, by - ty, bz - tz, haloSize, hr, hg, hb)
      this.sparks.setHalo(index * 2 + 1, bx + tx, by + ty, bz + tz, haloSize, hr, hg, hb)
    }
    // Sparks: only at the motor's peak load (the caller's `sparks`), a few per second rising
    // to a spray, from a random tip.
    if (index === 0) {
      const now = (performance.now() - this.start) * 0.001
      scratch.now = now
      this.lastDriveTime = this.lastDriveTime < 0 ? now : this.lastDriveTime
      scratch.dt = Math.min(.1, now - this.lastDriveTime)
      this.lastDriveTime = now
    }
    const now = scratch.now
    const hard = regen ? 0 : THREE.MathUtils.clamp(sparks, 0, 1)
    if (hard > 0 || this.sparkDebt[index] >= 1) {
      if (hard > 0) this.sparkDebt[index] = Math.min(3, this.sparkDebt[index] + hard * hard * 36 * motorSparkAmount.value * scratch.dt)
      while (this.sparkDebt[index] >= 1) {
        this.sparkDebt[index] -= 1
        if (!this.tyreBatch?.visible && !this.midTyres?.visible && !showStator) wheel.updateMatrix()
        const tip = this.random() < .5 ? 1 : -1, rnd = this.random
        const p = scratch.point.set(out * STATOR_FACE * (.6 + .4 * rnd()), (rnd() - .5) * .08, tip * STATOR_TIP).applyMatrix4(wheel.matrix)
        // Thrown along the rotor's surface motion at that tip (spin about the axle: v = w x r has
        // only a vertical part there), then out of the hub face, with some scatter.
        const along = -Math.sign(this.spinRate[index] || -1) * tip
        const v = scratch.velocity.set(out * (1 + rnd() * 1.6), along * (1.2 + rnd() * 1.6), (rnd() - .5) * 1.4).applyQuaternion(wheel.quaternion)
        const heat = .7 + rnd() * .3
        this.sparks.emit(p.x, p.y, p.z, v.x, v.y, v.z, .14 + rnd() * .18, .035 + rnd() * .03,
          1.6 * heat, (1.1 + c.g * .5) * heat, (.45 + c.b * .8) * heat)
      }
    }
    if (index === 3) this.sparks.commit(now, this.sparksAllowed)
  }

  /** Current visible wing tip, in skin-local coordinates, at the active detail level. */
  getWingTip(side: -1 | 1, out: THREE.Vector3): boolean {
    if (this.wingInput[0] <= 0 || this.scanOpen.value < .999 || !this.object.visible) return false
    let found = false
    for (const tips of this.wingTips) {
      if (tips.get(side, this.object, this.tipPoint) && (!found || side * this.tipPoint.x > side * out.x)) {
        out.copy(this.tipPoint)
        found = true
      }
    }
    for (const body of this.distantBodies) {
      const tips = body.userData.wingTips as WingTipAnchors | undefined
      if (tips?.get(side, this.object, this.tipPoint) && (!found || side * this.tipPoint.x > side * out.x)) {
        out.copy(this.tipPoint); found = true
      }
    }
    return found
  }

  readonly coveredWingMeshes: THREE.Mesh[] = []

  drawCoveredWings(draw: () => void): void {
    const hidden: THREE.Object3D[] = []
    try {
      for (const { mesh } of this.wings) {
        mesh.traverse(child => {
          if (child.visible) return
          hidden.push(child)
          child.visible = true
        })
        for (let part: THREE.Object3D | null = mesh.parent; part && part !== this.object; part = part.parent) {
          if (part.visible) continue
          hidden.push(part)
          part.visible = true
        }
      }
      draw()
    } finally {
      for (const part of hidden) part.visible = false
    }
  }

  get motorSparksMesh() { return this.sparks?.mesh }

  drawCoveredMotorSparks(draw: () => void): void {
    if (this.sparks) this.sparks.drawCovered(draw)
    else draw()
  }

  setWings(openAmount: number, steer: number, pitch: number): void {
    const scan = !!wingScan.value
    const visible = openAmount > 0
    if (!visible && this.lastWingOpen === 0 && this.lastWingScan === scan) {
      this.wingInput[0] = openAmount; this.wingInput[1] = steer; this.wingInput[2] = pitch
      return
    }
    this.scanOpen.value = scan ? openAmount : 1
    this.wingInput[0] = openAmount; this.wingInput[1] = steer; this.wingInput[2] = pitch
    const clamped = THREE.MathUtils.clamp(openAmount, 0, 1)
    for (let i = 0; i < this.distantBodies.length; i++) this.distantBodies[i].userData.setWings(clamped, scan)
    if (!visible) {
      for (let i = 0; i < this.wings.length; i++) this.wings[i].mesh.visible = false
      this.lastWingOpen = 0
      this.lastWingScan = scan
      return
    }
    const shapeOpen = scan ? 1 : openAmount
    if (this.lastWingOpen === shapeOpen && this.lastWingSteer === steer && this.lastWingPitch === pitch && this.lastWingScan === scan) {
      for (let i = 0; i < this.wings.length; i++) this.wings[i].mesh.visible = true
      return
    }
    this.lastWingOpen = shapeOpen; this.lastWingSteer = steer; this.lastWingPitch = pitch; this.lastWingScan = scan
    const clampedShape = THREE.MathUtils.clamp(shapeOpen, 0, 1)
    for (let w = 0; w < this.wings.length; w++) {
      const { mesh, base } = this.wings[w]
      mesh.visible = true
      const position = mesh.geometry.attributes.position as THREE.BufferAttribute
      const arr = position.array
      if (clampedShape >= 1 && steer === 0 && pitch === 0) {
        (arr as Float32Array).set(base)
      } else {
        const steerTerm = steer * .05, pitchTerm = pitch * .05, pitchBend = pitch * .01
        for (let i = 0; i < position.count; i++) {
          const o = i * 3
          wingVertexMiraInto(base[o], base[o + 1], base[o + 2], clampedShape, steerTerm, pitchTerm, pitchBend, arr, o)
        }
      }
      position.needsUpdate = true
      mesh.geometry.computeVertexNormals()
      mesh.geometry.computeBoundingSphere()
    }
  }
  /**
   * `trim` (issue 529): the third colour, inside the air scoops (frame) and on the cockpit tub, the
   * buggy's own cockpit shell (trim). Kept for surfaces built after it is given.
   */
  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation, trim?: THREE.ColorRepresentation): void {
    this.bodyColor.set(body); this.accentColor.set(accent)
    if (trim !== undefined) { this.trimColor.set(trim); this.hasTrim = true }
    pickEnergyColor(accent, [body, trim], this.wingEnergyColor)
    this.bodyMaterials.forEach(m => m.color.copy(this.bodyColor))
    this.accentMaterials.forEach(m => m.color.copy(this.accentColor))
    if (this.hasTrim) this.trimMaterials.forEach(m => m.color.copy(this.trimColor))
  }
  /** The scoop interiors and the cockpit tub, which the trim colour repaints. */
  private readonly trimMaterials: THREE.MeshStandardMaterial[] = []
  private readonly trimColor = new THREE.Color()
  private hasTrim = false
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unlistenLamps()
    this.detachDetail()
    const dropped: THREE.Object3D[] = []
    this.object.traverse(o => { if (o instanceof THREE.Mesh) dropped.push(o) })
    this.sparks?.dispose()
    for (const stator of this.stators) stator.dispose()
    this.detachShowroom()
    this.object.removeFromParent()
    release(this.object)
    for (const detach of this.detachWaterHalves) detach()
    this.detachWaterHalves.length = 0
    this.object.clear()
    retire(this.object, ...dropped, ...this.coveredWingMeshes)
  }
}
