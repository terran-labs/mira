/**
 * One wind for everything that grows on land (#864).
 *
 * The ground cover leans in the room's prevailing wind: a gust front that crosses the world
 * along the wind's heading, stronger in a gale. The large plants (conifers, the Desert, Mire,
 * Fire and Glacial flora) stood still beside it. They now take the same wind: the same
 * heading, the same gust front at the same phase and the same strength, so a meadow and the
 * trees over it move as one weather.
 *
 * `applyPlantWind` adds the sway after instancing, in world metres, the way the planet curve
 * is added (curve.ts applyCurve). That is what lets it compose with the vehicle springs: a
 * plant leaning on its spring (SpringFlora tilts its instance, chainSlots.ts bends its
 * vertices) is swayed from wherever the spring left it. Height is metres above the plant's own
 * root, so the root never moves and nothing needs a vertex buffer, a texture or a pipeline of
 * its own. How far a plant gives is one number on its mesh (`userData.windFlex`).
 *
 * The clocks advance only with the game's own time step (stepPlantWind, called from the ground
 * cover's update), so everything holds still while the game is paused or a still is taken (#796).
 * Shadows do not sway: the shadow pass draws with the plant's unswayed position, as it does
 * for the planet curve.
 */
import * as THREE from 'three/webgpu'
import { Fn, cameraViewMatrix, float, max, modelPosition, modelWorldMatrix, positionLocal, renderGroup, sin, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { batchCurvePivot } from '../curve'
import { prevailingWindHeading, prevailingWindStrength } from '../weather/wind'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** How far large plants sway: 0 stands them still, 1 as tuned. Ground cover keeps its own. */
export const floraWindStrength = defineParam({
  id: 'flora.windStrength', label: 'Trees and large plants sway in the wind', group: 'Terrain', scope: 'client', default: 1, min: 0, max: 3, step: 0.05,
})
/** How fast large plants swing back and forth within a gust: 1 as tuned. */
export const floraWindGustSpeed = defineParam({
  id: 'flora.windGustSpeed', label: 'How fast trees and large plants swing', group: 'Terrain', scope: 'client', default: 1, min: 0, max: 3, step: 0.05,
})

/**
 * The wind the ground cover leans in, shared: a level unit vector along the room's prevailing
 * wind, its strength as 0.35 in a calm to 1.6 in a gale, and the phase of the gust front,
 * which advances faster in a stronger wind.
 */
export const windDir = uniform(new THREE.Vector2(0.86, 0.51)).setGroup(renderGroup)
export const windAmp = uniform(1).setGroup(renderGroup)
export const gustPhase = uniform(0).setGroup(renderGroup)
/** Large plants only: their strength (windAmp by flora.windStrength) and the clock of their own swing. */
const plantAmp = uniform(1).setGroup(renderGroup)
const swingClock = uniform(0).setGroup(renderGroup)

/** The swing clock wraps here: a whole number of turns of every frequency the sway uses (all multiples of 0.05). */
export const SWING_WRAP = Math.PI * 2 * 20
let lastHeading = NaN

/**
 * Advance the wind by one game time step. `dt` is 0 while paused, and then nothing changes.
 * Returns the heading's cosine and sine for callers that steer other things by the wind.
 */
export function stepPlantWind(dt: number): { cos: number; sin: number; strength: number } {
  const heading = prevailingWindHeading(), strength = prevailingWindStrength()
  if (heading !== lastHeading) {
    lastHeading = heading
    windDir.value.set(Math.cos(heading), Math.sin(heading))
  }
  windAmp.value = 0.35 + 1.25 * strength
  plantAmp.value = windAmp.value * Math.max(0, floraWindStrength.value as number)
  if (dt > 0) {
    // Kept within a turn so the shader's sine stays exact however long the game runs.
    gustPhase.value = (gustPhase.value + dt * (0.9 + 1.4 * strength)) % (Math.PI * 2)
    swingClock.value = (swingClock.value + dt * (0.7 + 0.6 * strength) * Math.max(0, floraWindGustSpeed.value as number)) % SWING_WRAP
  }
  return { cos: windDir.value.x, sin: windDir.value.y, strength }
}

/** A capture starts the wind where every run starts it (core/clock.ts; issues 535 and 619). */
export function resetPlantWind(): void {
  gustPhase.value = 0
  swingClock.value = 0
}

/** For tests: the wind's state as the shaders read it. */
export function plantWindState(): { gustPhase: number; swingClock: number; amp: number; plantAmp: number } {
  return { gustPhase: gustPhase.value, swingClock: swingClock.value, amp: windAmp.value, plantAmp: plantAmp.value }
}

/** Metres of give a metre of trunk has at flex 1 in a wind of strength 1, at the top of a tall plant. */
const GIVE = 0.011
/** Height, metres, below which a stem barely gives: the bend grows as h * h / (h + STIFF_FOOT). */
const STIFF_FOOT = 4
/** Leaf and branch tips: extra metres of flutter at full reach, at flex 1. */
const TIP_FLUTTER = 0.05
/** Metres out from the stem at which a branch tip flutters in full. */
const TIP_REACH = 2.5

/**
 * The sway of one point of a plant, in world metres: the same arithmetic as the shader below,
 * for tests and for anything on the CPU that must follow a swaying plant.
 * `h` is metres above the root, `reach` metres out from the stem, `leaf` 1 on foliage and 0 on
 * wood, `rootX`/`rootZ` the root's place, `phase`/`clock` the wind's clocks.
 */
export function plantSway(
  h: number, reach: number, leaf: number, flex: number, amp: number,
  dirX: number, dirZ: number, rootX: number, rootZ: number, phase: number, clock: number,
  out = { x: 0, y: 0, z: 0 },
): { x: number; y: number; z: number } {
  const up = Math.max(0, h)
  const bend = up * up / (up + STIFF_FOOT) * GIVE * flex * amp
  const along = rootX * dirX + rootZ * dirZ
  const gust = Math.sin(along * 0.08 - phase) * 0.5 + 0.5
  const own = rootX * 0.37 + rootZ * 0.29
  // A lean downwind that deepens in the gust, a swing about it, and a smaller one across.
  const down = bend * (0.35 + 0.65 * gust + 0.45 * Math.sin(clock * 1.1 + own))
  const cross = bend * 0.3 * Math.sin(clock * 0.75 + own * 1.7)
  const t = Math.min(1, Math.max(0, reach / TIP_REACH))
  const tip = t * t * (3 - 2 * t) * leaf * Math.min(1, up) * TIP_FLUTTER * flex * amp * (0.4 + 0.6 * gust)
  const flutter = Math.sin(clock * 2.6 + own + up * 0.9 + reach * 1.3)
  out.x = dirX * down - dirZ * cross + dirX * tip * flutter
  out.z = dirZ * down + dirX * cross + dirZ * tip * flutter
  // A bent stem's tip dips a little; a branch tip bobs.
  out.y = -0.25 * Math.abs(down) * Math.min(1, up / 12) + tip * 0.7 * Math.sin(clock * 1.95 + own + reach * 1.9)
  return out
}

/**
 * How far each large plant gives in the wind, by the name its meshes carry: 1 is a fir, whose
 * tip sways a little. A bristlecone barely moves; Windbells and chimes swing; a Mire lantern nods.
 */
export const PLANT_FLEX: Readonly<Record<string, number>> = {
  // Desert
  sunvault: 0.35, 'ember harp': 1.3, dawnwheel: 0.7, windbells: 2.2,
  // Mire
  spire: 0.5, crown: 0.7, lantern: 1.6, lotus: 0.6, pad: 0.15,
  // Fire
  araucaria: 0.6, fern: 1.5, cycad: 0.7, rosette: 0.5,
  // Glacial
  bristlecone: 0.15, sunrose: 0.9, chimes: 2,
}
/** The flex for a mesh named after its species (`'Fire fern mid'`, `'chimes hero'`), or 1. */
export function windFlexOf(name: string): number {
  const lower = name.toLowerCase()
  for (const key in PLANT_FLEX) if (lower.includes(key)) return PLANT_FLEX[key]
  return 1
}

export interface PlantWindOptions {
  /** How far the plant gives where its mesh sets no `userData.windFlex`: 0 rigid, 1 a fir. */
  flex?: number
  /** 1 on foliage, 0 on wood: foliage flutters at the branch tips. Leave out for none. */
  leaf?: N
}

type Hooked = THREE.Material & { setupPositionView?: (builder: unknown) => unknown; windSwayed?: boolean }

/**
 * Sway a plant material in the shared wind. One call, idempotent. The plant's meshes may each
 * set `userData.windFlex`; instanced meshes are swayed about each instance's own root.
 */
export function applyPlantWind(material: THREE.Material, options: PlantWindOptions = {}): void {
  const m = material as Hooked
  if (m.windSwayed) return
  // An own property, as curve.ts keeps `curved`: a swayed material never shares a pipeline with an unswayed twin.
  m.windSwayed = true
  const fallback = options.flex ?? 1
  const flex = (uniform(fallback) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.windFlex as number | undefined) ?? fallback)
  const before = Object.prototype.hasOwnProperty.call(m, 'setupPositionView') ? m.setupPositionView : undefined
  m.setupPositionView = function swayedPositionView(this: Hooked, builder: unknown) {
    const base = (before ?? Object.getPrototypeOf(this).setupPositionView).call(this, builder) as N
    // positionLocal already includes instancing and the material's own positionNode here.
    const world = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz
    const root = Fn((_: unknown[], b: { object: THREE.Object3D }) =>
      b.object instanceof THREE.InstancedMesh ? batchCurvePivot('instance') : modelPosition)() as N
    const dir = windDir as N
    const v3 = vec3 as N
    const up = max(world.y.sub(root.y), 0).toVar()
    const out = world.xz.sub(root.xz).length()
    const bend = up.mul(up).div(up.add(STIFF_FOOT)).mul(GIVE).mul(flex).mul(plantAmp)
    const gust = sin(root.x.mul(dir.x).add(root.z.mul(dir.y)).mul(0.08).sub(gustPhase)).mul(0.5).add(0.5).toVar()
    const own = root.x.mul(0.37).add(root.z.mul(0.29)).toVar()
    const down = bend.mul(gust.mul(0.65).add(0.35).add(sin(swingClock.mul(1.1).add(own)).mul(0.45))).toVar()
    const cross = bend.mul(0.3).mul(sin(swingClock.mul(0.75).add(own.mul(1.7))))
    let sway = v3(dir.x.mul(down).sub(dir.y.mul(cross)), down.abs().mul(-0.25).mul(up.div(12).min(1)), dir.y.mul(down).add(dir.x.mul(cross))) as N
    if (options.leaf) {
      const tip = smoothstep(0, TIP_REACH, out).mul(options.leaf).mul(up.min(1)).mul(TIP_FLUTTER).mul(flex).mul(plantAmp).mul(gust.mul(0.6).add(0.4)).toVar()
      const flutter = sin(swingClock.mul(2.6).add(own).add(up.mul(0.9)).add(out.mul(1.3)))
      sway = sway.add(v3(dir.x.mul(tip).mul(flutter), tip.mul(0.7).mul(sin(swingClock.mul(1.95).add(own).add(out.mul(1.9)))), dir.y.mul(tip).mul(flutter)))
    }
    return base.add(cameraViewMatrix.mul(vec4(sway, float(0))).xyz)
  }
  m.needsUpdate = true
}
