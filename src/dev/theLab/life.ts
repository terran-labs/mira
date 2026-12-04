import { Camera, Scene } from 'three/webgpu'
import { AbyssalFauna, faunaHues, hueWeights, waterAbyssalGlow } from '../../world/water/AbyssalFauna'
import type { FaunaTerrain } from '../../world/water/AbyssalFauna'
import type { Exhibit } from './types'

function creature(id: 'manta' | 'jelly', label: string): Exhibit {
  return {
    id,
    label,
    category: 'Creatures',
    parameters: [waterAbyssalGlow.def.id],
    build(look) {
      const object = new Scene()
      const terrain: FaunaTerrain = { heightAt: () => -32 }
      const fauna = new AbyssalFauna(object, terrain, new Camera())
      const jelly = id === 'jelly'
      const specimen = jelly ? fauna.jellies : fauna.mantas
      const other = jelly ? fauna.mantas : fauna.jellies
      other.visible = false

      // Stage one specimen in place. The shader still runs the live swim and light cycles.
      const weights = hueWeights(look)
      const hue = faunaHues[weights.indexOf(Math.max(...weights))]
      const geometry = specimen.geometry
      geometry.instanceCount = 1
      geometry.getAttribute('faunaAt').setXYZW(0, 0, jelly ? 1.5 : 0, 0, jelly ? 1 : 3)
      geometry.getAttribute('faunaPose').setXYZW(0, 0, 0, jelly ? 0.31 : 0.64, 0)
      geometry.getAttribute('faunaTint').setXYZW(0, ...hue, 1)
      return { object, radius: jelly ? 2.8 : 3.5, dispose: () => fauna.dispose() }
    },
  }
}

export const exhibits: Exhibit[] = [
  creature('manta', 'Abyssal manta'),
  creature('jelly', 'Abyssal jelly'),
]
