/**
 * Garden eels on the stand (#1065): one colony of the Tropic seabed's own (`ReefDwellers`), on level sand and by itself.
 * A shader bends them, a whole colony in one draw, so the stand that frames a skin over bones (animalStand.ts) cannot hold them.
 */
import * as THREE from 'three/webgpu'
import { ReefDwellers, type DwellerPlans } from '../../world/creatures/seaFauna/dwellers'
import type { SeaFrame } from '../../world/creatures/seaFauna/family'
import { seaSkin } from '../../world/creatures/seaFauna/skin'
import { FaunaBatch } from '../../world/creatures/worldFauna/batch'
import { randomStream } from '../../world/creatures/worldFauna/sculpt'
import { Patch } from './animalStand'
import type { Exhibit, Model } from './types'

const SEED = 1065, DEPTH = 8
/** Sand as deep as the sea is high, so that the burrows are at the stand's own floor. */
const PLAN = {
  bed: { sea: DEPTH, oceanDepthAt: () => DEPTH }, octopuses: { dwellers: [] }, corals: [], eels: { dwellers: [{ seed: SEED, x: 0, y: 0, z: 0 }] },
} as unknown as DwellerPlans
/** How much of the colony the picture holds, metres to each side: all of it, and an eel would be a thread. */
const HOLDS = 1.6, TALL = .55
/** Something the size of a small hull passes over them: how high, how far to each side, metres, and for how long, seconds. */
const OVER = 2.2, PASSES = 9, HULL = 1, LASTS = 9
/** From how far off each level is drawn, metres. */
const LEVELS = { near: 3, middle: 12, far: 40 }

export function standEels(): Model {
  const object = new THREE.Group(), patch = new Patch(2.2 * HOLDS, () => 0)
  const view = { x: 0, y: LEVELS.near, z: 0, size: 2048, reach: 1 }, hull = { x: 0, y: OVER, z: 0, radius: HULL }
  let reef!: ReefDwellers, palette!: ReturnType<typeof seaSkin>, phone = false, night = false, chosen = '', t = 0
  object.name = 'Garden eels'
  patch.lay(0, 0, 0)
  object.add(patch.mesh)
  const passing = () => chosen === 'passed-over' || !chosen && t % (2 * LASTS) >= LASTS
  const frame: SeaFrame = { t, dt: 0, now: t, view, vehicles: [], people: [], bodies: [] }
  const overhead = [hull], clear = frame.bodies
  const pose = (dt: number) => {
    t += dt
    hull.x = PASSES * (2 * (t % LASTS) / LASTS - 1)
    frame.t = frame.now = t
    frame.dt = dt
    frame.bodies = passing() ? overhead : clear
    reef.update(frame, PLAN)
  }
  const build = () => {
    palette = seaSkin(phone)
    reef = new ReefDwellers(object, { mobile: phone, batch: new FaunaBatch(), palette, random: randomStream(SEED) }, phone, [])
    pose(0)
  }
  const drop = () => { object.remove(...reef.meshes); reef.dispose(); palette.dispose() }
  build()
  const list = (options: Record<string, string>) => Object.entries(options).map(([value, label]) => ({ value, label }))
  return {
    object, frame: new THREE.Box3(new THREE.Vector3(-HOLDS, 0, -HOLDS), new THREE.Vector3(HOLDS, TALL, HOLDS)),
    own: node => node.name.startsWith('Garden eels level'),
    get daylight() { return night ? 0 : .9 },
    choices: () => [
      { id: 'pose', label: 'Pose', value: chosen, options: list({ '': 'Each in turn', feeding: 'Feeding', 'passed-over': 'As something passes over' }),
        set(value) { chosen = value; t = 0; pose(0) } },
      { id: 'detail', label: 'Detail', value: Object.entries(LEVELS).find(([, off]) => off === view.y)![0], options: list({ near: 'Near', middle: 'Middle', far: 'Far' }),
        set(value) { view.y = LEVELS[value as keyof typeof LEVELS] ?? LEVELS.near; pose(0) } },
      { id: 'shapes', label: 'Shapes', value: phone ? 'phone' : 'desktop', options: list({ desktop: 'Desktop', phone: 'Phone' }),
        set(value) { if (phone === (value === 'phone')) return; phone = !phone; drop(); build() } },
      { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: list({ day: 'Day', night: 'Night' }), set(value) { night = value === 'night' } },
    ],
    update: pose,
    dispose() { drop(); patch.dispose() },
  }
}

export const exhibits: Exhibit[] = [{ id: 'garden-eels', label: 'Garden eels', category: 'NPCs', single: true, build: () => standEels() }]
