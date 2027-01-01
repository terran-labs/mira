import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { attribute, positionLocal, sin, vec2, vec3 } from 'three/tsl'
import { fireNoise } from '../../../vehicles/effects/sprites'
import { blackbodySootHdrNode, fireBlackbodyActiveNode } from '../../../fx/blackbody'
import { keepsake } from '../../creatures/keepsakes'
import type { SliceStep } from '../../../core/sliced'
import { applyCurve } from '../../curve'
import { rng } from '../../terrain/noise'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { hearth, hearthShapeSteps, type Ground, type Detail } from './hearth'
import { fireLight, snowPool, type SnowSurface } from './warmth'
import { livePlume, plume } from './wisps'

interface CampFireOptions {
  seed: number
  mobile: boolean
  ground: Ground
  /** Width of the wrapping world. Omit in a non-wrapping model scene. */
  worldSize?: number
  /** A second fire across the same level strip of cave floor. */
  secondX?: number
  surface?: SnowSurface
  /** The cave can light residents before it has any scenery. */
  light?: ReturnType<typeof fireLight>
  /** Whose fire it is. Two in one world each keep their own things (keepsakes.ts). */
  place?: string
  /** The stones at each distance, when they were made beforehand (`hearthSteps`). */
  stones?: readonly THREE.BufferGeometry[]
}

/** Both hearths use the same three draws. Keep the translated plume's
 * animated bounds and shift its sparks out of phase with the first fire. */
function pair(shape: THREE.BufferGeometry, dx: number) {
  if (!dx) return shape
  const other = shape.clone().translate(dx, 0, 0)
  const wisp = other.getAttribute('wisp')
  if (wisp) for (let i = 0; i < wisp.count; i++) wisp.setY(i, (wisp.getY(i) + .37) % 1)
  const both = mergeGeometries([shape, other])
  if (shape.boundingSphere && other.boundingSphere) {
    both.boundingSphere = shape.boundingSphere.clone().union(other.boundingSphere)
  }
  shape.dispose()
  other.dispose()
  return both
}

/** The hearth's stones at each distance, a stone at a time (#866). */
export function* hearthSteps({ seed, ground, mobile, secondX = 0 }: Pick<CampFireOptions, 'seed' | 'ground' | 'mobile' | 'secondX'>): Generator<SliceStep, THREE.BufferGeometry[]> {
  const made: THREE.BufferGeometry[] = []
  let complete = false
  try {
    for (const level of [0, 1, 2] as const) {
      made.push(pair(yield* hearthShapeSteps(seed, ground, level, mobile), secondX))
      yield
    }
    complete = true
    return made
  } finally {
    if (!complete) for (const stone of made) stone.dispose()
  }
}

// Small blue jets in sheltered coals, a downwind honey fire, a tall pale spiral.
const looks = {
  1: { height: .55, wind: .03, curl: 0, blue: 1, strength: 1.36, green: .25, cool: .078 },
  2: { height: 1.48, wind: .71, curl: 0, blue: 0, strength: 2.31, green: .4, cool: .085 },
  3: { height: 2.24, wind: .07, curl: 1, blue: 0, strength: 2.86, green: .59, cool: .28 },
}

/** Stones and char, lit by their own coals. */
function burning(gas: Pick<ReturnType<typeof livePlume>, 'clock' | 'look'>, warmth: THREE.Node<'vec3'>, mobile: boolean) {
  const fuel = new THREE.MeshStandardNodeMaterial({
    name: 'Weathered hearth and char', roughness: .92, vertexColors: true,
  })
  if (mobile) fuel.userData.leanFog = 'fx'
  applyCurve(fuel)
  const coal = attribute('coal', 'vec2')
  // Grain stays fixed in hearth space when the world wraps. Char breaks into
  // islands, with incandescent seams just beneath the flakes of ash.
  const uv = vec2(positionLocal.x.add(positionLocal.y.mul(.53)), positionLocal.z.sub(positionLocal.y.mul(.79)))
  // fireNoise returns one value. Leaving it untyped selects TSL's colour multiply.
  const grain: THREE.Node<'float'> = fireNoise(uv.mul(12))
  const fissure = grain.sub(.46).abs().mul(-16).add(1).clamp()
  fuel.colorNode = vec3(grain.mul(.42).add(.79))
  const breath = sin(gas.clock.mul(3.9).add(coal.y)).mul(.22).add(.84)
  // A black crust between seams. The hottest parts of a split turn yellow (or follow CIE 1931 Planck blackbody, #1577).
  const hot = coal.x.mul(breath).mul(gas.look.w.mul(.65).add(1)).mul(fissure).clamp()
  const coalGlow = fireBlackbodyActiveNode().greaterThan(0.5).select(
    blackbodySootHdrNode(hot.mul(.84)).mul(.95),
    vec3(hot.mul(2.25), hot.mul(hot.mul(.99).add(.42)), hot.mul(.008)),
  )
  fuel.emissiveNode = warmth.add(coalGlow)
  return fuel
}

/**
 * Fire in local metres, origin on the snow. Warm the camp and residents once
 * before their covered draw. Include the hidden levels below root in prewarm.
 * Commit the camp transform before update so its light follows the nearest copy.
 */
export function createCampFire({ seed, mobile, ground, worldSize = 0, secondX = 0, surface, stones: shapes, place = 'camp', light = fireLight(new THREE.Group(), worldSize, place, secondX) }: CampFireOptions) {
  const { root } = light
  root.name = 'Yeti hearth'
  const gas = keepsake(`${place} wisps`, () => { const made = livePlume(); return { ...made, dispose() { made.material.dispose() } } })
  const fuel = keepsake(`${place} hearth`, () => burning(gas, light.warmth, mobile), light.warmth)
  const { mesh: pool, followSnow } = snowPool(ground, seed, light.tint, surface, light.source, worldSize, place)
  if (secondX) pool.geometry = pair(pool.geometry, secondX)
  pool.name = 'Hearth light on snow'
  root.add(pool)
  registerAcrossWater(pool, 'above')
  const levels = ([0, 1, 2] as const).map(level => {
    const stones = new THREE.Mesh(shapes?.[level] ?? pair(hearth(seed, ground, level, mobile), secondX), fuel)
    const flame = new THREE.Mesh(pair(plume(seed, ground, level, mobile), secondX), gas.material)
    stones.name = 'Hearth stones and coals ' + level
    flame.name = 'Hearth wisps and sparks ' + level
    root.add(stones, flame)
    registerAcrossWater(flame, 'above')
    return { stones, flame }
  })
  const phase = rng(seed ^ 0x813)() * 26
  const base = ground(0, 0)
  function update(seconds: number, night: number, detail: Detail, look: keyof typeof looks) {
    const t = (seconds + phase) % 4096
    const p = looks[look]
    gas.clock.value = t
    gas.night.value = night
    gas.look.value.set(p.height, p.wind, p.curl, p.blue)
    const flicker = 1 + .061 * Math.sin(t * 5.7) + .045 * Math.sin(t * 8.9 + .32) + .027 * Math.sin(t * 17.1)
    light.update(base + .31 + .32 * p.height, p.strength * (.24 + .76 * night) * flicker, p.green, p.cool)
    for (let i = 0; i < levels.length; i++) {
      levels[i].stones.visible = levels[i].flame.visible = i === detail
    }
  }
  update(0, 0, 2, 2)

  function dispose() {
    light.dispose()
    root.removeFromParent()
    unregisterAcrossWater(pool)
    pool.geometry.dispose()
    pool.material.dispose()
    for (const { stones, flame } of levels) {
      unregisterAcrossWater(flame)
      stones.geometry.dispose()
      flame.geometry.dispose()
    }
    gas.dispose()
    fuel.dispose()
    root.clear()
  }
  return { root, stones: levels[2].stones.geometry, tint: light.tint, warmth: light.warmth, warm: light.warm, followSnow, update, dispose }
}
