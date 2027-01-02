import * as THREE from 'three/webgpu'
import { REEF_FISH, reefFish } from './reefFish'

const streams = ['shoalCenter', 'fishOrbit', 'fishTint', 'fishSeparation'] as const
type School = THREE.Mesh<THREE.InstancedBufferGeometry>

/** Schools keep their own culling bounds and reactions to traffic, even across
 * the world seam. Pack only the visible ranges into one draw per species. */
export class ReefSchools {
  readonly mesh: School
  private readonly ranges

  constructor(kind: number, schools: School[]) {
    const size = schools.reduce((sum, s) => sum + s.geometry.instanceCount, 0)
    const body = reefFish(kind)
    const geometry = new THREE.InstancedBufferGeometry()
    // Three starts at an endless count, and the warmup draws this before the first sync. The one fish
    // drawn until then has no size: its streams are still zero (#1942).
    geometry.instanceCount = 1
    geometry.setAttribute('position', new THREE.BufferAttribute(body.pos, 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(body.nor, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(body.col, 3))
    geometry.setAttribute('fishSurf', new THREE.BufferAttribute(body.surf, 4))
    geometry.setIndex(new THREE.BufferAttribute(body.index, 1))
    for (const name of streams) {
      const width = schools[0].geometry.attributes[name].itemSize
      geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(size*width), width))
    }
    const mesh = this.mesh = new THREE.Mesh(geometry, schools[0].material)
    mesh.name = schools[0].name
    mesh.userData.reefKind = REEF_FISH[kind].name
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    mesh.receiveShadow = schools[0].receiveShadow
    this.ranges = schools.map(school => ({ school, first: -1, count: 0, version: -1 }))
  }

  sync() {
    const target = this.mesh.geometry
    let count = 0
    for (const range of this.ranges) {
      const { school } = range
      if (!school.visible) {
        range.first = -1
        continue
      }
      const source = school.geometry
      const n = source.instanceCount
      const moved = range.first !== count || range.count !== n
      const version = (source.attributes.fishSeparation as THREE.BufferAttribute).version
      if (moved || version !== range.version) {
        // In a steady view only a school parting around a visitor changes.
        for (const key of streams) {
          if (!moved && key !== 'fishSeparation') continue
          const dst = target.attributes[key] as THREE.BufferAttribute
          const a = source.attributes[key].array
          dst.array.set(n === a.length/dst.itemSize ? a : a.subarray(0,n*dst.itemSize), count*dst.itemSize)
          dst.needsUpdate = true
        }
        range.first = count
        range.count = n
        range.version = version
      }
      count += n
    }
    target.instanceCount = count
    this.mesh.visible = count > 0
  }
}
