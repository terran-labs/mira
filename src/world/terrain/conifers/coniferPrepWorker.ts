/**
 * Tree prep worker (issue 762): paints the needle atlas and grows every conifer variant off the
 * main thread while the world's terrain is generated, so the planting only wraps the results.
 * On a phone these were the largest part of the trees' startup (the Pixel 11 Pro, run 3).
 *
 * Imports no three.js at run time: the generators build plain arrays here (setMeshFactory).
 */
import type { BufferGeometry } from 'three/webgpu'
import { redwoodTree } from '../redwoods/redwoodTree'
import { coniferAtlasLevels } from './coniferAtlasPaint'
import { setMeshFactory, type RawMesh } from './coniferTree'
import { CONIFER_VARIANTS, growVariant } from './coniferVariants'

setMeshFactory(raw => raw as unknown as BufferGeometry)

self.onmessage = (event: MessageEvent<{ deep: boolean }>) => {
  const deep = event.data.deep
  const t0 = performance.now()
  const levels = coniferAtlasLevels(1)
  const t1 = performance.now()
  const variants = CONIFER_VARIANTS.map(def => {
    const { base, detail, far } = growVariant(def, deep)
    const picture = def.form === 'redwood' ? redwoodTree(def.age ?? 'giant', def.seed, 'bake') as unknown as RawMesh : undefined
    return { picture, base: base as unknown as RawMesh, detail: detail as unknown as RawMesh | null, far: (far ?? null) as unknown as RawMesh | null }
  })
  const t2 = performance.now()
  const transfer: ArrayBuffer[] = levels.map(l => l.data.buffer as ArrayBuffer)
  for (const v of variants) for (const m of [v.base, v.detail, v.far, v.picture]) if (m) {
    for (const a of [m.position, m.normal, m.color, m.uv, m.leaf, m.index]) transfer.push(a.buffer as ArrayBuffer)
  }
  ;(self as unknown as Worker).postMessage({ deep, levels, variants, paintMs: t1 - t0, growMs: t2 - t1 }, transfer)
}
