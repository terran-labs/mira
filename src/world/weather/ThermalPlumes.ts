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
const warmAir = new THREE.Color(0xff9868)
const steam = new THREE.Color(0xbbdada)
export class ThermalPlumes implements System {
  private time = 0
  private readonly material = new THREE.MeshBasicNodeMaterial({
    color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  private readonly mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(), this.material, 12 * flecks)
  private readonly bubbles = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 12, 8),
    new THREE.MeshPhysicalNodeMaterial({ color: 0xb6d9d0, metalness: 0.05, roughness: 0.16,
      transparent: true, opacity: 0.32, depthWrite: false }),
    12 * 8,
  )
  private readonly point = new THREE.Object3D()

  constructor(private readonly game: Game, private readonly terrain: Terrain, _sunDirection: THREE.Vector3) {
    const d = uv().sub(0.5).length()
    this.material.opacityNode = float(1).sub(smoothstep(0.02, 0.5, d)).mul(0.23)
    applyCurve(this.material)
    this.mesh.frustumCulled = false
    registerAcrossWater(this.mesh, 'above')
    this.bubbles.frustumCulled = false
    applyCurve(this.bubbles.material)
    registerAcrossWater(this.bubbles, 'above')
    game.scene.add(this.mesh, this.bubbles)
    this.update(0)
  }

  update(dt: number): void {
    this.time += dt
    const camera = this.game.camera
    let count = 0
    let bubbleCount = 0
    for (const c of thermalColumns(this.terrain, worldSeed.value)) {
      if (atmosphereValue() <= 0.05 || thermals.value <= 0) break
      const size = this.terrain.wrapSize
      const x = size ? nearestImage(c.x, camera.position.x, size) : c.x
      const z = size ? nearestImage(c.z, camera.position.z, size) : c.z
      if (Math.hypot(x - camera.position.x, z - camera.position.z) > 280) continue
      if (c.hotSpring) {
        for (let i = 0; i < 8; i++) {
          const cycle = this.time * (0.6 + i * 0.035) + i * 0.618
          const phase = cycle % 1
          const angle = c.x + i * 2.4 + Math.floor(cycle) * 1.73
          const radius = (1 + i % 4) * 0.75
          const width = Math.sin(Math.PI * phase) * (0.12 + (i % 3) * 0.09)
          this.point.position.set(x + radius * Math.cos(angle), c.y + width * 0.46, z + radius * Math.sin(angle))
          this.point.quaternion.identity()
          this.point.scale.set(width, width * 0.45, width)
          this.point.updateMatrix()
          this.bubbles.setMatrixAt(bubbleCount++, this.point.matrix)
        }
      }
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
        this.mesh.setColorAt(count, c.hotSpring ? steam : warmAir)
        this.mesh.setMatrixAt(count++, this.point.matrix)
      }
    }
    this.bubbles.count = bubbleCount
    this.bubbles.visible = bubbleCount > 0
    if (bubbleCount) this.bubbles.instanceMatrix.needsUpdate = true
    this.mesh.count = count
    this.mesh.visible = count > 0
    if (count) {
      this.mesh.instanceMatrix.needsUpdate = true
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    }
  }

  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh, this.bubbles] }

  dispose(): void {
    unregisterAcrossWater(this.bubbles)
    this.bubbles.removeFromParent()
    this.bubbles.dispose()
    this.bubbles.geometry.dispose()
    this.bubbles.material.dispose()
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
