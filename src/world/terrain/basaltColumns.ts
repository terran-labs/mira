import * as THREE from 'three/webgpu'
import { hash2, lerp } from './noise'
import type { HeightSampler } from './sampler'
import type { OutcropArchetype, TerrainOutcropping } from './TerrainOutcroppings'

export const MAX_SITES = 10
type Ground = (x: number, z: number) => number

export function siteGround(it: TerrainOutcropping, sampler: HeightSampler): Ground {
  const c = Math.cos(it.yaw), s = Math.sin(it.yaw)
  return (x, z) => (sampler.heightAt(it.x + c * x * it.sx + s * z * it.sz,
    it.z - s * x * it.sx + c * z * it.sz) - it.y) / it.sy
}

export function buildBasaltSite(it: TerrainOutcropping, sampler: HeightSampler, lod: OutcropArchetype) {
  const seed = hash2(Math.floor(it.x * 128), Math.floor(it.z * 128), sampler.data.seed)
  return basaltColumns(lod, seed, siteGround(it, sampler), it.sy)
}

/** Local +Z runs downhill. The same seeded fall feeds all four levels.
 * The foot of each drum follows the sampled bed below ground, so there
 * is no exposed lip below a wheel and no separate collision proxy. */
export function basaltColumns(lod: OutcropArchetype, seed = 884, ground: Ground = () => 0, sy = 1): THREE.BufferGeometry {
  const noise = (i: number, channel: number) => hash2(i, channel, seed) / 0x80000000 - 1
  const supports: { first: number; end: number; count: number }[] = []
  const vertices: number[] = [], indices: number[] = [], tones: number[] = []
  function vertex(x: number, z: number, rise: number, tone: number, size: number) {
    vertices.push(x, ground(x, z) + rise / sy, z)
    tones.push(tone, rise, size)
    return vertices.length / 3 - 1
  }

  // A few falls along the contour, each scattering chips down its own fan.
  const drums = 5 + Math.floor((noise(0, 40) + 1) * 2.5)
  const falls = Array.from({ length: drums }, (_, i) => ({
    x: noise(i, 21) * 6.4, z: noise(i, 22) * 1.15,
  }))
  function fragment(i: number, chip: boolean) {
    const source = falls[i % drums]
    const travel = chip ? (1 + noise(i, 20)) ** 2 : 0
    const x = source.x + noise(i, 19) * (0.3 + travel * 0.69)
    const z = source.z + travel - 0.7
    const angle = noise(i, 23) * 1.55
    const c = Math.cos(angle), s = Math.sin(angle)
    const rx = (chip ? 0.26 : 0.89) * (1 + 0.46 * noise(i, 24))
    const rz = (chip ? 0.17 : 0.49) * (1 + 0.38 * noise(i, 25))
    const top = (chip ? 0.12 : 0.32) * (1 + 0.31 * noise(i, 28))
    const count = chip ? 4 : 6
    const first = vertices.length / 3
    const rim = []
    let lowest = ground(x, z)
    for (let j = 0; j < count; j++) {
      const a = (j + 0.1 * noise(i + 45, j)) * Math.PI * 2 / count
      const u = Math.cos(a) * rx, v = Math.sin(a) * rz
      const px = x + u * c - v * s, pz = z + u * s + v * c
      lowest = Math.min(lowest, ground(px, pz))
      rim.push({ x: px, z: pz })
      vertex(px, pz, -0.16, 0.5, top)
    }
    const detailed = !chip && lod < 2
    if (detailed) {
      for (const [j, point] of rim.entries()) {
        const px = lerp(x, point.x, 0.71), pz = lerp(z, point.z, 0.67)
        vertex(px, pz, top * (0.66 + 0.16 * noise(i + 82, j)), 0.82, top)
      }
    }
    const crown = vertex(x, z, top, 0.94, top)
    const bottom = vertex(x, z, (lowest - ground(x, z)) * sy - 0.38, 0.4, top)
    for (let j = 0; j < count; j++) {
      const a = first + j, b = first + (j + 1) % count
      indices.push(bottom, a, b)
      if (detailed) indices.push(a, a + count, b, b, a + count, b + count, crown, b + count, a + count)
      else indices.push(crown, b, a)
    }
    supports.push({ first, end: bottom + 1, count })
  }
  for (let i = 0; i < drums; i++) fragment(i, false)
  const chips = [76, 36, 14, 4][lod]
  for (let i = 0; i < chips; i++) fragment(80 + i, true)

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('basaltStone', new THREE.Float32BufferAttribute(tones, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.userData = { supports }
  return geometry
}
