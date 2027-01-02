import { expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { buildNewt, newtLevel, newtParams } from '../../src/world/creatures/featherNewts/model'
import { newtShelf, type NewtHabitat } from '../../src/world/creatures/featherNewts/habitat'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { walkStroke, newtStep, swimStroke, poseNewt } from '../../src/world/creatures/featherNewts/motion'
import { slotsOf } from './skinSlots'

it.each([false,true])('binds every newt vertex and keeps four feet on the bed (mobile %s)', mobile => {
  const {mesh,rig} = buildNewt(mobile)
  const at = skinPlacer(mesh,new Matrix4()), point = new Vector3()
  const contact = new Set<number>()
  let lowest = Infinity
  const paws = rig.legs.map(l=>rig.bones.indexOf(l.paw))
  for (let i=0; i<mesh.geometry.attributes.position.count; i++) {
    const slots = slotsOf(mesh,i,true)
    at(i,point)
    if (!Number.isFinite(point.lengthSq())) throw Error('Invalid newt position')
    lowest = Math.min(lowest,point.y)
    if (point.y<.001 && paws.includes(slots[0])) contact.add(slots[0])
  }
  expect(lowest).toBeGreaterThanOrEqual(-1e-6)
  expect(contact.size).toBe(4)
})

it('excludes lava, dry ground, blocked columns and missing beach directions', () => {
  const sample: NewtHabitat = {liquid:'water',depth:2,bedY:14.52,shoreDistance:7,
    clearRadius:3,beachDirection:{x:1,z:0}}
  expect(newtShelf(sample,.5)).toBe(true)
  expect(newtShelf(undefined,.5)).toBe(false)
  for (const invalid of [
    {liquid:'lava'},{liquid:null},{depth:0},{depth:9},{clearRadius:.2},{shoreDistance:.1},
    {bedY:NaN},{beachDirection:{x:0,z:0}},
  ] as const) expect(newtShelf({...sample,...invalid},.5)).toBe(false)
})

it('holds toes still through stance and returns to the same pose after swimming', () => {
  const {mesh,root,rig} = buildNewt()
  const p = new Vector3()
  const tips = rig.legs.map(({paw,foot}) => {
    const slot = rig.bones.indexOf(paw)
    let farthest = 0, index = -1
    const {position,skinWeight,skinIndex} = mesh.geometry.attributes
    for (let i=0;i<position.count;i++) {
      if (skinIndex.getX(i)!==slot || skinWeight.getX(i)!==1) continue
      const d = p.fromBufferAttribute(position,i).distanceTo(foot)
      if (d>farthest) { farthest=d; index=i }
    }
    expect(index).toBeGreaterThanOrEqual(0)
    return index
  })
  for (const seed of [0,29]) {
    const fixed = new Map<number,Vector3>()
    let pairs = 0
    for (let i=0;i<64;i++) {
      const time = i/48
      const {distance,phase} = walkStroke(rig,time,seed)
      root.position.x = distance
      root.updateMatrixWorld(true)
      const at = skinPlacer(mesh,new Matrix4())
      for (const [j,{fore,side}] of rig.legs.entries()) {
        if (!newtStep(phase,fore,side).planted) { fixed.delete(j); continue }
        at(tips[j],p)
        const previous = fixed.get(j)
        if (previous) { expect(p.distanceTo(previous)).toBeLessThan(1e-6); pairs++ }
        else fixed.set(j,p.clone())
      }
    }
    expect(pairs).toBeGreaterThan(0)
    const pose = rig.bones.map(b=>b.matrixWorld.clone())
    swimStroke(rig,13,seed)
    walkStroke(rig,63/48,seed)
    root.updateMatrixWorld(true)
    rig.bones.forEach((b,i)=>expect(b.matrixWorld.elements).toEqual(pose[i].elements))
  }
})

it('keeps the near shape through the encounter and binds every level to the same rig', () => {
  expect(newtLevel(25)).toBe(0)
  for (const mobile of [true,false]) for (const coat of ['lake','cave'] as const) {
    const near = buildNewt(mobile,coat)
    for (const level of [0,1,2] as const) {
      const animal = level ? buildNewt(mobile,coat,level) : near
      const {mesh,rig} = animal
      expect(rig.bones.map(b=>b.name)).toEqual(near.rig.bones.map(b=>b.name))
      const g = mesh.geometry
      g.computeBoundingBox()
      expect(g.boundingBox!.getSize(new Vector3()).x*animal.scale).toBeCloseTo(newtParams.length[coat],5)
      for (let i=0;i<g.attributes.position.count;i++) slotsOf(mesh,i,true)
      const p = new Vector3()
      for (const action of ['walk','swim','rest','sip'] as const) {
        let high = -Infinity, low = Infinity
        for (let frame=0;frame<16;frame++) {
          poseNewt(animal,action,frame*.25,19,.5,.38)
          const at = skinPlacer(mesh,new Matrix4())
          for (let i=0;i<g.attributes.position.count;i++) {
            at(i,p)
            high = Math.max(high,p.y)
            low = Math.min(low,p.y)
          }
        }
        expect(low).toBeGreaterThanOrEqual(-1e-6)
        if (action==='sip') expect(high).toBeGreaterThanOrEqual(.5)
        else expect(high).toBeLessThan(.5)
      }
    }
  }
})

it('keeps all feet down while the newt pauses to look up', () => {
  const {rig} = buildNewt()
  let last = -1, pause = false
  for (let i=0;i<=240;i++) {
    const {distance,phase} = walkStroke(rig,i/10,0)
    expect(distance).toBeGreaterThanOrEqual(last)
    if (distance===last) {
      for (const leg of rig.legs) expect(newtStep(phase,leg.fore,leg.side).planted).toBe(true)
      pause = true
    }
    last = distance
  }
  expect(pause).toBe(true)
})
