import { Camera, Scene } from 'three/webgpu'
import { AbyssalFauna, faunaHues, hueWeights, waterAbyssalGlow } from '../../world/water/AbyssalFauna'
import type { FaunaTerrain } from '../../world/water/AbyssalFauna'
import type { Exhibit } from './types'
import { emptyPlan } from '../../world/water/whaleSharks/plan'
import { WhaleSharks } from '../../world/water/whaleSharks/WhaleSharks'
import { whaleSharkGlow } from '../../../shared/whaleSharkParams'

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

      // Stage one specimen in place, using the same stroke as in open water.
      const weights = hueWeights(look)
      const hue = faunaHues[weights.indexOf(Math.max(...weights))]
      const geometry = specimen.geometry
      geometry.instanceCount = 1
      geometry.getAttribute('faunaAt').setXYZW(0, 0, jelly ? 1.5 : 0, 0, jelly ? 1 : 3)
      geometry.getAttribute('faunaPose').setXYZW(0, 0, 0, jelly ? 0.31 : 0.64, 0)
      geometry.getAttribute('faunaTint').setXYZW(0, ...hue, 1)
      let time = 0
      if (!jelly) fauna.poseMantas(time)
      return { object, radius: jelly ? 2.8 : 3.5, dispose: () => fauna.dispose(),
        update: jelly ? undefined : (dt: number) => { time += dt; fauna.poseMantas(time) } }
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
    category: 'Creatures',
    parameters: [waterAbyssalGlow.def.id, whaleSharkGlow.def.id],
    build(look) {
      const object = new Scene()
      const terrain: FaunaTerrain = { heightAt: () => -32 }
      const fauna = new AbyssalFauna(object, terrain, new Camera())
      fauna.jellies.visible = false
      const weights = hueWeights(look)
      const hue = faunaHues[weights.indexOf(Math.max(...weights))]
      const mg = fauna.mantas.geometry
      mg.instanceCount = 1
      // In front of the shark's head toward the camera, large enough to read beside it: an
      // abyssal manta's wingspan against a 14 m whale shark.
      mg.getAttribute('faunaAt').setXYZW(0, 3.5, 1.8, 4.5, 4.5)
      mg.getAttribute('faunaPose').setXYZW(0, 0.5, 0, 0.64, 0)
      mg.getAttribute('faunaTint').setXYZW(0, ...hue, 1)
      const sharks = new WhaleSharks(object, {
        plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }), roomTime: () => 0,
        eye: out => out.set(0, 0, 0), people: () => [], towed: () => false, game: {},
      }, null)
      let tail = 0, t = 0
      const pose = () => sharks.stage([{ x: -2, y: -0.5, z: 1, length: 14, yaw: Math.PI / 2, tail, speed: 0.6,
        activity: 0.25 + 0.15 * Math.sin(t * 0.4), spotSeed: 717, glowSeed: 4171 }], look)
      pose()
      fauna.poseMantas(t)
      return {
        object, radius: 8, daylight,
        // A slow stroke (about seven seconds) and a gently varying activity, so the light breathes.
        update(dt) { t += dt; tail += dt * Math.PI * 2 * 0.14; pose(); fauna.poseMantas(t) },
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
