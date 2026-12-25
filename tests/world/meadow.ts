import * as THREE from 'three/webgpu'
import { GroundCover } from '../../src/world/terrain/groundcover'
import type { HeightSampler } from '../../src/world/terrain/sampler'

/**
 * A meadow a short drive from a pad: of the places 45 m to the side of each pad, the one where the most layers of
 * ground cover grow, and the most plants. Asked of the cover itself. A base stands beside most pads and moves when it
 * is laid out better, and some pads are on bare rock, so no fixed pad stays green.
 */
export function meadow(sampler: HeightSampler): { x: number; z: number } {
  let best = { x: 0, z: 0 }, most = [0, 0]
  for (const pad of sampler.data.layout.spawns) {
    const x = pad.x - pad.dirZ * 45, z = pad.z + pad.dirX * 45, camera = new THREE.PerspectiveCamera()
    camera.position.set(x, 0, z)
    const cover = new GroundCover(new THREE.Scene(), sampler, camera)
    try {
      cover.setLevel(2)
      cover.sliceMs = Infinity
      cover.update()
      const { drawn } = cover.stats(), grown = [drawn.filter(n => n > 0).length, drawn.reduce((a, b) => a + b, 0)]
      if (grown[0] > most[0] || (grown[0] === most[0] && grown[1] > most[1])) { best = { x, z }; most = grown }
    } finally { cover.dispose() }
  }
  return best
}
