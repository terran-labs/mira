/**
 * The Waft on the laboratory's stand (#1098). The bugs this catches: a new shape or movement leaves the picture or
 * reaches into Rey, a level of detail or a mantle shows nothing, or the lamps stay on when only its own light is
 * asked for, and the owner judges the wrong Waft.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { boundsOf } from '../../src/dev/theLab/rey'
import { standWaft } from '../../src/dev/theLab/waft'

const camera = new THREE.PerspectiveCamera()
camera.position.set(-4, 3, 6)
const model = standWaft(camera), choice = (id: string) => model.choices!().find(each => each.id === id)!
afterAll(() => model.dispose!())

const waft = () => model.object.getObjectByName('Waft')!, rey = boundsOf(model.object.getObjectByName('rey-rig')!)

it.each(['husk', 'petals'])('works inside its picture and clear of Rey at every detail, in its %s', mantle => {
  choice('mantle').set(mantle)
  for (const shapes of ['desktop', 'phone']) for (const detail of ['near', 'middle', 'far']) {
    choice('shapes').set(shapes); choice('detail').set(detail)
    for (let i = 0; i < 14; i++) {
      model.update!(2)
      const box = boundsOf(waft(), 3)
      expect(model.frame!.containsBox(box)).toBe(true)
      expect(box.intersectsBox(rey)).toBe(false)
      expect(box.max.y - box.min.y).toBeGreaterThan(1.5)
    }
  }
  choice('mantle').set('husk'); choice('shapes').set('desktop'); choice('detail').set('near')
})

it('stands Rey on the floor the mushroom grows from', () => {
  expect(Math.abs(rey.min.y)).toBeLessThan(.06)
  expect(boundsOf(model.object.getObjectByName('Mushroom')!).min.y).toBeLessThan(.02)
})

it('holds a chosen moment without a jump, and says how things stand', () => {
  for (const { value } of choice('pose').options) {
    choice('pose').set(value)
    let before = boundsOf(waft(), 7)
    for (let i = 0; i < 300; i++) {
      model.update!(1 / 15)
      const now = boundsOf(waft(), 7)
      expect(now.min.distanceTo(before.min) + now.max.distanceTo(before.max)).toBeLessThan(.4)
      before = now
    }
  }
  choice('pose').set('')
})

it('is looked at from beside and above while its hands work', () => {
  choice('view').set('hands')
  expect(choice('pose').value).toBe('tend')
  const { at, across } = model.view!
  for (let i = 0; i < 30; i++) {
    model.update!(.5)
    model.object.updateMatrixWorld(true)
    for (const name of ['Left hand', 'Right hand', 'Eye']) {
      expect(model.object.getObjectByName(name)!.getWorldPosition(new THREE.Vector3()).distanceTo(at!)).toBeLessThan(across! / 2 + .1)
    }
  }
  choice('view').set(''); choice('pose').set('')
})

it('is lit by day, by the moon, or by itself alone, from a link too', () => {
  const link = forgeRoute(new URLSearchParams({ forge: 'npcs', item: 'waft', view: 'profile', light: 'own' }))
  expect([link.get('view'), link.get('light')]).toEqual(['profile', 'own'])
  for (const [light, daylight, unlit] of [['day', .9, false], ['night', 0, false], ['own', 0, true]] as const) {
    choice('light').set(light)
    expect([model.daylight, model.unlit]).toEqual([daylight, unlit])
  }
  choice('light').set('day')
})
