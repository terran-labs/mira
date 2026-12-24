import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { newCreaturePose, settlePose, standPose } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { muleDeer } from '../../src/world/creatures/worldFauna/deer'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'

const family = ['doe', 'fawn', 'buck']

// A seam between two rigid bones can split even when the weights at both ends are legal.
function checkBends(mesh: THREE.SkinnedMesh) {
  const { skinWeight: weight, skinIndex: index, position } = mesh.geometry.attributes
  const shared = new Set<string>()
  for (let i = 0; i < position.count; i++) {
    let total = 0
    for (let j = 0; j < 4; j++) {
      const bone = mesh.skeleton.bones[index.getComponent(i,j)]
      const w = weight.getComponent(i,j)
      if (!bone || !(w >= 0 && w <= 1)) throw Error(`Invalid influence on ${mesh.name} vertex ${i}`)
      if (w > 0 && w < 1) shared.add(bone.name)
      total += w
    }
    if (Math.abs(total-1) > 1e-6) throw Error(`Weights sum to ${total} on ${mesh.name}`)
  }
  const triangles = mesh.geometry.index!.array
  for (let i = 0; i < triangles.length; i++) {
    const a = triangles[i], b = triangles[i%3 === 2 ? i-2 : i+1]
    if (weight.getX(a) === 1 && weight.getX(b) === 1 && index.getX(a) !== index.getX(b)) {
      throw Error(`Rigid edge across a joint on ${mesh.name}`)
    }
  }
  if (mesh.name.includes('near coat')) {
    for (const bone of mesh.skeleton.bones) {
      if (/Pelvis|Loin|Chest|neck|Neck|Poll|blade|upper arm|thigh|forearm|gaskin|cannon/.test(bone.name)) {
        expect(shared.has(bone.name), bone.name).toBe(true)
      }
    }
  }
}

it.each([false,true])('keeps the buck connected over planted feet and drinks from elevated water, mobile %s', mobile => {
  const palette = materials(mobile), batch = new FaunaBatch(), top = new THREE.Group()
  try {
    for (const kind of ['buck']) {
      const spec = SIERRA_DEER_FAMILY.members[family.indexOf(kind)]
      const member = { spec, legs: [], seed: 7, x: 0, z: 0, hx: 1, hz: 0 }
      const root = joint(top,kind)
      root.scale.setScalar(spec.scale)
      let bank = false, slope = 0
      const waterY = 11
      const ground = (x: number, z: number) => waterY + spec.scale * (bank && x > .43*spec.scale ? -.14 : .025) + slope*z
      const { rig, animate } = muleDeer({ mobile, batch, palette, random: randomStream(7) },root,kind,
        spec.species.legs,trunkHeight(member),ground)
      batch.build(top,palette.fur,palette.polished,false)
      const meshes = top.children.filter((o): o is THREE.SkinnedMesh =>
        o instanceof THREE.SkinnedMesh && o.name.startsWith(kind + ','))
      expect(meshes.length).toBeGreaterThan(0)
      meshes.forEach(checkBends)
      const at = newCreaturePose(4), point = new THREE.Vector3()
      const sample = (feed: number, stride: number) => {
        standPose(member,member,ground,at)
        if (stride) {
          const foot = at.feet[0]
          foot.stance = 0
          foot.swing = stride
          foot.y += spec.species.walk.lift * spec.scale * Math.sin(Math.PI * stride)
        }
        settlePose(member,ground,at)
        applyCreaturePose(rig,member,at)
        animate(2.7,{feed, drink: feed, waterY, alert: 0, turn: 0, pace: +!!stride, stride, rest: 0})
        applyCreatureLegs(rig,member,at)
        top.updateMatrixWorld(true)
        for (const [i,{ foot }] of rig.legs.entries()) {
          const target = at.feet[i]
          if (target.stance) expect(foot.getWorldPosition(point).distanceTo(new THREE.Vector3(target.x,target.y,target.z))).toBeLessThan(1e-6)
        }
        for (const mesh of meshes) {
          const place = skinPlacer(mesh, new THREE.Matrix4())
          for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
            if (!Number.isFinite(place(i,point).lengthSq())) throw Error(`Invalid vertex on ${mesh.name}`)
          }
        }
        return root.getObjectByName('Poll')!.localToWorld(new THREE.Vector3(kind === 'fawn' ? .245 : .28,-.13,0))
      }
      const grazing = sample(1,0)
      expect(grazing.y).toBeGreaterThanOrEqual(ground(grazing.x,grazing.z))
      bank = true
      const sipping = sample(1,0)
      expect(ground(sipping.x,sipping.z)).toBeLessThan(waterY)
      expect(sipping.y).toBeGreaterThanOrEqual(waterY - .002)
      expect(sipping.y).toBeLessThan(waterY + .02*spec.scale)
      bank = false
      slope = .23
      for (const stride of [.1,.5,.85]) sample(0,stride)
      slope = 0
      expect(sample(1,0).distanceTo(grazing)).toBeLessThan(1e-7)
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})
