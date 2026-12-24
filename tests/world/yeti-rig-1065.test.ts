import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { yeti, yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { newCreaturePose, settlePose, standPose } from '../../src/world/creatures/pose'
import { applyCreaturePose, applyCreatureLegs, trunkHeight } from '../../src/world/creatures/rig'

function model(mobile = false, detail = 1, index = 1) {
  const top = new THREE.Group(), root = joint(top,'Yeti')
  const info = YETI_FAMILY[index]
  const member = { spec: info.spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: info.salt }
  root.scale.setScalar(member.spec.scale)
  const palette = materials(mobile), batch = new FaunaBatch()
  const y = yeti({ batch, palette, mobile, detail, random: randomStream(info.salt) }, root, info.age, 0,
    member.spec.species.legs, trunkHeight(member))
  batch.build(top,palette.fur,palette.polished,false)
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.skeleton.bones.some(bone => bone.uuid === y.bones.pelvis.uuid))
  return { y, member, batch, meshes, top, dispose() { batch.dispose(); palette.dispose() } }
}

describe('Yeti skin', () => {
  it('keeps the surface attached to real bones through every distance switch', () => {
    for (const mobile of [true,false]) for (const detail of [0,1,2]) {
      const { meshes, y, dispose } = model(mobile,detail)
      expect(meshes.length).toBeGreaterThan(0)
      for (const { geometry, skeleton } of meshes) {
        const { skinIndex, skinWeight, position } = geometry.attributes
        const shared = new Set<THREE.Object3D>()
        for (let i = 0; i < position.count; i++) {
          let sum = 0
          for (let j = 0; j < 4; j++) {
            const w = skinWeight.getComponent(i,j), bone = skeleton.bones[skinIndex.getComponent(i,j)]
            if (!bone || w < 0 || !Number.isFinite(w)) throw Error('Invalid bone or weight')
            sum += w
            if (w > 0 && w < 1) shared.add(bone)
          }
          if (Math.abs(sum-1) > 1e-5) throw Error('Unbound skin')
        }
        if (shared.has(y.bones.pelvis)) {
          const { neck, nape, ribs, arms, limbs } = y.bones
          for (const bone of [neck,nape,ribs,...arms.map(a=>a.upper),...limbs.map(l=>l.upper)]) {
            expect(shared.has(bone),bone.name).toBe(true)
          }
        }
      }
      dispose()
    }
  })

  it('steps into a sit and stands up without dragging either planted foot', () => {
    const { y, member, top, dispose } = model()
    const ground = (x: number, z: number) => .07*x-.13*z
    const feet: (THREE.Vector3 | undefined)[] = []
    for (let i = 0; i <= 100; i++) {
      const pose = newCreaturePose(2), look = yetiLookAtRest()
      standPose(member,member,ground,pose)
      settlePose(member,ground,pose)
      look.sit = 1-Math.abs(i/50-1)
      look.wave = Math.sin(look.sit*Math.PI)
      y.posture(pose,member,look,ground)
      applyCreaturePose(y.rig,member,pose)
      y.animate(i/20,look)
      applyCreatureLegs(y.rig,member,pose)
      top.updateMatrixWorld(true)
      expect(pose.feet.some(f=>f.stance)).toBe(true)
      for (const [j,foot] of pose.feet.entries()) {
        const p = y.bones.limbs[j].foot.getWorldPosition(new THREE.Vector3())
        expect(p.distanceTo(new THREE.Vector3(foot.x,foot.y,foot.z))).toBeLessThan(1e-5)
        if (foot.stance && feet[j]) expect(p.distanceTo(feet[j]!)).toBeLessThan(1e-5)
        feet[j] = foot.stance ? p : undefined
      }
      top.traverse(b => { if (!b.matrixWorld.elements.every(Number.isFinite)) throw Error(b.name) })
    }
    dispose()
  })
})
