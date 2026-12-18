import * as THREE from 'three/webgpu'
import { SPECIES, TREE_STRIDE } from '../terrain/forest'
import { SIERRA_CROWN_HEIGHT } from '../terrain/sierraForest'
import type { TerrainData } from '../terrain/generate'
import type { WaterBed } from './bed'

export type SierraCanopy = Pick<TerrainData, 'size' | 'trees' | 'settings'>

/** R is the untouched bed. G is the tapered crown height from the actual generated trees. */
export function createSierraCanopyBed(bind: (texture: THREE.DataTexture) => void) {
  let bed: WaterBed | undefined
  let packed: THREE.DataTexture | undefined
  const release = () => { packed?.dispose(); packed = undefined }
  return {
    dispose: release,
    setBed(next: WaterBed) {
      release()
      bed = next
      bind(next.texture)
    },
    setCanopy(data: SierraCanopy) {
      release()
      if (!bed) return
      bind(bed.texture)
      if (data.size !== bed.size || !data.settings.treeCover || !data.trees.length) return
      const { width, height, data: native } = bed.texture.image
      if (!(native instanceof Uint16Array) || width !== height || native.length !== width * height) return
      const values = new Uint16Array(native.length * 2)
      for (let i = 0; i < native.length; i++) values[i * 2] = native[i]
      const metre = width / bed.size
      const toHalf = THREE.DataUtils.toHalfFloat
      const wrap = (i: number) => ((i % width) + width) % width
      for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
        const species = data.trees[i + 4]
        const height = species === SPECIES.alpineKrum ? SIERRA_CROWN_HEIGHT.krum
          : species === SPECIES.alpineHemlock || species === SPECIES.broadleaf ? SIERRA_CROWN_HEIGHT.hemlock
          : species === SPECIES.conifer || species === SPECIES.alpineFir ? SIERRA_CROWN_HEIGHT.fir : 0
        if (!height) continue
        const scale = data.trees[i + 3]
        const x = data.trees[i] * metre + width * 0.5
        const z = data.trees[i + 2] * metre + width * 0.5
        const radius = Math.max(0.83, scale * 3.2 * metre)
        for (let iz = Math.ceil(z - radius); iz <= Math.floor(z + radius); iz++) {
          for (let ix = Math.ceil(x - radius); ix <= Math.floor(x + radius); ix++) {
            const r = Math.hypot(ix - x, iz - z) / radius
            if (r >= 1) continue
            const index = 2 * (wrap(iz) * width + wrap(ix)) + 1
            values[index] = Math.max(values[index], toHalf(scale * height * (1 - r * r)))
          }
        }
      }
      packed = new THREE.DataTexture(values, width, height, THREE.RGFormat, THREE.HalfFloatType)
      packed.wrapS = packed.wrapT = THREE.RepeatWrapping
      packed.minFilter = packed.magFilter = THREE.LinearFilter
      packed.needsUpdate = true
      bind(packed)
    },
  }
}
