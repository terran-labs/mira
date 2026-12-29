import * as THREE from 'three/webgpu'
import { stoneX, stoneZ } from '../layout'
import { wovenWool } from '../../creatures/glacialFauna/yetiWool'
import { keepsake } from '../../creatures/keepsakes'
import { randomStream, scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import { shelter, windbreak } from './shelter'
import { sled } from './sled'
import { Camp, cos, PI, sin } from './surface'
import { dryingRack, visitorSign, type VisitorGlyph } from './textiles'

interface CampOptions {
  seed: number
  mobile: boolean
  ground: Ground
  glyph: VisitorGlyph
}

/** The gap between two upright erratics frames a sliver of sky from the fire. */
function sightStones(c: Camp) {
  const slate = new THREE.Color(0x57565b), worn = new THREE.Color(0xb5afa1)
  for (const side of [-1, 1]) {
    const x = stoneX(side), z = stoneZ(side)
    const phase = c.phase + side
    const cleft = (u: number, v: number) => Math.exp(-((v - .58 + .083 * sin(2 * PI * u + phase)) ** 2) * 380)
    c.frame.panel(c.steps(6, 9, 12, 18), c.steps(4, 6, 9, 14), (u, v) => {
      const a = 2 * PI * u, b = -.82 + v * 2.34
      const grain = .086 * sin(3 * a + 4 * v + phase) + .054 * cos(7 * a - 9 * v)
      const r = cos(b) * (.48 - .105 * v + grain - .047 * cleft(u, v))
      const h = .43 + (.98 - .16 * side) * sin(b) + .075 * sin(2 * a + phase) * cos(b)
      return c.foot(x + r * cos(a) + .12 * side * v, z + .76 * r * sin(a), h)
    }, (u, v) => slate.clone().lerp(worn, .16 + .43 * v + .09 * sin(12 * PI * u + phase + v))
      .multiplyScalar((.68 + .4 * v) * (1 - .35 * cleft(u, v))), true)
  }
}

export function createCampObjects({ seed, mobile, ground, glyph }: CampOptions) {
  const root = new THREE.Group()
  root.name = 'Yeti camp objects'
  const phase = 2 * PI * randomStream(seed)()
  const visitor = glyph('visitor', seed)
  const timber = keepsake('camp timber', () => scenery(new THREE.MeshStandardNodeMaterial({
    side: THREE.DoubleSide, vertexColors: true, roughness: .93,
  }), mobile))
  const wool = keepsake('camp wool', () => wovenWool(mobile, { band: .087 }))
  const levels = ([0, 1, 2] as const).map(detail => {
    const c = new Camp(ground, detail, mobile, phase)
    shelter(c)
    windbreak(c)
    dryingRack(c)
    sled(c, false)
    sled(c, true)
    visitorSign(c, visitor)
    sightStones(c)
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
    contactGeometry: levels[2].map(m => m.geometry),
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
