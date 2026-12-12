import { Matrix4, Quaternion, Vector3, Vector4, type Node } from 'three/webgpu'
import { Fn, If, Loop, float, int, mix, renderGroup, smoothstep, uniform, uniformArray, vec4 } from 'three/tsl'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { LiquidFxTerrain } from './vehicleWaterFx'
import { refractionState } from './refraction'
import { localBox, MAX_WATER_WHEELS } from './vehicleWaterFx'

const PROXY_REACH = 24
const PROXY_COUNT = MAX_WATER_WHEELS + 4
// Collision boxes include empty space around tapered hulls. Expose only their inner region
// through the depth-free path so rays beside a hull still use the full depth to the bed.
const HULL_INTERIOR = 0.55
const centres = Array.from({ length: PROXY_COUNT }, () => new Vector4())
const axes = Array.from({ length: PROXY_COUNT }, () => new Vector4())
const inverse = new Matrix4()
const origin = new Vector3()
const rotation = new Quaternion()
const colliderRotation = new Quaternion()
const colliderFrame = new Matrix4()
const centreOffset = new Vector3()
const unit = new Vector3(1, 1, 1)
const entity = new Vector4()
let count = 0

const inverseNode = uniform(inverse).setGroup(renderGroup)
const entityNode = uniform(entity).setGroup(renderGroup)
const centreNode = uniformArray(centres, 'vec4').setGroup(renderGroup)
const axisNode = uniformArray(axes, 'vec4').setGroup(renderGroup)
const countNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => count)

// A proxy estimates where a ray reaches the floating vehicle when the renderer cannot read
// scene depth. Use the live wheels and solid hull. Only rays near the tracked vehicle test it.
export function updateDirectWaterSubject(
  vehicle: Vehicle,
  renderer: Parameters<typeof refractionState>[0],
  camera: Vector3,
  size: number,
  terrain: LiquidFxTerrain,
  cachedSurface: number | undefined,
): void {
  count = 0
  entity.w = 0
  if (vehicle.detached || vehicle.zorbed || refractionState(renderer) === 'on') return
  const p = vehicle.body.translation()
  const x = size > 0 ? p.x - Math.round((p.x - camera.x) / size) * size : p.x
  const z = size > 0 ? p.z - Math.round((p.z - camera.z) / size) * size : p.z
  origin.set(x, p.y, z)
  if (origin.distanceToSquared(camera) > PROXY_REACH * PROXY_REACH) return
  const water = cachedSurface ?? (
    terrain.liquidKindAt?.(x, z) === 'water' ? terrain.liquidHeightAt?.(x, z) ?? -Infinity : -Infinity
  )
  if (!Number.isFinite(water) || Math.abs(water - p.y) > 5) return
  const bodyRotation = vehicle.body.rotation()
  rotation.set(bodyRotation.x, bodyRotation.y, bodyRotation.z, bodyRotation.w)
  inverse.compose(origin, rotation, unit).invert()

  let radius = 0
  const add = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number) => {
    if (count >= PROXY_COUNT || Math.min(rx, ry, rz) <= 0) return
    centres[count].set(cx, cy, cz, 0)
    axes[count].set(1 / rx, 1 / ry, 1 / rz, 0)
    radius = Math.max(radius, Math.hypot(cx, cy, cz) + Math.max(rx, ry, rz))
    count++
  }
  for (const w of vehicle.getWaterWheels()) {
    add(w.x, w.y, w.z, w.width * 0.5, w.radius, w.radius)
  }
  const n = vehicle.body.numColliders()
  for (let i = 0; i < n && count < PROXY_COUNT; i++) {
    const collider = vehicle.body.collider(i)
    if (collider.isSensor() || !collider.isEnabled()) continue
    const shape = localBox(collider)
    const centre = collider.translationWrtParent()
    const q = collider.rotationWrtParent()
    if (!shape || !centre || !q) continue
    colliderRotation.set(q.x, q.y, q.z, q.w)
    centreOffset.copy(shape.c).applyQuaternion(colliderRotation)
    const e = colliderFrame.makeRotationFromQuaternion(colliderRotation).elements
    const h = shape.h
    const rx = Math.abs(e[0]) * h.x + Math.abs(e[4]) * h.y + Math.abs(e[8]) * h.z
    const ry = Math.abs(e[1]) * h.x + Math.abs(e[5]) * h.y + Math.abs(e[9]) * h.z
    const rz = Math.abs(e[2]) * h.x + Math.abs(e[6]) * h.y + Math.abs(e[10]) * h.z
    add(
      centre.x + centreOffset.x, centre.y + centreOffset.y, centre.z + centreOffset.z,
      rx * HULL_INTERIOR, ry * HULL_INTERIOR, rz * HULL_INTERIOR,
    )
  }
  entity.set(x, p.y, z, radius * radius)
}

/** Surface-to-receiver travel, falling back to the bed where the ray misses a proxy. */
export const directWaterDistance = Fn(([surface, direction, bed]: [Node<'vec3'>, Node<'vec3'>, Node<'float'>]) => {
  const nearest = float(bed).toVar()
  If(entityNode.w.greaterThan(0), () => {
    const toVehicle = entityNode.xyz.sub(surface)
    const projection = toVehicle.dot(direction).clamp(0, PROXY_REACH)
    const closest = toVehicle.sub(direction.mul(projection)).toVar()
    If(closest.dot(closest).lessThan(entityNode.w), () => {
      const local = inverseNode.mul(vec4(surface, 1)).xyz.toVar()
      const ray = inverseNode.mul(vec4(direction, 0)).xyz.toVar()
      Loop({ start: int(0), end: int(countNode), type: 'int', condition: '<' }, ({ i }) => {
        const scale = (axisNode.element(i) as unknown as Node<'vec4'>).xyz
        const offset = local.sub((centreNode.element(i) as unknown as Node<'vec4'>).xyz).mul(scale).toVar()
        const v = ray.mul(scale).toVar()
        const a = v.dot(v).toVar()
        const b = offset.dot(v).toVar()
        const disc = b.mul(b).sub(a.mul(offset.dot(offset).sub(1))).toVar()
        If(disc.greaterThan(0), () => {
          const root = disc.sqrt()
          If(root.greaterThan(b), () => {
            const front = b.negate().sub(root).div(a).max(0)
            const cover = smoothstep(0, 0.15, disc.div(a))
            nearest.assign(nearest.min(mix(bed, front, cover)))
          })
        })
      })
    })
  })
  return nearest
})
