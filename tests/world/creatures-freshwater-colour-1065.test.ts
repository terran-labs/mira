import { Group, SkinnedMesh } from 'three/webgpu'
import { it } from 'vitest'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { divingLoon, pondTurtle, riverOtter } from '../../src/world/creatures/worldFauna/freshwater'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { expectSteadyColour } from './projectedAnimalColour'

it('keeps the colour of each lake animal when its detail changes', () => {
  for (const mobile of [false, true]) {
    const palette = materials(mobile)
    try {
      for (const [name, build] of Object.entries({ riverOtter, pondTurtle, divingLoon })) {
        const scene = new Group(), actor = new Group(), body = new Group()
        scene.add(actor)
        actor.add(body)
        const batch = new FaunaBatch()
        try {
          build({ batch, mobile, palette, random: randomStream(894493) }, body)
          batch.build(scene, palette.fur, palette.polished, false)
          const levels = [0, 1, 2].map(level => {
            actor.userData.level = level
            batch.sync()
            return scene.children.flatMap(m => m instanceof SkinnedMesh && m.visible ? [m.geometry] : [])
          })
          expectSteadyColour(name + (mobile ? ' phone' : ' desktop'), levels, 'z')
        } finally {
          batch.dispose()
        }
      }
    } finally {
      palette.dispose()
    }
  }
})
