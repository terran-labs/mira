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

// With the body upright, the old pitch limit left the beluga looking over the visitor.
// Check the nod itself, then the skin on the inside and outside of the turn.
it.each([false,true])('the beluga can look down from a spyhop without folding the neck inside out (phone %s)', mobile => {
  const palette = materials(mobile), batch = new FaunaBatch(), top = new Group()
  try {
    const { root,model } = buildBeluga({ mobile, palette, batch, random: randomStream(1) })
    top.add(root)
    batch.build(top,palette.fur,palette.polished,false)
    const pose = (headPitch: number, headYaw = 0, headRoll = 0) => {
      // The leading edge of a flipper shares the last row of the neck.
      // Keep both paddles out as they are when the whale stands upright.
      model.pose({ ...newWhalePose(), flipperL:.81, flipperR:.51, headPitch, headYaw, headRoll },0)
      top.updateMatrixWorld(true)
    }
    const head = root.getObjectByName('head')!
    pose(0)
    const rest = head.matrixWorld.clone()
    for (const pitch of [.96,1.135]) {
      pose(pitch)
      const nose = new Vector3(1,0,0).transformDirection(head.matrixWorld)
      expect(Math.atan2(-nose.y,nose.x)).toBeCloseTo(pitch,6)
    }
    for (const level of [0,1,2]) {
      root.userData.level = level
      batch.sync()
      const coat = top.children.find((o): o is SkinnedMesh =>
        o instanceof SkinnedMesh && o.visible && o.material === palette.fur)!
      const { position,normal } = coat.geometry.attributes
      const ids = coat.geometry.index!.array
      // A face turning through the skin points against its three vertex normals.
      const a = new Vector3(), b = new Vector3(), c = new Vector3(), outside = new Vector3()
      const point = new Vector3(), n = new Vector3()
      const vertex = (i: number, v: Vector3) => {
        coat.getVertexPosition(i,v)
        n.fromBufferAttribute(normal,i).add(point.fromBufferAttribute(position,i))
        outside.add(coat.applyBoneTransform(i,n).sub(v))
      }
      for (const yaw of [-.15,.15]) for (const roll of [-.10,.10]) {
        pose(1.135,yaw,roll)
        let minimum = Infinity
        for (let i = 0; i < ids.length; i += 3) {
          const x = position.getX(ids[i])
          if (x < .6 || x > 1.08) continue
          outside.setScalar(0)
          vertex(ids[i],a); vertex(ids[i+1],b); vertex(ids[i+2],c)
          minimum = Math.min(minimum,b.sub(a).cross(c.sub(a)).dot(outside))
        }
        expect(minimum).toBeGreaterThan(0)
        expect(Number.isFinite(minimum)).toBe(true)
      }
    }
    pose(0)
    expect(head.matrixWorld.elements).toEqual(rest.elements)
  } finally { batch.dispose(); palette.dispose() }
})
