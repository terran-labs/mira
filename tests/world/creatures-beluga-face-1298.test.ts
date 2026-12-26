import { expect, it } from 'vitest'
import { Group, SkinnedMesh, Vector3 } from 'three/webgpu'
import { buildBeluga, buildBelugaCalf } from '../../src/world/creatures/iceFauna/models/beluga'
import { newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { slotsOf } from './skinSlots'

// The whale used to blow through two rigid ovals laid on her nose. Both
// openings must move the same surface as the cheek, including at a distance.
it.each([false,true])('the beluga breathes and purses through her own skin (phone %s)', mobile => {
  const palette = materials(mobile)
  try {
    for (const make of [buildBeluga,buildBelugaCalf]) {
      const batch = new FaunaBatch(), top = new Group()
      const { root,model } = make({ mobile, palette, batch, random: randomStream(1) })
      top.add(root)
      batch.build(top,palette.fur,palette.polished,false)
      for (const level of [0,1,2]) {
        root.userData.level = level
        batch.sync()
        const coat = top.children.find((o): o is SkinnedMesh =>
          o instanceof SkinnedMesh && o.visible && o.material === palette.fur)!
        const { geometry, skeleton } = coat
        const adjacent: number[][] = Array.from({length:geometry.attributes.position.count}, () => [])
        const ids = geometry.index!.array
        for (let i = 0; i < ids.length; i += 3) {
          const a = ids[i], b = ids[i+1], c = ids[i+2]
          adjacent[a].push(b,c); adjacent[b].push(a,c); adjacent[c].push(a,b)
        }
        const weights = adjacent.map((_,i) => slotsOf(coat,i,true).map(slot => skeleton.bones[slot].name))
        const connected = new Set([weights.findIndex(names => names.includes('chest'))])
        for (const a of connected) for (const b of adjacent[a]) connected.add(b)
        for (const joint of ['lips','blowhole']) {
          const skin = [...connected].filter(i => weights[i].includes(joint) && weights[i].includes('head'))
          expect(skin.length).toBeGreaterThan(0)
          const p = newWhalePose()
          const at = (open: number) => {
            if (joint === 'lips') p.purse = open
            else p.blowhole = open
            model.pose(p,0)
            top.updateMatrixWorld(true)
            return skin.map(i => coat.getVertexPosition(i,new Vector3()))
          }
          const closed = at(0), open = at(1)
          // Opposite edges really part, even after subtracting the travel of the entire feature.
          const axis = joint === 'lips' ? 'y' : 'x'
          const travel = open.map((v,i) => v[axis]-closed[i][axis])
          expect(Math.min(...travel)).toBeLessThan(0)
          expect(Math.max(...travel)).toBeGreaterThan(0)
        }
      }
      batch.dispose()
    }
  } finally { palette.dispose() }
})
