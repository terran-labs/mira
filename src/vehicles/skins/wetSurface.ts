import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraViewMatrix, dot, float, int, materialColor, materialRoughness, mix, normalViewGeometry, positionWorld, renderGroup, smoothstep, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import { applyBounce, lightBounce } from '../../world/lightRig'
import { vehicleWetBounce, type VehicleWetBounceState } from '../wetBounce'
import { drawOwner } from './lavaGlow'
import type { SurfaceRole } from './showroom'
import { PALETTE_SLOTS } from './palette'

type N = any // TSL node
type Frame = { object?: T.Object3D | null; scene?: T.Scene | null; frameId?: number }
const noPlane = new T.Vector4(0, 1, 0, 1e9)
const noBounce = new T.Vector4(0, 0, 0, -1e9)
const black = new T.Color(0)
const plane = new T.Plane()

function stateOf(owner: T.Object3D | null): VehicleWetBounceState | undefined {
  return vehicleWetBounce.value > 0 ? owner?.userData.vehicleWetBounce : undefined
}

const planes = new WeakMap<T.Object3D, { frame: number; value: T.Vector4 }>()
export function wetPlaneFor(owner: T.Object3D | null, frame: number): T.Vector4 {
  const state = stateOf(owner)
  if (!owner || !state || !(state.wetness > 0.001)) return noPlane
  let entry = planes.get(owner)
  if (!entry) { entry = { frame: -1, value: new T.Vector4() }; planes.set(owner, entry) }
  if (entry.frame !== frame || frame < 0) {
    // The recorded plane belongs to the vehicle, even after a roll or a pitch on shore.
    plane.set(state.wetNormal, -state.wetHeight).applyMatrix4(owner.matrixWorld)
    entry.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    entry.frame = frame
  }
  return entry.value
}

const lights = new WeakMap<T.Scene, T.DirectionalLight>()
let lastScene: T.Scene | null = null, lastFrame = -1
const incident = new T.Color(), mean = new T.Color()
const direction = new T.Vector3()
function readGroundLight(scene: T.Scene, frame: number): void {
  if (scene === lastScene && frame >= 0 && frame === lastFrame) return
  lastScene = scene; lastFrame = frame
  let key = lights.get(scene)
  if (!key || key.parent !== scene) {
    key = scene.children.find((o): o is T.DirectionalLight => o instanceof T.DirectionalLight)
    if (key) lights.set(scene, key)
  }
  if (!key || !key.visible) { incident.setRGB(0, 0, 0); mean.setRGB(0, 0, 0); return }
  const y = Math.max(0, direction.subVectors(key.position, key.target.position).normalize().y)
  incident.copy(key.color).multiplyScalar(y * lightBounce.value * key.intensity)
  // Same planet-mean term as the hemisphere rig, excluding its diffuse sky contribution.
  applyBounce(mean, black, key.color, y)
  mean.multiplyScalar(key.intensity)
}

export function groundBounceFor(owner: T.Object3D | null, frame: Frame, out: T.Vector4): T.Vector4 {
  const s = stateOf(owner)
  if (!s || !(s.groundGain > 0) || !frame.scene || !(lightBounce.value > 0)) return noBounce
  readGroundLight(frame.scene, frame.frameId ?? -1)
  const gain = s.groundGain, c = s.groundColor
  return out.set((c.r * incident.r - mean.r) * gain, (c.g * incident.g - mean.g) * gain,
    (c.b * incident.b - mean.b) * gain, s.groundHeight)
}

function bindings(owner: T.Object3D | null) {
  function live<V extends number | T.Vector4>(initial: V, read: (vehicle: T.Object3D | null, frame: Frame) => V): N {
    const node: N = uniform(initial as never)
    return owner ? node.setGroup(renderGroup).onRenderUpdate((frame: Frame) => read(owner, frame))
      : node.onObjectUpdate((frame: Frame) => read(drawOwner(frame.object), frame))
  }
  const wet = live(0 as number, vehicle => stateOf(vehicle)?.wetness ?? 0)
  const line = live(noPlane.clone(), (vehicle, frame) => wetPlaneFor(vehicle, frame.frameId ?? -1))
  const scratch = new T.Vector4()
  const ground = live(noBounce.clone(), (vehicle, frame) => groundBounceFor(vehicle, frame, scratch))
  const film = Fn(() => {
    const amount = float(0).toVar()
    If(wet.greaterThan(0.001), () => {
      const d = positionWorld.dot(line.xyz).add(line.w)
      amount.assign(smoothstep(-0.12, 0.12, d).oneMinus().mul(wet))
    })
    return amount
  })().toVar()
  // Change diffuse irradiance before the material's own PBR/occlusion response. The
  // existing ground hemisphere remains above the chassis and outside the contact zone.
  const delta = Fn(() => {
    const out = vec3(0).toVar()
    If(ground.w.greaterThan(-1e8), () => {
      // View-matrix column 1 is world up in view space. Both the geometric
      // normal and the film's world position already reach the fragment.
      const down = vec4(normalViewGeometry, 0).mul(cameraViewMatrix).y.negate().clamp(0, 1)
      const near = smoothstep(0.45, 2.8, positionWorld.y.sub(ground.w)).oneMinus()
      out.assign(ground.xyz.mul(down).mul(near))
    })
    return out
  })()
  return { film, irradiance: new T.IrradianceNode(delta), colors: new WeakMap<object, Map<N, N>>(), roughnesses: new WeakMap<object, Map<N, N>>() }
}
type Bindings = ReturnType<typeof bindings>
let shared: Bindings | undefined
const own = new WeakMap<T.Object3D, Bindings>()

export function wetDarkening(role: SurfaceRole, roughness: number): number {
  switch (role) {
    case 'lamp': case 'glow': case 'canopy': case 'glass': return 0
    case 'tyre': case 'track': return 0.34
    case 'trim': return 0.10 + 0.24 * T.MathUtils.smoothstep(roughness, 0.25, 0.65)
    case 'frame': return 0.20
    case 'chrome': return 0.035
    default: return 0.10
  }
}

const coatings = new WeakSet<T.Material>()
const roles = new Map<string, N>()
const objectDarkening = new WeakMap<T.Object3D, readonly number[]>()
const matDarkening = new WeakMap<T.Material, readonly number[]>()
/** Surfaces a merged material's darkening table holds: the packed palette's slots (palette.ts). */
const POROSITY_SLOTS = PALETTE_SLOTS
let sharedPorosityNode: N | undefined

function sharedPorosity(): N {
  if (sharedPorosityNode) return sharedPorosityNode
  const mat = new T.Matrix4()
  let lastObj: T.Object3D | null = null
  let lastList: readonly number[] | undefined
  const fill = (object: T.Object3D | null | undefined, material: T.Material | null | undefined) => {
    const list = (object ? objectDarkening.get(object) : undefined) ?? (material ? matDarkening.get(material) : undefined)
    if (object && object === lastObj && list === lastList) return mat
    lastObj = object ?? null
    lastList = list
    const e = mat.elements
    const pad = list && list.length > 0 ? list[0] : 0
    const len = list ? Math.min(list.length, POROSITY_SLOTS) : 0
    for (let i = 0; i < len; i++) e[i] = list![i]
    for (let i = len; i < POROSITY_SLOTS; i++) e[i] = pad
    return mat
  }
  const uMat = uniform(mat).onObjectUpdate(({ object, material }) => fill(object, material))
  const id = attribute<'float'>('surfaceId', 'float').round().toVar()
  const c0 = id.lessThan(4).select(1, 0)
  const c1 = id.greaterThanEqual(4).and(id.lessThan(8)).select(1, 0)
  const c2 = id.greaterThanEqual(8).and(id.lessThan(12)).select(1, 0)
  const c3 = id.greaterThanEqual(12).select(1, 0)
  const col = uMat.mul(vec4(c0, c1, c2, c3))
  const r = id.sub(id.mul(0.25).floor().mul(4)).toVar()
  const rowW = vec4(r.equal(0).select(1, 0), r.equal(1).select(1, 0), r.equal(2).select(1, 0), r.equal(3).select(1, 0))
  sharedPorosityNode = dot(col, rowW)
  return sharedPorosityNode
}

/**
 * How much a film darkens each surface, as uniforms: one value, or a table indexed by the merged
 * surface. Values, not literals in the graph, so materials that differ only in them build the same
 * shader: a distant jet's flaps, gear and nozzle, and every merged body, share programs instead of
 * compiling one each (about 70 to 83 KB of WGSL apiece). A table shorter than POROSITY_SLOTS is
 * padded with its first value, which is what any other surface read before. `bySurface` asks for
 * the table even when every value is the same: a palette drawn material's shader is then the
 * merged bodies' whatever its surfaces.
 */
function porosity(values: number[], bySurface: boolean, sharedPerObject = false): N {
  if (bySurface && sharedPerObject) return sharedPorosity()
  const key = (bySurface ? 'table:' : '') + values.join(',')
  let result = roles.get(key)
  if (result) return result
  if (!bySurface && values.every(v => v === values[0])) result = uniform(values[0])
  else {
    const table = values.slice()
    while (table.length < POROSITY_SLOTS) table.push(values[0])
    const id = attribute<'float'>('surfaceId', 'float').round()
    result = (uniformArray(table, 'float') as N).element(int(id))
  }
  roles.set(key, result)
  return result
}

/** Cached by the inputs to preserve plain packed graph sharing across vehicle owners. */
const tint = Fn(([base, film, amount]: [N, N, N]) => {
  const out = vec4(base).toVar()
  If(film.greaterThan(0), () => { out.rgb.mulAssign(film.mul(amount).oneMinus()) })
  return out
})
const gloss = Fn(([base, film, amount]: [N, N, N]) => {
  const out = float(base).toVar()
  If(film.greaterThan(0), () => {
    If(amount.greaterThan(0), () => { out.assign(mix(base, base.min(0.06), film)) })
  })
  return out
})
function wrapped(cache: Bindings['colors'], make: N, base: N, film: N, amount: N): N {
  let byAmount = cache.get(base)
  if (!byAmount) { byAmount = new Map(); cache.set(base, byAmount) }
  let result = byAmount.get(amount)
  if (!result) { result = make(base, film, amount); byAmount.set(amount, result) }
  return result
}
export function addWetSurface(material: T.Material, owner: T.Object3D | null, darkening: number[], bySurface = false, mesh?: T.Object3D): void {
  if (!(material instanceof T.MeshStandardNodeMaterial) || material.transparent) return
  const sharedPerObject = bySurface && material.userData.sharedShowroom === true
  if (sharedPerObject) {
    if (mesh) objectDarkening.set(mesh, darkening)
    matDarkening.set(material, darkening)
  }
  if (coatings.has(material) || (!sharedPerObject && darkening.every(v => v === 0))) return
  let draw = (!owner || material.userData.sharedShowroom) ? shared ??= bindings(null) : own.get(owner)
  if (!draw) { draw = bindings(owner); if (owner) own.set(owner, draw) }
  const amount = porosity(darkening, bySurface, sharedPerObject)
  material.colorNode = wrapped(draw.colors, tint, material.colorNode ?? materialColor, draw.film, amount)
  material.roughnessNode = wrapped(draw.roughnesses, gloss, material.roughnessNode ?? materialRoughness, draw.film, amount)
  const original = material.setupMaterialLightings
  const { irradiance } = draw
  material.setupMaterialLightings = function (builder) {
    const lighting = original.call(this, builder)
    // Three r187 supplies the render's lightsNode, currently absent from its TS declarations.
    const { lightsNode } = builder as typeof builder & { lightsNode?: { getScope(): T.LightsNode } }
    if (lightsNode?.getScope().getLights().some(light => light instanceof T.HemisphereLight)) lighting.push(irradiance)
    return lighting
  }
  coatings.add(material)
}
