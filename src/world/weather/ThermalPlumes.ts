import * as THREE from 'three/webgpu'
import { Fn, If, float, smoothstep, uniform, uv } from 'three/tsl'
import { localizedThermals, worldSeed } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { atmosphereValue, thermals } from './params'
import { plumePosition, thermalColumns } from './thermals'

const flecks = 16
const warmAir = new THREE.Color(0xff9868)
const steam = new THREE.Color(0xbbdada)
export class ThermalPlumes implements System {
  private time = 0
  private readonly calibrated = uniform(0)
  private readonly plumeGain = uniform(0.23)
  private readonly material = new THREE.MeshBasicNodeMaterial({
    color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  private readonly mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(), this.material, 12 * flecks)
  private readonly bubbles = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 12, 8),
    new THREE.MeshStandardNodeMaterial({ color: 0xb6d9d0, metalness: 0.05, roughness: 0.16,
      transparent: true, opacity: 0.32, depthWrite: false }),
    12 * 8,
  )
  private readonly point = new THREE.Object3D()

  constructor(private readonly game: Game, private readonly terrain: Terrain, _sunDirection: THREE.Vector3) {
    this.material.opacityNode = Fn(() => {
      const out = float(0).toVar()
      const local = uv().sub(0.5)
      const lx = local.x.toVar()
      // Uncalibrated plumes (default) skip per-pixel sin() bend completely.
      If(this.calibrated.greaterThan(0.5), () => {
        lx.addAssign(local.y.mul(8).sin().mul(0.16))
      })
      const d2 = lx.mul(lx).add(local.y.mul(local.y))
      // Skip sqrt() + smoothstep on the ~21.5% transparent corners outside radius 0.5.
      If(d2.lessThan(0.25), () => {
        out.assign(float(1).sub(smoothstep(0.02, 0.5, d2.sqrt())).mul(this.plumeGain))
      })
      return out
    })()
    this.mesh.name = 'thermal-plumes'
    this.mesh.setColorAt(0, steam)
    this.mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.mesh.instanceColor?.setUsage(THREE.StreamDrawUsage)
    applyCurve(this.material)
    this.mesh.frustumCulled = false
    registerAcrossWater(this.mesh, 'above')
    this.bubbles.name = 'thermal-bubbles'
    this.bubbles.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.bubbles.frustumCulled = false
    applyCurve(this.bubbles.material)
    registerAcrossWater(this.bubbles, 'above')
    game.scene.add(this.mesh, this.bubbles)
    this.update(0)
  }

  update(dt: number): void {
    this.time += dt
    const active = atmosphereValue() > 0.05 && thermals.value > 0
    if (!active && this.mesh.count === 0 && this.bubbles.count === 0) return
    const localized = localizedThermals.value > 0
    this.calibrated.value = localized ? 1 : 0
    this.plumeGain.value = localized ? 0.47 : 0.23
    const camera = this.game.camera
    let count = 0
    let bubbleCount = 0
    if (active) {
      const size = this.terrain.wrapSize
      const camX = camera.position.x, camZ = camera.position.z
      for (const c of thermalColumns(this.terrain, worldSeed.value)) {
        const x = size ? nearestImage(c.x, camX, size) : c.x
        const z = size ? nearestImage(c.z, camZ, size) : c.z
        const dx = x - camX, dz = z - camZ
        if (dx * dx + dz * dz > 78400) continue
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
        const height = localized ? c.height : 17
        const locRate = 4 / height
        const thermGain = thermals.value * (localized ? 7 : 1)
        const col = c.hotSpring ? steam : warmAir
        const offX = x - c.x, offZ = z - c.z
        for (let i = 0; i < flecks; i++) {
          const angle = i * 2.4 + c.x
          const phase = (this.time * (localized ? locRate : (0.09 + (i % 3) * 0.02)) + i * 0.618) % 1
          plumePosition(c, i, flecks, angle, phase, localized, this.point.position)
          this.point.position.x += offX
          this.point.position.z += offZ
          this.point.quaternion.copy(camera.quaternion)
          if (localized) this.point.rotateZ(0.28 * Math.sin(angle + phase * 4))
          const width = Math.sin(Math.PI * phase) * thermGain
          const ember = i % 3 === 0
          this.point.scale.set(width * (ember ? 0.17 : 0.7), width * (ember ? 0.26 : 2.1), 1)
          this.point.updateMatrix()
          this.mesh.setColorAt(count, col)
          this.mesh.setMatrixAt(count++, this.point.matrix)
        }
      }
    }
    this.bubbles.count = bubbleCount
    this.bubbles.visible = bubbleCount > 0
    if (bubbleCount) {
      this.bubbles.instanceMatrix.clearUpdateRanges()
      this.bubbles.instanceMatrix.addUpdateRange(0, bubbleCount * 16)
      this.bubbles.instanceMatrix.needsUpdate = true
    }
    this.mesh.count = count
    this.mesh.visible = count > 0
    if (count) {
      this.mesh.instanceMatrix.clearUpdateRanges()
      this.mesh.instanceMatrix.addUpdateRange(0, count * 16)
      this.mesh.instanceMatrix.needsUpdate = true
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.clearUpdateRanges()
        this.mesh.instanceColor.addUpdateRange(0, count * 3)
        this.mesh.instanceColor.needsUpdate = true
      }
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
