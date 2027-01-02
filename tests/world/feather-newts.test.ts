import { expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { buildNewt } from '../../src/world/creatures/featherNewts/model'
import { newtShelf, type NewtHabitat } from '../../src/world/creatures/featherNewts/habitat'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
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
