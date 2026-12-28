/**
 * World arch (#993): the shade under the vehicle while the far view fills the screen.
 *
 * The world's own shadows fall on the world's own ground, and the picture lies over both. Without
 * this the vehicle hangs in the picture with nothing under it. It is one soft dark patch the size of the vehicle, on
 * whatever carries it: the deck, the ground, a base's road or the ice. It thins as the vehicle leaves
 * the ground, and there is none over water or lava. It goes as the real world, with the real shadow, fades in.
 */
import * as THREE from 'three/webgpu'
import { smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import type { Vehicle } from '../../vehicles/Vehicle'
import { nightAmount } from '../sky/skyMath'
import type { Terrain } from '../Terrain'
import { ARCH_SHEET_WIPE_ORDER } from './FarView'

/** How dark its middle is at night, and how much darker by day. */
const NIGHT = 0.3, DAY = 0.3
/** Metres off the ground at which nothing of it is left. */
const GONE = 5
/** How far past the vehicle's own outline it runs out, as a share of it. */
const SOFT = 1.5
const CARRIES = groups(GROUP_ALL, GROUP_TERRAIN)

export class CarShadow {
  readonly mesh: THREE.Mesh
  private readonly strength = uniform(0)
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  private readonly m4 = new THREE.Matrix4()
  private readonly ahead = new THREE.Vector3()
  private readonly side = new THREE.Vector3()
  private readonly up = new THREE.Vector3()

  constructor() {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    material.name = 'world-arch-car-shadow'
    material.fog = false
    material.colorNode = vec3(0)
    material.opacityNode = smoothstep(0.25, 1, uv().mul(2).sub(1).length()).oneMinus().mul(this.strength)
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), material)
    this.mesh.name = 'world-arch-car-shadow'
    // Over the picture and under every see-through part of the vehicle (drawnOver.ts).
    this.mesh.renderOrder = ARCH_SHEET_WIPE_ORDER + 1
    this.mesh.userData.waterSortExempt = 'under the vehicle while the far view covers the screen, and never over water'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }

  /** Each frame while the far view is up. `weight` 1 while it covers the screen, down to 0 as it dissolves; `sunY` how high the sun stands. */
  update(vehicle: Vehicle, world: RAPIER.World, terrain: Pick<Terrain, 'liquidHeightAt'>, weight: number, sunY: number): void {
    const { mesh, ray } = this, at = vehicle.object.position, rest = vehicle.restHeight()
    mesh.visible = false
    if (!(weight > 0) || !Number.isFinite(at.x + at.y + at.z)) return
    ray.origin = { x: at.x, y: at.y, z: at.z }
    const hit = world.castRayAndGetNormal(ray, rest + GONE, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRIES, undefined, vehicle.body)
    if (!hit) return
    const y = at.y - hit.timeOfImpact, air = Math.max(0, hit.timeOfImpact - rest)
    if ((terrain.liquidHeightAt?.(at.x, at.z) ?? -Infinity) > y + 0.05) return
    let long = 0, wide = 0
    if (!vehicle.zorb.active) for (const w of vehicle.getWaterWheels()) { long = Math.max(long, Math.abs(w.z) + w.radius); wide = Math.max(wide, Math.abs(w.x) + w.radius / 2) }
    // One without wheels, or in its ball, is as long as it is wide.
    if (!(long > 0 && wide > 0)) long = wide = vehicle.zorb.active ? vehicle.zorb.radius * 0.6 : vehicle.hullPlanRadius()
    this.up.set(hit.normal.x, hit.normal.y, hit.normal.z)
    this.side.set(1, 0, 0).applyQuaternion(vehicle.object.quaternion)
    this.ahead.crossVectors(this.side, this.up)
    // On its side the vehicle has no side axis along the ground: any will do for a round patch.
    if (this.ahead.lengthSq() < 0.01) this.ahead.set(0, 0, 1).cross(this.up)
    this.ahead.normalize()
    this.side.crossVectors(this.up, this.ahead).normalize()
    mesh.quaternion.setFromRotationMatrix(this.m4.makeBasis(this.side, this.up, this.ahead))
    const spread = SOFT * (1 + air / GONE)
    mesh.scale.set(wide * spread, 1, long * spread)
    mesh.position.set(at.x, y, at.z).addScaledVector(this.up, 0.04)
    this.strength.value = (NIGHT + DAY * (1 - nightAmount(sunY))) * Math.min(1, weight) * Math.max(0, 1 - air / GONE)
    mesh.visible = this.strength.value > 0.01
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    ;(this.mesh.material as THREE.Material).dispose()
  }
}
