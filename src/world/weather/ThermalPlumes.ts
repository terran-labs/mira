import * as THREE from 'three/webgpu'
import { float, smoothstep, uv } from 'three/tsl'
import { worldSeed } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { atmosphereValue, thermals } from './params'
import { thermalColumns } from './thermals'

const flecks = 16
export class ThermalPlumes implements System {
  private time = 0
  private readonly material = new THREE.MeshBasicNodeMaterial({
    color: 0xff9868, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  private readonly mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(), this.material, 12 * flecks)
  private readonly point = new THREE.Object3D()

  constructor(private readonly game: Game, private readonly terrain: Terrain, _sunDirection: THREE.Vector3) {
    const d = uv().sub(0.5).length()
    this.material.opacityNode = float(1).sub(smoothstep(0.02, 0.5, d)).mul(0.23)
    applyCurve(this.material)
    this.mesh.frustumCulled = false
    registerAcrossWater(this.mesh, 'above')
    game.scene.add(this.mesh)
    this.update(0)
  }

  update(dt: number): void {
    this.time += dt
    const camera = this.game.camera
    let count = 0
    for (const c of thermalColumns(this.terrain, worldSeed.value)) {
      if (atmosphereValue() <= 0.05 || thermals.value <= 0) break
      const size = this.terrain.wrapSize
      const x = size ? nearestImage(c.x, camera.position.x, size) : c.x
      const z = size ? nearestImage(c.z, camera.position.z, size) : c.z
      if (Math.hypot(x - camera.position.x, z - camera.position.z) > 280) continue
      for (let i = 0; i < flecks; i++) {
        const angle = i * 2.4 + c.x
        const phase = (this.time * (0.09 + (i % 3) * 0.02) + i * 0.618) % 1
        const radius = 1 + i % 6
        const drift = Math.sin(angle + phase * 5) * phase
        this.point.position.set(x + Math.cos(angle) * radius + drift, c.y + phase * 17, z + Math.sin(angle) * radius)
        this.point.quaternion.copy(camera.quaternion)
        const width = Math.sin(Math.PI * phase) * thermals.value
        const ember = i % 3 === 0
        this.point.scale.set(width * (ember ? 0.17 : 0.7), width * (ember ? 0.26 : 2.1), 1)
        this.point.updateMatrix()
        this.mesh.setMatrixAt(count++, this.point.matrix)
      }
    }
    this.mesh.count = count
    this.mesh.visible = count > 0
    if (count) this.mesh.instanceMatrix.needsUpdate = true
  }

  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }

  dispose(): void {
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
