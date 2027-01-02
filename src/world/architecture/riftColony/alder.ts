import '../../terrain/conifers/rawGeometry'
import { Float32BufferAttribute } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { alderTree } from '../../terrain/conifers/broadleafTree'
import { alderAtlasLevels, coniferAtlas, type AtlasLevels } from '../../terrain/conifers/coniferAtlas'
import { coniferMaterial } from '../../terrain/conifers/coniferMaterial'
import { attribute, texture, vec3 } from 'three/tsl'

export interface Planting { x: number; y: number; z: number; height: number }

/** One cutout batch up close. The coloured crowns in the main batch
 * stand in for these trees beyond the first distance transition. */
export function* orchard(trees: Planting[]) {
  if (!trees.length) return
  const models: ReturnType<typeof alderTree>[] = []
  try {
    for (const [i,{x,y,z,height}] of trees.entries()) {
      yield
      const tree = alderTree(1409+i,'mid',{height:8.2,radius:0.24,tip:0.04},4.2)
      const scale = height/8.2
      const p=tree.getAttribute('position')
      const warm=new Float32Array(p.count)
      for(let j=0;j<p.count;j++)warm[j]=Math.max(0,1-p.getY(j)/8.2)**1.5
      tree.setAttribute('gardenLight',new Float32BufferAttribute(warm,1))
      models.push(tree.scale(scale,scale,scale).rotateY(i*2.4).translate(x,y,z))
    }
    const grove = mergeGeometries(models)
    // Fold the lower half of the forest atlas into a square. The leaf
    // tile moves from the right to the left, with bark still below it.
    const uv = grove.getAttribute('uv')
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i)
      uv.setXY(i, u * 2 - (u >= .5 ? 1 : 0), uv.getY(i) * 2 - 1)
    }
    return grove
  } finally {
    for (const tree of models) tree.dispose()
  }
}

/** Paint the same full resolution leaves as the forest, in parallel with
 * the buildings. Only covered entries may fall back to painting on the page. */
export function startGardenPaint() {
  let worker: Worker | undefined
  let levels: AtlasLevels | undefined
  const deadline = performance.now()+10_000
  function stop() {
    worker?.terminate()
    worker = undefined
  }
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('../../terrain/conifers/coniferAtlasWorker.ts', import.meta.url), { type:'module' })
      worker.onmessage = (event: MessageEvent<{ levels: AtlasLevels }>) => {
        levels = event.data.levels
        stop()
      }
      worker.onerror = worker.onmessageerror = stop
      worker.postMessage({res:1, alderOnly:true})
    } catch { stop() }
  }
  return {
    get pending() { return !!worker && performance.now()<deadline },
    get levels() { return levels },
    stop,
  }
}

export function gardenMaterial(levels?: AtlasLevels) {
  const atlas = coniferAtlas(.5,levels ?? alderAtlasLevels())
  const material = coniferMaterial(atlas,0)
  material.emissiveNode = texture(atlas).rgb.mul(vec3(.095,.11,.032).add(vec3(5.7,2.4,.28).mul(attribute('gardenLight','float'))))
  return material
}
