import { Float32BufferAttribute, Mesh, PlaneGeometry, Scene } from 'three/webgpu'
import { worldLavaAltitude } from '../../shared/params'
import type { System } from '../core/Game'
import { retire } from '../core/retire'
import type { Terrain } from '../world/Terrain'
import { createLavaMaterial } from './material'

export class LavaSurface implements System {
  readonly mesh: Mesh
  private readonly shader = createLavaMaterial(false, true)
  private lastAltitude = NaN
  private disposed = false
  constructor(private readonly scene: Scene, terrain: Pick<Terrain, 'size' | 'heightAt'>) {
    const geometry = new PlaneGeometry(terrain.size, terrain.size, 128, 128)
    geometry.rotateX(-Math.PI / 2)
    const positions = geometry.attributes.position, uv = geometry.attributes.uv
    const posArr = positions.array as Float32Array
    const uvArr = uv.array as Float32Array
    const count = positions.count
    const ground = new Float32Array(count)
    for (let i = 0, p3 = 0, u2 = 0; i < count; i++, p3 += 3, u2 += 2) {
      const x = posArr[p3], z = posArr[p3 + 2]
      const h = terrain.heightAt(x, z)
      ground[i] = Number.isFinite(h) ? h : 0
      uvArr[u2] = x
      uvArr[u2 + 1] = z
    }
    uv.needsUpdate = true
    geometry.setAttribute('groundHeight', new Float32BufferAttribute(ground, 1))
    this.mesh = new Mesh(geometry, this.shader.material)
    scene.add(this.mesh)
    this.update(0)
  }
  update(dt: number) {
    if (this.disposed) return
    const rawAlt = worldLavaAltitude.value
    const alt = Number.isFinite(rawAlt) ? rawAlt : 0
    if (alt !== this.lastAltitude) {
      this.lastAltitude = alt
      this.mesh.position.y = alt
    }
    this.shader.update(dt, alt)
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.shader.material.dispose(); retire(this.mesh)
  }
}
