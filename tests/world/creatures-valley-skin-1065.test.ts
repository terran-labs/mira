import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { placeOf } from '../../src/world/creatures/chain'
import type { CreatureMember } from '../../src/world/creatures/plan'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { beaverBody } from '../../src/world/creatures/worldFauna/small'
import { SIERRA_BANK_BEAVER } from '../../src/world/creatures/worldFauna/speciesSmall'

function animal<T>(mobile: boolean, build: (ctx: Coat, root: THREE.Group) => T, pose: (body: T) => void) {
  const group = new THREE.Group(), root = new THREE.Group()
  group.add(root)
  root.name = 'Resident'
  const batch = new FaunaBatch(), palette = materials(mobile)
  try {
    const body = build({ mobile, batch, palette, random:randomStream(41) }, root)
    batch.build(group,palette.fur,palette.polished,false)
    pose(body)
    group.updateMatrixWorld(true)
    // A missing influence opens a hole or leaves the old rigid joint at a distance.
    for (const level of ['near','middle','far']) {
      const mesh = group.getObjectByName('Resident, ' + level + ' coat') as THREE.SkinnedMesh
      const { skinWeight, position } = mesh.geometry.attributes
      const weights = new THREE.Vector4(), point = new THREE.Vector3()
      let blended = false, error = 0
      for (let i=0; i<position.count; i++) {
        weights.fromBufferAttribute(skinWeight,i)
        error = Math.max(error, Math.abs(weights.manhattanLength()-1))
        if (weights.y > 0) blended = true
        mesh.applyBoneTransform(i,point.fromBufferAttribute(position,i))
        if (!Number.isFinite(point.lengthSq())) throw Error(level+' skin is not finite')
      }
      expect(error).toBeLessThan(1e-5)
      expect(blended).toBe(true)
    }
  } finally { batch.dispose(); palette.dispose() }
}

it.each([false,true])('plants the beaver’s feet again after the last stroke, phone %s', mobile => {
  for (const wet of [false,true]) animal(mobile,(ctx,root)=>drain(beaverBody(ctx,root,wet)), body=>{
    const member = { spec:SIERRA_BANK_BEAVER.members[0] } as CreatureMember
    const { legs } = member.spec.species
    const pose = newCreaturePose(legs.length)
    legs.forEach((l,i)=>Object.assign(pose.feet[i],{x:l.footX,z:l.footZ}))
    const at = new THREE.Vector3(), rig = body.rig
    const points = legs.map(()=>new THREE.Vector3())
    const look = { feed:0,alert:0,rest:0,turn:0,pace:0,stride:0 }
    for (let frame=0;frame<=120;frame++) {
      const t = frame/60, afloat = Math.sin(Math.PI*t/2)**2
      applyCreaturePose(rig,member,pose)
      body.animate(t,look)
      applyCreatureLegs(rig,member,pose)
      body.paddle(t,1,afloat)
      rig.legs.forEach((l,i)=>{
        placeOf(l.foot,rig.root,at)
        if (frame && at.distanceTo(points[i]) > legs[i].cannon) throw Error('Paw jumped at the waterline')
        if (frame===60) expect(at.y).toBeGreaterThan(legs[i].ankle)
        if (frame===120) expect(at.y).toBeCloseTo(0,5)
        points[i].copy(at)
      })
    }
  })
})
