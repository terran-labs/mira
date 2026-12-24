/**
 * Every animal of the game can be stood in the laboratory (#1065). The bug the first test catches: a family is
 * added or renamed and nobody can look at it up close, so its faults are found by a player.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ANIMALS } from '../../src/dev/theLab/animals'
import { standAnimal } from '../../src/dev/theLab/animalStand'
import { exhibits } from '../../src/dev/theLab/catalog'
import type { Model } from '../../src/dev/theLab/types'
import { CAST } from '../../src/world/creatures/cast'

it('has an entry for every family the game can mount', () => {
  // Some have a stand of their own instead, under the name the cast knows them by: the Waft.
  const shown = new Set([...ANIMALS.map(animal => animal.family), ...exhibits.filter(each => each.category === 'NPCs').map(each => each.id)])
  expect(CAST.map(family => family.id).filter(id => !shown.has(id))).toEqual([])
  expect(new Set(ANIMALS.map(animal => animal.id)).size).toBe(ANIMALS.length)
})

const seen = (node: THREE.Object3D) => { for (let up: THREE.Object3D | null = node; up; up = up.parent) if (!up.visible) return false; return true }

describe('on the stand', () => {
  const stood: Model[] = []
  afterAll(() => { for (const model of stood) model.dispose?.() })
  // One of each family: the rest of a family goes through the same code.
  it.each([...new Map(ANIMALS.map(animal => [animal.family, animal])).values()])('$name is alone, at the detail asked for, through everything it does', animal => {
    const model = standAnimal(animal)
    stood.push(model)
    // Everybody else its family has an entry for is there under the name the entry gives.
    for (const each of ANIMALS) if (each.family === animal.family && each.world === animal.world) {
      for (const name of [each.body, ...each.beside ?? []]) expect(model.object.getObjectByName(name), name).toBeDefined()
    }
    const coats = () => {
      const names: string[] = []
      model.object.traverse(node => { if ((node as THREE.SkinnedMesh).isSkinnedMesh && seen(node)) names.push(node.name) })
      return names
    }
    const [pose, detail] = model.choices!()
    expect(pose.options.length).toBeGreaterThan(1)
    for (const { value } of pose.options) {
      pose.set(value)
      for (const { value } of detail.options) {
        detail.set(value)
        model.update!(1 / 60)
        // The den or the burrow it lives in may be drawn with it, by its own distance.
        const own = coats().filter(name => name.startsWith(`${animal.body}, `))
        expect(own.length).toBeGreaterThan(0)
        for (const name of own) expect(name).toMatch(new RegExp(`, ${value} `))
        for (const name of coats()) expect([animal.body, ...animal.beside ?? []]).toContain(name.split(', ')[0])
      }
    }
  })
})
