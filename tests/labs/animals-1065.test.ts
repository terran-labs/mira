/**
 * Every animal of the game can be stood in the laboratory (#1065). The bug the first test catches: a family is
 * added or renamed and nobody can look at it up close, so its faults are found by a player.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ANIMALS } from '../../src/dev/theLab/animals'
import { groundOf, standAnimal } from '../../src/dev/theLab/animalStand'
import type { Model } from '../../src/dev/theLab/types'
import { CAST } from '../../src/world/creatures/cast'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

it('has an entry for every family the game can mount', () => {
  const shown = new Set(ANIMALS.map(animal => animal.family))
  expect(CAST.map(family => family.id).filter(id => !shown.has(id))).toEqual([])
  expect(new Set(ANIMALS.map(animal => animal.id)).size).toBe(ANIMALS.length)
})

const seen = (node: THREE.Object3D) => { for (let up: THREE.Object3D | null = node; up; up = up.parent) if (!up.visible) return false; return true }

/** Those that stand on the ground and also fly or swim. */
const STANDS_AND_NOT = ['burrowing-owl', 'golden-eagle', 'penguin-swimming', 'painted-turtle', 'mire-walker'].map(id => ANIMALS.find(animal => animal.id === id)!)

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

  // The picture is framed once, on the first thing it does. The burrowing owl's was its flight, and on its mound it then
  // stood just below the picture: the page showed the mounds and nobody on them.
  it.each(STANDS_AND_NOT)('$name stays in the picture, on its feet and off them', animal => {
    const model = standAnimal(animal), at = new THREE.Vector3(), box = new THREE.Box3()
    stood.push(model)
    const [pose] = model.choices!()
    for (const { value } of pose.options) {
      pose.set(value)
      model.update!(1 / 60)
      model.object.updateMatrixWorld(true)
      box.makeEmpty()
      model.object.traverse(node => {
        const mesh = node as THREE.SkinnedMesh
        if (!mesh.isSkinnedMesh || !seen(mesh) || !mesh.name.startsWith(`${animal.body}, `)) return
        const placed = skinPlacer(mesh, new THREE.Matrix4())
        for (let i = 0; i < mesh.geometry.attributes.position.count; i += 3) box.expandByPoint(placed(i, at))
      })
      expect(box.getCenter(at).length(), value || 'each in turn').toBeLessThan(model.radius!)
    }
  })

  // The stand moves the animal's world. A buck there once took the ground for eleven metres over its head, held its
  // mouth up to it and threw its face round from one frame to the next.
  it.each(ANIMALS.filter(animal => animal.id === 'goat-nanny' || animal.id === 'deer-buck'))('$name grazes with its mouth and its feet on the ground of its own world', animal => {
    const model = standAnimal(animal)
    stood.push(model)
    const { sampler } = groundOf(animal.world)
    const [pose] = model.choices!()
    expect(pose.options.map(each => each.value)).toContain('grazing')
    pose.set('grazing')
    const root = model.object.getObjectByName(animal.body)!, head = root.getObjectByName('Poll')!, bones = new Set<THREE.Object3D>()
    head.traverse(bone => bones.add(bone))
    let world: THREE.Object3D = root
    while (world.parent && world.parent.parent?.parent !== model.object) world = world.parent
    const at = new THREE.Vector3()
    for (let frame = 0; frame < 120; frame++) {
      model.update!(1 / 60)
      if (frame % 15) continue
      model.object.updateMatrixWorld(true)
      const into = world.matrixWorld.clone().invert()
      let mouth = Infinity, foot = Infinity
      model.object.traverse(node => {
        const mesh = node as THREE.SkinnedMesh
        if (!mesh.isSkinnedMesh || !seen(mesh) || !mesh.name.startsWith(`${animal.body}, `)) return
        const placed = skinPlacer(mesh, into), { skinIndex } = mesh.geometry.attributes
        for (let i = 0; i < skinIndex.count; i++) {
          placed(i, at)
          const over = at.y - sampler.heightAt(at.x, at.z)
          if (bones.has(mesh.skeleton.bones[skinIndex.getX(i)])) mouth = Math.min(mouth, over)
          else foot = Math.min(foot, over)
        }
      })
      expect(Math.abs(foot), `a hoof, frame ${frame}`).toBeLessThan(.06)
      expect(Math.abs(mouth), `the mouth, frame ${frame}`).toBeLessThan(.1)
    }
  })
})
