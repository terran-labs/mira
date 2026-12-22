/** Plasma Thunder's charge: a few flecks spiralling in to the muzzle. One instanced draw per charge. */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../shared/params'
import type { Game } from '../core/Game'
import { graphicsLevel, levelNumber } from '../core/quality'
import { warmGear } from './warm'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'

/** The most motes ever drawn: the instanced mesh is built for this many, so the count can be tuned without building anything. */
const COUNT = 24
const DEG_TO_RAD = Math.PI / 180
const TWO_PI = Math.PI * 2
const group = 'Gear: Plasma Thunder', scope = 'client' as const
/**
 * The charge as a few bright flecks on a tidy spiral (the owner, #213: replace the
 * view-obscuring charging particles seen inside the cockpit "with subtle, clean spiraling
 * particles"). The swarm used to mill about the cockpit's centre, which is the driver's eye,
 * so from the seat it filled the view.
 */
export const thunderMotes = defineParam({ id: 'thunder.chargeMotes', label: 'Charge flecks', group, scope, default: 9, min: 0, max: COUNT, step: 1 })
export const thunderMoteSize = defineParam({ id: 'thunder.chargeMoteSize', label: 'Charge fleck size (cm)', group, scope, default: 1.6, min: 0.4, max: 8, step: 0.1 })
/** No fleck comes nearer the line of sight than this, seen from the cockpit: the middle of the view stays clear. */
export const thunderMoteClear = defineParam({ id: 'thunder.chargeClear', label: 'Charge flecks keep clear of the aim by (°)', group, scope, default: 17, min: 5, max: 40, step: 1 })
export const thunderMoteTurns = defineParam({ id: 'thunder.chargeTurns', label: 'Charge spiral, turns a second at full charge', group, scope, default: 0.9, min: 0, max: 4, step: 0.05 })

export class ChargeMotes {
  private readonly geometry = new THREE.SphereGeometry(0.08, 6, 4)
  readonly mesh: THREE.InstancedMesh
  private readonly unwarm: () => void
  private warming = 0
  /** Turns the spiral has made: advanced by the charge, so it winds up as the charge builds. */
  private turn = 0
  private last = 0
  private lastClearDeg = NaN
  private cachedClearTan = 0

  constructor(game: Game, material: THREE.Material, private readonly seed = 23) {
    this.mesh = new THREE.InstancedMesh(this.geometry, material, COUNT)
    this.mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
    for (let i = 0; i < COUNT; i++) this.mesh.setMatrixAt(i, hidden)
    registerAcrossWater(this.mesh, 'auto')
    game.scene.add(this.mesh)
    this.unwarm = warmGear(game, [], () => { this.warming = 2 }, () => [this.mesh])
  }

  /**
   * Draw the charge at `at` (the muzzle: the cockpit's centre) on a vehicle facing `facing`
   * (its forward is -Z). `charge` is 0..1 while charging and below 0 when there is none.
   *
   * The flecks ride one spiral wound on a cone that opens ahead of the muzzle along the
   * vehicle's nose: each starts at the cone's wide mouth, 3 m ahead, and is drawn in along
   * it toward the muzzle, shrinking the circle it turns on as it comes. A cone, so that from
   * the driver's seat every fleck stays the same angle off the line of sight (the clear
   * angle and a little more) however near it is: a ring round the view, never across it.
   */
  update(at: THREE.Vector3, charge: number, time: number, facing?: THREE.Quaternion): void {
    const safeTime = Number.isFinite(time) ? time : this.last
    const validPos = Number.isFinite(at.x) && Number.isFinite(at.y) && Number.isFinite(at.z)
    const active = Number.isFinite(charge) && charge >= 0 && validPos
    if (!active && this.warming === 0) {
      if (this.mesh.visible) this.mesh.visible = false
      this.last = safeTime
      return
    }
    if (validPos) this.mesh.position.copy(at)
    if (facing && Number.isFinite(facing.x + facing.y + facing.z + facing.w)) this.mesh.quaternion.copy(facing)
    const few = levelNumber(graphicsLevel.value) === 0
    const count = Math.min(COUNT, Math.max(0, Math.round(thunderMotes.value * (few ? 0.5 : 1))))
    const meshCount = count > 1 ? count : 1
    this.mesh.count = meshCount
    const dt = Math.min(0.1, Math.max(0, safeTime - this.last))
    this.last = safeTime
    const c = Number.isFinite(charge) ? Math.max(0, Math.min(1, charge)) : 0
    // It winds up: a slow turn as the charge starts, the full rate when it is ready.
    const nextTurn = this.turn + dt * thunderMoteTurns.value * (0.35 + 0.65 * c)
    this.turn = nextTurn - Math.floor(nextTurn)
    const clearDeg = Math.max(5, Math.min(40, thunderMoteClear.value))
    if (clearDeg !== this.lastClearDeg) {
      this.lastClearDeg = clearDeg
      this.cachedClearTan = Math.tan(clearDeg * DEG_TO_RAD)
    }
    const clear = this.cachedClearTan
    const size = thunderMoteSize.value * 0.125
    const arr = this.mesh.instanceMatrix.array as Float32Array
    const invCount = 1 / meshCount
    const timeOff = safeTime * 0.22 + this.seed * 0.013
    const timeOffFrac = timeOff - Math.floor(timeOff)
    const aheadScale = 1 - 0.2 * c
    const sizeScale = size * (0.7 + 0.5 * c)
    const angle0 = (this.turn + timeOffFrac) * TWO_PI
    const stepAngle = invCount * TWO_PI
    let cosA = Math.cos(angle0), sinA = Math.sin(angle0)
    const stepC = Math.cos(stepAngle), stepS = Math.sin(stepAngle)
    for (let i = 0; i < meshCount; i++) {
      // Evenly spaced along the spiral, all drifting in toward the muzzle and starting again.
      let along = i * invCount + timeOffFrac
      if (along >= 1) along -= 1
      // 3 m ahead at the mouth, 1.1 m at the near end; the charge draws the whole spiral in a little.
      const ahead = (3 - 1.9 * along) * aheadScale
      // Just outside the clear angle at the near end, a few degrees wider at the mouth.
      const radius = ahead * (clear + 0.1 * (1 - along))
      // In at the mouth and out at the near end without a pop; a touch larger as the charge fills.
      const a5 = along * 5, b5 = (1 - along) * 5
      let fade = a5 < b5 ? a5 : b5
      if (fade > 1) fade = 1
      const sc = active && i < count ? sizeScale * fade : 0
      const o = i * 16
      arr[o] = sc; arr[o + 5] = sc; arr[o + 10] = sc
      arr[o + 12] = cosA * radius; arr[o + 13] = sinA * radius; arr[o + 14] = -ahead
      const nextCos = cosA * stepC - sinA * stepS
      sinA = sinA * stepC + cosA * stepS
      cosA = nextCos
    }
    this.mesh.instanceMatrix.clearUpdateRanges()
    this.mesh.instanceMatrix.addUpdateRange(0, meshCount * 16)
    this.mesh.instanceMatrix.needsUpdate = true
    const vis = (active && count > 0) || this.warming > 0
    if (this.mesh.visible !== vis) this.mesh.visible = vis
    if (this.warming > 0) this.warming--
  }

  hide(): void { this.mesh.visible = false }
  dispose(): void { unregisterAcrossWater(this.mesh); this.unwarm(); this.mesh.removeFromParent(); this.mesh.dispose(); this.geometry.dispose() }
}
