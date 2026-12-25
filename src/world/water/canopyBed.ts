import * as THREE from 'three/webgpu'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { SPECIES, TREE_STRIDE, forestKindsPlanted } from '../terrain/forest'
import { usesGlacialLakeBed } from '../terrain/worldTraits'
import { SIERRA_CROWN_HEIGHT, sierraHeadlandWillowHeight } from '../terrain/forestLayout'
import { sierraBasinFrame } from '../terrain/glacialBasinFrame'
import { hash2 } from '../terrain/noise'
import { riparianKindFor } from '../terrain/conifers/riparianPlanting'
import type { TerrainData } from '../terrain/generate'
import type { WaterBed } from './bed'

export type CanopyWorld = Pick<TerrainData, 'size' | 'trees' | 'settings'>
  & Partial<Pick<TerrainData, 'seed' | 'treeOriginalSlots' | 'inlandLakes' | 'lava' | 'waterBodies'>>

function crownAt(dx: number, dz: number, inverseRadius2: number): number {
  return Math.max(0, 1 - (dx * dx + dz * dz) * inverseRadius2)
}

// Measure the height the linear sampler would return at the trunk. A small
// crown halfway between four samples would otherwise lose 73% of its height.
function filteredPeak(x: number, z: number, inverseRadius2: number): number {
  const u = x - Math.floor(x), v = z - Math.floor(z)
  const top = (1 - u) * crownAt(u, v, inverseRadius2) + u * crownAt(1 - u, v, inverseRadius2)
  const bottom = (1 - u) * crownAt(u, 1 - v, inverseRadius2) + u * crownAt(1 - u, 1 - v, inverseRadius2)
  return top * (1 - v) + bottom * v
}

/**
 * The water bed with the shore's tree crowns over it (#762): any world with trees, so a surface whose
 * shader reads it reflects the crowns of its own shore. Today the mountain lake's does
 * (calmOptics.ts); the open sea's does not read it yet.
 *
 * R is the untouched bed. G is the tapered crown height from the actual generated trees, negative
 * under a riparian broadleaf (riparianPlanting.ts: aspen, cottonwood, willow) so the lake reflects
 * those crowns bright green rather than as dark conifers (calmOptics.ts, landscape()).
 */
export function createCanopyBed(bind: (texture: THREE.DataTexture, glacial: boolean) => void) {
  let bed: WaterBed | undefined
  let packed: THREE.DataTexture | undefined
  const release = () => { if (packed) { deferTextureDispose(packed); packed = undefined } }
  return {
    dispose: release,
    setBed(next: WaterBed) {
      const prev = packed
      packed = undefined
      bed = next
      bind(next.texture, false)
      deferTextureDispose(prev)
    },
    setCanopy(data: CanopyWorld) {
      const prev = packed
      packed = undefined
      if (!bed) { deferTextureDispose(prev); return }
      // Bed style follows the adopted terrain even on a treeless shore.
      const glacial = data.size === bed.size && usesGlacialLakeBed(data)
      bind(bed.texture, glacial)
      if (data.size !== bed.size || !data.settings.treeCover || !data.trees.length) { deferTextureDispose(prev); return }
      const { width, height, data: native } = bed.texture.image
      if (!(native instanceof Uint16Array) || width !== height || native.length !== width * height) { deferTextureDispose(prev); return }
      const values = new Uint16Array(native.length * 2)
      for (let i = 0; i < native.length; i++) values[i * 2] = native[i]
      const metre = width / bed.size
      const willowHeight = glacial ? SIERRA_CROWN_HEIGHT.willow : 0
      const toHalf = THREE.DataUtils.toHalfFloat
      // Headland willow heights follow a seeded basin (#762); the identity at revision 0.
      const frame = data.seed === undefined ? undefined : sierraBasinFrame({ seed: data.seed, settings: data.settings, size: data.size })
      const wrap = (i: number) => ((i % width) + width) % width
      // The tallest crown over each texel decides its sign: a texel's magnitude is its height.
      const tallest = new Float32Array(native.length)
      const flat = { heightAt: () => 0, data }
      const byKind = forestKindsPlanted(data)
      for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
        const species = data.trees[i + 4]
        const height = species === SPECIES.alpineKrum ? SIERRA_CROWN_HEIGHT.krum
          : species === SPECIES.alpineHemlock || species === SPECIES.broadleaf ? SIERRA_CROWN_HEIGHT.hemlock
          : species === SPECIES.conifer || species === SPECIES.alpineFir ? SIERRA_CROWN_HEIGHT.fir
          // Kinds of forest (#1044): the pine and the bank broadleaves stand about as tall as a fir,
          // a redwood far taller (its 62 m unit less the taper a reflection cannot show).
          : species === SPECIES.alpinePine || species === SPECIES.aspen || species === SPECIES.cottonwood || species === SPECIES.willow ? SIERRA_CROWN_HEIGHT.fir
          : species === SPECIES.redwood || species === SPECIES.redwoodYoung ? 50
          : species === SPECIES.bush ? willowHeight : 0
        if (!height) continue
        const scale = data.trees[i + 3]
        // Headland willows grow vertically without widening their footprint.
        const crownHeight = height * (species === SPECIES.bush
          ? sierraHeadlandWillowHeight(data.trees[i], data.trees[i + 2], scale, frame)
          : scale)
        // The planting's own choice (trees.ts plantConifers): same hash, same chooser. The willow's
        // lean needs the slope, but every riparian kind reflects bright, so flat ground will do.
        const slot = i / TREE_STRIDE
        const kind = species === SPECIES.alpineKrum ? 'krum' : species === SPECIES.alpineHemlock ? 'pine' : species === SPECIES.broadleaf ? 'alder' : 'fir'
        // Where the forest is planted by kind the species says which crowns are the bright broadleaves.
        const planted = species === SPECIES.aspen || species === SPECIES.cottonwood || species === SPECIES.willow
        const bright = planted || glacial && data.seed !== undefined && species !== SPECIES.bush && species < SPECIES.redwood && !byKind
          && !!riparianKindFor(kind, scale, hash2(data.treeOriginalSlots?.[slot] ?? slot, 7, data.seed), data.trees[i], data.trees[i + 1], data.trees[i + 2], frame, flat)
        const x = data.trees[i] * metre + width * 0.5
        const z = data.trees[i + 2] * metre + width * 0.5
        // The minimum support exceeds half a texel diagonal, so the peak
        // is positive even in the least favourable alignment.
        const radius = Math.max(0.83, scale * (species === SPECIES.bush ? 0.9 : 3.2) * metre)
        const inverseRadius2 = 1 / (radius * radius)
        const peak = filteredPeak(x, z, inverseRadius2)
        for (let iz = Math.ceil(z - radius); iz <= Math.floor(z + radius); iz++) {
          for (let ix = Math.ceil(x - radius); ix <= Math.floor(x + radius); ix++) {
            const crown = crownAt(ix - x, iz - z, inverseRadius2)
            if (!crown) continue
            const texel = wrap(iz) * width + wrap(ix)
            const top = crownHeight * Math.min(1, crown / peak)
            if (top > tallest[texel]) {
              tallest[texel] = top
              values[2 * texel + 1] = toHalf(bright ? -top : top)
            }
          }
        }
      }
      packed = new THREE.DataTexture(values, width, height, THREE.RGFormat, THREE.HalfFloatType)
      packed.name = 'Water canopy bed'
      packed.wrapS = packed.wrapT = THREE.RepeatWrapping
      packed.minFilter = packed.magFilter = THREE.LinearFilter
      stampSwappableTexture(packed)
      bind(packed, glacial)
      deferTextureDispose(prev)
    },
  }
}
