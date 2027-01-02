import { Matrix4, Object3D, Vector3 } from 'three/webgpu'
import { rigidCurve } from '../../../shared/previewParams'
import { copyCurveState, curveOffsetAt, rigidCurveMatrix } from '../../world/curve'
import type { Terrain } from '../../world/Terrain'

/** Threshold (m) distinguishing an elevated or underground non-terrain collider from terrain heightAt. */
const NON_TERRAIN_CLEARANCE = 0.08
/** Threshold (m) above terrain where a low kerb/rock still retains its physics contact plane. */
const LOW_OBSTACLE_CLEARANCE = 0.015

/** Solves the drawn hub height along its existing suspension axis against a sampled support plane. */
export class WheelRenderSupport {
  private readonly bend = new Vector3()
  private readonly rootWorld = new Matrix4()
  private readonly drawnToLocal = new Matrix4()
  private readonly pivot = new Vector3()
  private readonly point = new Vector3()
  private readonly tangent = new Vector3()
  private readonly across = new Vector3()
  private readonly offset = new Vector3()
  private readonly hubWorld = new Vector3()
  private readonly terrainPoint = new Vector3()
  private readonly terrainNormal = new Vector3()
  readonly normal = new Vector3()

  setFrame(root: Object3D): void {
    root.updateWorldMatrix(true, false)
    this.rootWorld.copy(root.matrixWorld)
    copyCurveState(this.bend)
    if (!rigidCurve.value) this.bend.z = 0
    this.pivot.setFromMatrixPosition(root.matrixWorld)
    rigidCurveMatrix(this.bend, this.pivot, this.drawnToLocal)
      .multiply(root.matrixWorld).invert()
  }

  private toLocal(point: Vector3): Vector3 {
    curveOffsetAt(this.bend, point.x, point.y, point.z, this.offset)
    return point.add(this.offset).applyMatrix4(this.drawnToLocal)
  }

  setPlane(point: Vector3, normal: Vector3): boolean {
    // Use a symmetric sample to get the tangent of the rendered surface at the contact.
    this.tangent.set(normal.y, -normal.x, 0).normalize()
    this.across.crossVectors(normal, this.tangent)
    this.point.copy(point)
    this.point.addScaledVector(this.tangent, -.05)
    this.toLocal(this.point)
    this.tangent.multiplyScalar(.05).add(point)
    this.toLocal(this.tangent).sub(this.point)
    this.point.copy(point).addScaledVector(this.across, -.05)
    this.toLocal(this.point)
    this.across.multiplyScalar(.05).add(point)
    this.toLocal(this.across).sub(this.point)
    this.normal.crossVectors(this.tangent, this.across).normalize()
    this.toLocal(this.point.copy(point))
    // A wall or a nearly sideways suspension can't support articulation along this axis.
    return this.normal.y > .5
  }

  height(hub: Vector3, treadExtent: number): number {
    const n = this.normal, p = this.point
    if (!(n.y > 1e-4) || !Number.isFinite(treadExtent + hub.x + hub.y + hub.z)) return hub.y
    return p.y + (treadExtent + n.x * (p.x - hub.x) + n.z * (p.z - hub.z)) / n.y
  }

  /**
   * Sample the current drawn terrain surface (clipmap bicubic + micro-displacement + ice) directly
   * under `(wx, wz)`, returning false when unavailable or too steep for suspension seating.
   */
  private setCurrentTerrainPlane(terrain: Terrain, wx: number, wz: number, wheelRadius: number): boolean {
    const sample = terrain.renderHeightAt
    if (!sample) return false
    const e = Math.min(0.22, Math.max(0.08, wheelRadius * 0.45))
    const hC = sample.call(terrain, wx, wz)
    const hXp = sample.call(terrain, wx + e, wz)
    const hXm = sample.call(terrain, wx - e, wz)
    const hZp = sample.call(terrain, wx, wz + e)
    const hZm = sample.call(terrain, wx, wz - e)
    if (!Number.isFinite(hC + hXp + hXm + hZp + hZm)) return false
    const slopeX = (hXp - hXm) / (2 * e)
    const slopeZ = (hZp - hZm) / (2 * e)
    // On any planar slope, 0.5*(h+ + h-) - hC is identically zero. Only a strictly concave fold
    // (such as a valley transition or micro-ripple trough wall) lifts the tire footprint slightly
    // so the shoulders rest on both sides of the fold instead of cutting through it.
    const concaveX = Math.max(0, 0.5 * (hXp + hXm) - hC)
    const concaveZ = Math.max(0, 0.5 * (hZp + hZm) - hC)
    this.terrainPoint.set(wx, hC + Math.max(concaveX, concaveZ), wz)
    this.terrainNormal.set(-slopeX, 1, -slopeZ).normalize()
    return this.setPlane(this.terrainPoint, this.terrainNormal)
  }

  /**
   * Solve the drawn hub's local Y along its suspension axis against both the physics support plane
   * and (when over terrain) the current rendered terrain surface under the wheel's current world XZ
   * (#2150). Handles high-speed 1-step forward travel, approaching airborne touchdown frames, and
   * terrain micro-displacement / bicubic offsets while preserving exact Rapier plane seating on
   * elevated bridges, ramps, pads, rocks, caves, and tilted test planes.
   */
  seatHubY(
    hub: Vector3,
    grounded: boolean,
    point: Vector3,
    normal: Vector3,
    terrain: Terrain | undefined,
    wheelRadius: number,
    reachFor: (localNormal: Vector3) => number | null,
  ): number | null {
    const hasRenderTerrain = Boolean(terrain?.renderHeightAt)
    if (!hasRenderTerrain) {
      if (!grounded || !this.setPlane(point, normal)) return null
      const reach = reachFor(this.normal)
      return reach !== null && Number.isFinite(reach) ? this.height(hub, reach) : null
    }

    this.hubWorld.copy(hub).applyMatrix4(this.rootWorld)
    const wx = this.hubWorld.x, wy = this.hubWorld.y, wz = this.hubWorld.z
    const physAtHub = terrain!.heightAt(wx, wz)
    const inCave = terrain!.supportBelow
      ? terrain!.supportBelow(wx, wy + 0.5, wz) < physAtHub - 0.25
      : false

    if (grounded) {
      const physAtEff = terrain!.heightAt(point.x, point.z)
      const effOffset = point.y - physAtEff
      const nonTerrain = inCave || Math.abs(effOffset) > NON_TERRAIN_CLEARANCE
      if (nonTerrain) {
        if (!this.setPlane(point, normal)) return null
        const reach = reachFor(this.normal)
        return reach !== null && Number.isFinite(reach) ? this.height(hub, reach) : null
      }

      let physY: number | null = null
      if (effOffset > LOW_OBSTACLE_CLEARANCE && this.setPlane(point, normal)) {
        const reach = reachFor(this.normal)
        if (reach !== null && Number.isFinite(reach)) physY = this.height(hub, reach)
      }

      let terrainY: number | null = null
      if (this.setCurrentTerrainPlane(terrain!, wx, wz, wheelRadius)) {
        const reach = reachFor(this.normal)
        if (reach !== null && Number.isFinite(reach)) terrainY = this.height(hub, reach)
      }

      if (terrainY !== null && physY !== null) return Math.max(physY, terrainY)
      if (terrainY !== null) return terrainY
      if (physY !== null) return physY
      if (this.setPlane(point, normal)) {
        const reach = reachFor(this.normal)
        if (reach !== null && Number.isFinite(reach)) return this.height(hub, reach)
      }
      return null
    }

    // Airborne at the previous physics step: only tuck upward if the current interpolated pose has
    // already entered rising terrain (never pull an airborne wheel down).
    if (inCave || wy > physAtHub + wheelRadius + 0.6) return null
    if (!this.setCurrentTerrainPlane(terrain!, wx, wz, wheelRadius)) return null
    const reach = reachFor(this.normal)
    if (reach === null || !Number.isFinite(reach)) return null
    const terrainY = this.height(hub, reach)
    return terrainY > hub.y ? terrainY : null
  }
}
