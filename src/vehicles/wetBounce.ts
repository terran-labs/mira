import { Color, Vector3, type Object3D } from 'three/webgpu'
import { defineParam } from '../../shared/params'
import type { Terrain } from '../world/Terrain'
import { groundColour } from './effects/groundTone'

export const vehicleWetBounce = defineParam<number>({ id: 'vehicle.wetBounce', label: 'Wet surfaces and local ground tint',
  group: 'Vehicle', scope: 'client', default: 1, min: 0, max: 1, step: 1 })

export interface VehicleWetBounceState {
  wetness: number
  wetNormal: Vector3
  wetHeight: number
  groundColor: Color
  groundGain: number
  groundHeight: number
}

// After fifteen seconds out of water only one percent of the initial sheen remains.
const DRY_RATE = Math.log(100) / 15
const point = new Vector3()

/** One set of uniforms per vehicle owner. All sample points are in the rendered body's frame. */
export class VehicleSurfaceResponse implements VehicleWetBounceState {
  wetness = 0
  readonly wetNormal = new Vector3(0, 1, 0)
  wetHeight = 0
  readonly groundColor = new Color(0)
  groundGain = 0
  groundHeight = 0
  private surface = -Infinity

  constructor(private readonly terrain: Terrain, private readonly owner: Object3D) {}

  reset() {
    this.wetness = this.groundGain = 0
    this.wetHeight = 0
    this.surface = -Infinity
  }

  sample(x: number, y: number, z: number, verticalRadius = 0) {
    point.set(x, y, z).applyQuaternion(this.owner.quaternion).add(this.owner.position)
    if (this.terrain.liquidKindAt?.(point.x, point.z) !== 'water') return
    const level = this.terrain.liquidHeightAt?.(point.x, point.z, point.y) ?? -Infinity
    if (Number.isFinite(level) && level > point.y - verticalRadius) this.surface = Math.max(this.surface, level)
  }

  finish(dt: number) {
    const { position: p, quaternion: q } = this.owner
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    if (Number.isFinite(this.surface) && Number.isFinite(p.y)) {
      const height = this.surface - p.y
      // Only uninterrupted contact stays at full wetness. A new dip starts its own high-water mark.
      if (this.wetness < 1 || height > this.wetHeight) {
        // Inverse rotation of world up. This plane stays attached as the vehicle turns on land.
        if (Number.isFinite(q.x + q.y + q.z + q.w)) {
          this.wetNormal.set(2 * (q.x * q.y + q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.y * q.z - q.w * q.x))
        }
        this.wetHeight = height
      }
      this.wetness = 1
    } else if (this.wetness > 0) {
      this.wetness *= Math.exp(-safeDt * DRY_RATE)
      if (!Number.isFinite(this.wetness) || this.wetness < .001) { this.wetness = 0; this.wetHeight = 0 }
    } else if (!Number.isFinite(this.wetness)) {
      this.wetness = 0; this.wetHeight = 0
    }
    this.surface = -Infinity
    if (!Number.isFinite(p.x + p.y + p.z)) { this.groundGain = 0; return }
    const gh = this.terrain.heightAt(p.x, p.z)
    if (!Number.isFinite(gh)) { this.groundGain = 0; return }
    this.groundHeight = gh
    const clearance = Math.max(0, p.y - gh)
    this.groundGain = Math.max(0, 1 - clearance / 8)
    const kind = this.groundGain > 0 && (this.terrain.groundAt?.(p.x, gh, p.z) ?? this.terrain.surfaceAt?.(p.x, p.z))
    if (!kind) { this.groundGain = 0; return }
    const rgb = groundColour(this.terrain.lookIndex?.() ?? 0, kind)
    this.groundColor.setRGB(rgb[0], rgb[1], rgb[2])
  }
}
