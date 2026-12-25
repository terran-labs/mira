import { Camera, Scene } from 'three/webgpu'
import { AbyssalFauna, faunaHues, hueWeights, waterAbyssalGlow } from '../../world/water/AbyssalFauna'
import type { FaunaTerrain } from '../../world/water/AbyssalFauna'
import type { Exhibit } from './types'
import { emptyPlan } from '../../world/water/whaleSharks/plan'
import { WhaleSharks } from '../../world/water/whaleSharks/WhaleSharks'
import { whaleSharkGlow } from '../../../shared/whaleSharkParams'

/** Inspect a whole picture at once, then return to the live second. */
function swim(pose: (time: number) => void) {
  let t = 0
  pose(t)
  return {
    update(dt: number) { t += dt; pose(t) },
    through(look: () => void) {
      try {
        for (let i = 0; i < 48; i++) { pose(i * .75); look() }
      } finally { pose(t) }
    },
  }
}

function creature(id: 'manta' | 'jelly', label: string): Exhibit {
  return {
    id,
    label,
    category: 'NPCs',
    parameters: [waterAbyssalGlow.def.id],
    build(look) {
      const object = new Scene()
      const terrain: FaunaTerrain = { heightAt: () => -32 }
      const fauna = new AbyssalFauna(object, terrain, new Camera())
      const weights = hueWeights(look)
      const hue = faunaHues[weights.indexOf(Math.max(...weights))]
      fauna.distantMantas.visible = false
      if (id === 'manta') {
        fauna.jellies.visible = false
        return { object, radius: 3.5, ...swim(t => fauna.stageManta(t, hue)), dispose: () => fauna.dispose() }
      }
      fauna.mantas.visible = false
      const geometry = fauna.jellies.geometry
      geometry.instanceCount = 1
      geometry.getAttribute('faunaAt').setXYZW(0, 0, 1.5, 0, 1)
      geometry.getAttribute('faunaPose').setXYZW(0, 0, 0, .31, 0)
      geometry.getAttribute('faunaTint').setXYZW(0, ...hue, 1)
      return { object, radius: 2.8, dispose: () => fauna.dispose() }
    },
  }
}

/**
 * A whale shark beside a manta under one light (issue 717): the manta is the art guide's gold
 * standard, and this is the frame the creature standard judges the sharks against. A 14 m adult
 * in the owner's look (heavy build, true-to-life spots, the planet's sea tint) swims past a manta
 * at its usual size; both animate live. By day the water's daylight is up, by night down.
 */
function sharkBesideManta(id: string, label: string, daylight: number): Exhibit {
  return {
    id,
    label,
    category: 'NPCs',
    defaultBiome: 'archipelago',
    parameters: [waterAbyssalGlow.def.id, whaleSharkGlow.def.id],
    build(look) {
      const object = new Scene()
      const terrain: FaunaTerrain = { heightAt: () => -32 }
      const fauna = new AbyssalFauna(object, terrain, new Camera())
      fauna.jellies.visible = false
      const weights = hueWeights(look)
      const hue = faunaHues[weights.indexOf(Math.max(...weights))]

      const sharks = new WhaleSharks(object, {
        plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }), roomTime: () => 0,
        eye: out => out.set(0, 0, 0), people: () => [], towed: () => false, game: {},
      }, null)
      return {
        object, radius: 8, daylight,
        ...swim(t => {
          fauna.stageManta(t, hue, 3.5, 1.8, 4.5, 4.5, .5)
          const tail = t * Math.PI * 2 * .14
          sharks.stage([{ x: -2, y: -.5, z: 1, length: 14, yaw: Math.PI / 2, tail, speed: .6,
            activity: .25 + .15 * Math.sin(t * .4), spotSeed: 717, glowSeed: 4171 }], look)
        }),
        dispose: () => { sharks.dispose(); fauna.dispose() },
      }
    },
  }
}

export const exhibits: Exhibit[] = [
  sharkBesideManta('whale-shark-manta-day', 'Whale shark beside a manta, day', 0.9),
  sharkBesideManta('whale-shark-manta-night', 'Whale shark beside a manta, night', 0),
  creature('manta', 'Abyssal manta'),
  creature('jelly', 'Abyssal jelly'),
]
