/** The Tag locator shares its material and overhead slots with the Search compass. */
import * as THREE from 'three/webgpu'
import type { Game, System } from '../core/Game'
import type { Vehicle } from '../vehicles/Vehicle'
import { buildItMarkerGeometry } from '../world/markers/glyphs'
import { Hologram } from '../world/markers/hologram'
import { overheadLayout } from '../world/markers/overheadLayout'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'
import { itMarkerVisible } from './itMarkerRules'

export { buildItMarkerGeometry }

export class ItMarker implements System {
  target: Vehicle | null = null
  local: Vehicle | null = null
  readonly mesh: Hologram
  private readonly layout: ReturnType<typeof overheadLayout>
  private readonly cam = new THREE.Vector3()
  private readonly unhide?: () => void
  private t = 0
  private disposed = false

  constructor(private readonly game: Game) {
    this.layout = overheadLayout(game)
    this.mesh = new Hologram(game, buildItMarkerGeometry())
    this.mesh.tint.setRGB(0.025, 1, 0.58)
    this.mesh.name = 'Tag locator'
    this.mesh.renderOrder = 10
    this.mesh.visible = false
    registerAcrossWater(this.mesh, 'origin')
    game.scene.add(this.mesh)
    this.unhide = game.hideInCapture?.(this.mesh)
  }

  update(dt: number): void {
    if (this.disposed) return
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.t += step
    const v = this.target
    if (v && !v.detached) {
      this.game.camera.getWorldPosition(this.cam)
      const distance = this.cam.distanceTo(v.object.position)
      if (Number.isFinite(distance) && itMarkerVisible(v, this.local, distance)) {
        this.layout.placeMode(v, this.mesh, this.cam, v === this.local, step)
        this.mesh.light.z = this.t * 2.2
        return
      }
    }
    this.mesh.visible = false
    this.layout.clearMode()
  }

  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.layout.clearMode()
    this.unhide?.()
    unregisterAcrossWater(this.mesh)
    this.game.scene.remove(this.mesh)
    this.mesh.release()
  }
}
