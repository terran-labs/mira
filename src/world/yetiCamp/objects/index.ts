import * as THREE from 'three/webgpu'
import { wovenWool } from '../../creatures/glacialFauna/yetiWool'
import { randomStream, scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import { shelter, windbreak } from './shelter'
import { sled } from './sled'
import { sightStones, type Sunset } from './stones'
import { Camp, PI } from './surface'
import { dryingRack, visitorSign, type VisitorGlyph } from './textiles'

interface CampOptions {
  seed: number
  mobile: boolean
  ground: Ground
  glyph: VisitorGlyph
  sunset?: Sunset
}

export function createCampObjects({ seed, mobile, ground, glyph, sunset }: CampOptions) {
  const root = new THREE.Group()
  root.name = 'Yeti camp objects'
  const phase = 2 * PI * randomStream(seed)()
  const visitor = glyph('visitor', seed)
  const timber = scenery(new THREE.MeshStandardNodeMaterial({
    side: THREE.DoubleSide, vertexColors: true, roughness: .93,
  }), mobile)
  const wool = wovenWool(mobile, { band: .087 })
  const levels = ([0, 1, 2] as const).map(detail => {
    const c = new Camp(ground, detail, mobile, phase)
    shelter(c)
    windbreak(c)
    dryingRack(c)
    sled(c, false)
    sled(c, true)
    visitorSign(c, visitor)
    sightStones(c, sunset)
    const meshes = [new THREE.Mesh(c.frame.geometry(), timber), new THREE.Mesh(c.wool.geometry(), wool)]
    for (const mesh of meshes) {
      mesh.name = `Yeti camp ${mesh.material === wool ? 'wool' : 'frame'} ${detail}`
      mesh.visible = detail === 0
      mesh.receiveShadow = !mobile
      mesh.castShadow = !mobile && detail > 0
      root.add(mesh)
    }
    return meshes
  })
  let shown = 0
  return {
    root,
    update(_seconds: number, _night: number, detail: 0 | 1 | 2, _look: 1 | 2 | 3) {
      if (shown === detail) return
      for (const mesh of levels[shown]) mesh.visible = false
      for (const mesh of levels[detail]) mesh.visible = true
      shown = detail
    },
    dispose() {
      root.removeFromParent()
      for (const meshes of levels) for (const mesh of meshes) mesh.geometry.dispose()
      root.clear()
      timber.dispose()
      wool.dispose()
    },
  }
}
