import * as THREE from 'three/webgpu'
import { abs, cameraPosition, float, fract, positionWorld, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { worldSeed } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { cameraInWaterNode } from '../water/daylight'
import { atmosphereValue, thermals } from './params'
import { thermalColumns } from './thermals'

/** Three tapering strips share a draw across every column. UV height carries the rising glow. */
function ribbonGeometry(): THREE.BufferGeometry {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  for (let strand = 0; strand < 3; strand++) {
    const start = positions.length / 3
    for (let i = 0; i <= 20; i++) {
      const h = i / 20
      const angle = strand * 2.094 + h * 4.8
      for (const side of [0, 1]) {
        const a = angle + (side - 0.5) * 0.22
        positions.push(Math.cos(a) * 0.55, h, Math.sin(a) * 0.55)
        uvs.push(side, h)
      }
      const j = start + i * 2
      if (i < 20) indices.push(j, j + 1, j + 2, j + 2, j + 1, j + 3)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  return g
}

export class ThermalPlumes implements System {
  private readonly clock = uniform(0)
  private readonly strength = uniform(0)
  private readonly material = new THREE.MeshBasicNodeMaterial({
    color: 0xffcb9f, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  })
  private readonly mesh = new THREE.InstancedMesh(ribbonGeometry(), this.material, 16)
  private readonly matrix = new THREE.Matrix4()
  private previousColumns?: ReturnType<typeof thermalColumns>
  private readonly targets = new Float64Array(16 * 2).fill(NaN)

  constructor(private readonly game: Game, private readonly terrain: Terrain, sunDirection: THREE.Vector3) {
    const h = uv().y
    const wave = sin(fract(h.mul(1.7).sub(this.clock.mul(0.14))).mul(6.283)).mul(0.5).add(0.5)
    const edge = float(1).sub(abs(uv().x.mul(2).sub(1)))
    const distanceFade = smoothstep(180, 560, positionWorld.distance(cameraPosition)).oneMinus()
    this.material.opacityNode = wave.mul(edge).mul(smoothstep(0, 0.12, h))
      .mul(smoothstep(0.55, 1, h).oneMinus()).mul(distanceFade).mul(this.strength)
      // Not from under water. The strands are additive and skip the water's fog and refraction,
      // so through the surface they read as bright bands laid over the murk, not as distant air.
      .mul(cameraInWaterNode.oneMinus())
    // Forward scattering warms ribbons seen toward the sun. Their feet keep a geothermal glow.
    const viewRay = positionWorld.sub(cameraPosition).normalize()
    const sunward = smoothstep(0.45, 1, viewRay.dot(uniform(sunDirection)))
    const warmth = h.oneMinus().mul(0.55).add(sunward.mul(0.45))
    this.material.colorNode = vec3(1, float(0.88).sub(warmth.mul(0.25)), float(0.77).sub(warmth.mul(0.39)))
    this.material.forceSinglePass = true
    applyCurve(this.material)
    this.mesh.frustumCulled = false
    this.mesh.count = 0
    game.scene.add(this.mesh)
    this.update(0)
  }

  update(dt: number): void {
    this.clock.value += dt
    this.strength.value = 0.22 * thermals.value
    this.mesh.visible = atmosphereValue() > 0.05 && this.strength.value > 0
    if (!this.mesh.visible) return
    const columns = thermalColumns(this.terrain, worldSeed.value)
    const p = this.game.camera.position
    const size = this.terrain.wrapSize
    let count = 0
    let changed = this.previousColumns !== columns
    for (const c of columns) {
      const x = size ? nearestImage(c.x, p.x, size) : c.x
      const z = size ? nearestImage(c.z, p.z, size) : c.z
      const range = 560 + c.radius
      if ((x - p.x) ** 2 + (z - p.z) ** 2 > range ** 2) continue
      if (this.previousColumns !== columns || this.targets[count * 2] !== x || this.targets[count * 2 + 1] !== z) {
        this.matrix.makeScale(c.radius, c.height, c.radius)
        this.matrix.setPosition(x, c.y, z)
        this.mesh.setMatrixAt(count, this.matrix)
        this.targets[count * 2] = x
        this.targets[count * 2 + 1] = z
        changed = true
      }
      count++
    }
    this.previousColumns = columns
    this.mesh.count = count
    if (changed) this.mesh.instanceMatrix.needsUpdate = true
  }

  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
