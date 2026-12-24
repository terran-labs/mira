import * as T from 'three/webgpu'
import {
  attribute,
  cos,
  float,
  fract,
  instanceColor,
  mix,
  normalViewGeometry,
  positionGeometry,
  positionView,
  positionWorld,
  positionViewDirection,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec3,
} from 'three/tsl'
import { defineParam } from '../../../../shared/params'
import { CORE_BASE, CORE_SPAN } from './glacialSpecies'

/**
 * Where a Glacial plant's light is (#1056). The owner, 24 December 2026, over the glacier at night:
 * "There should be small glowing sections. The whole surface of every single piece of vegetation
 * shouldn't be omissive." 0 is the plant as it shipped, lit over its whole surface. 1, 2 and 3 keep
 * one dark body, lit by the sky like the ice beside it, and differ only in where its small lights
 * sit: 1 the tips, 2 veins that climb from the root, 3 a core hidden in the buds and trunk hollows.
 * One uniform switches it, so changing it builds no shader.
 */
export const glacialLight = defineParam<number>({
  id: 'flora.glacialLight', label: 'Glacial plant light (0 as shipped, 1 tips, 2 veins, 3 core)', group: 'Graphics', scope: 'client',
  default: 0, min: 0, max: 3, step: 1,
})
/** How bright the small lights are. The body takes none of it. */
export const glacialLightGain = defineParam<number>({
  id: 'flora.glacialLightGain', label: 'Glacial plant light brightness', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** How far the body's colour is drawn to the ice's own tone while the small lights are on. */
export const glacialBodyTone = defineParam<number>({
  id: 'flora.glacialBodyTone', label: 'Glacial plant body drawn to the ice tone', group: 'Graphics', scope: 'client',
  default: 0.4, min: 0, max: 1, step: 0.05,
})

/** A light the plant holds at rest, as a share of its full swell (the staggered symphony, ART-STYLE section 4). */
const REST = 0.3
/** Fine lines hand over to their own mean between these distances, so a far plant neither shimmers nor loses light. */
const LINE_NEAR = 40
const LINE_FAR = 120
/** The mean of each fine mask over one rib, measured from its smoothstep below. */
const THREAD_MEAN = 0.11
const HOLLOW_MEAN = 0.2

// Wrap light around the thin margins and shade a luminous core behind the
// vessels. Keeping depth writes avoids sorting overlapping transparent instances.
export function createGlacialFloraMaterial(atlas: T.Texture) {
  const seconds = uniform(0),
    dusk = uniform(0)
  /** x: 1 while the small lights are on. y, z, w: the share of tips, veins and core. */
  const lights = uniform(new T.Vector4(0, 0, 0, 0))
  /** x: the small lights' brightness. y: how far the body is drawn to the ice's tone. */
  const tune = uniform(new T.Vector2(1, 0.4))
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  const N = normalViewGeometry
  const facing = N.dot(positionViewDirection)
  material.normalNode = N.mul(facing.sign())
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(0.5)
  const leaf = coord.z.max(0),
    bark = coord.z.negate().max(0)
  const vein = map.r.mul(leaf),
    edge = map.g.mul(leaf)
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5)))
    .mul(0.5)
    .add(0.5)
  const pearl = mix(vec3(0.09, 0.93, 1), vec3(0.75, 0.41, 1), shimmer)
  const back = smoothstep(-0.1, 0.4, facing.negate())
  const pulse = sin(seconds.mul(1.65).add(positionWorld.x.mul(0.43)).add(positionWorld.z.mul(0.36)))
    .mul(mix(0.035, 0.17, dusk))
    .add(1)
  // The fourth components carry the small lights (glacialSpecies.ts): pigment.w a tip, glow.w the
  // species and its hidden core. A negative tissue.w is a vein's strength; the shipped look reads
  // only its positive side.
  const pigment4 = attribute('pigment', 'vec4'),
    light4 = attribute('glow', 'vec4')
  const pigment = pigment4.xyz,
    light = light4.xyz
  const shade = pigment.mul(grain.mul(bark.mul(1.25).add(0.15)).add(1))
  const on = lights.x

  // The body. With the small lights on it is pigment alone, drawn toward the ice's tone, so the
  // sun, the sky and the night level light it exactly as they light the ground beside it.
  const ice = vec3(0.6, 0.7, 0.78)
  const calm = mix(shade, ice.mul(shade.dot(vec3(0.2126, 0.7152, 0.0722))), tune.y)
  material.colorNode = mix(shade.add(pearl.mul(vein.mul(0.21))), calm, on)
  // The standard material applies instanceColor once to the diffuse channel.
  material.roughnessNode = float(0.31).add(bark.mul(0.26)).add(grain.mul(0.17)).sub(vein.mul(0.13))
  const scatter = pearl.mul(rim.mul(0.31).add(back.mul(0.11)).mul(leaf))
  const core = facing.abs().pow(3).mul(coord.w.max(0))
  const lamp = light.mul(core.mul(2.6).add(1)).add(vec3(1, 0.77, 0.42).mul(core.pow(2)).mul(0.76))
  const glow = lamp.add(vein.mul(pearl).mul(0.28)).add(vec3(0.41, 0.87, 1).mul(edge).mul(1.3))
  const shipped = glow
    .mul(pulse)
    .mul(mix(0.53, 1.32, dusk))
    .add(scatter.mul(mix(0.79, 0.48, dusk)))

  // The small lights. Where they are is in the mesh; how fine they are drawn depends on distance.
  const far = smoothstep(LINE_NEAR, LINE_FAR, positionView.z.negate())
  const rib = cos(coord.x.mul(10 * Math.PI))
    .mul(0.5)
    .add(0.5)
  const tipMask = pigment4.w
  const tip = mix(tipMask.mul(tipMask), tipMask, far)
  // A vein on bark is a thin line along each rib's crest; on a leaf it is the atlas's own vessels,
  // which its mips already average with distance.
  const threadLine = mix(smoothstep(0.9, 1, rib), float(THREAD_MEAN), far)
  const thread = coord.w.negate().max(0).mul(mix(map.r, threadLine, bark))
  // A core is seen into: through a bud's wall where it faces the eye, dark toward its outline,
  // and in the grooves between a trunk's ribs.
  const hollowLine = mix(smoothstep(0.7, 1, rib.oneMinus()), float(HOLLOW_MEAN), far)
  const hidden = light4.w
    .fract()
    .sub(CORE_BASE)
    .mul(1 / CORE_SPAN)
    .saturate()
    .mul(facing.mul(facing))
    .mul(mix(float(1), hollowLine, bark))
  const spark = tip.mul(lights.y).mul(3.2).add(thread.mul(lights.z).mul(2.6)).add(hidden.mul(lights.w).mul(2.8))
  // One light colour for each kind: ice cyan Bristlecone, amber Sunrose, rose Chimes.
  const kind = light4.w.floor()
  const hue = mix(
    mix(vec3(0.3, 0.86, 1), vec3(1, 0.62, 0.16), step(0.5, kind)),
    vec3(1, 0.36, 0.52),
    step(1.5, kind),
  )
  // Each plant keeps two slow periods of its own, 35 to 70 s and 80 to 160 s, from the tint it
  // was planted with. It rests dim and swells now and then, and the swell climbs from its root.
  const own = instanceColor.x
  const a = fract(own.mul(71.37)),
    b = fract(own.mul(193.71))
  const clock = seconds.sub(positionGeometry.y.mul(0.4))
  const tide = sin(clock.mul(a.mul(0.09).add(0.09)).add(a.mul(44)))
    .mul(0.6)
    .add(sin(clock.mul(b.mul(0.04).add(0.04)).add(b.mul(69))).mul(0.4))
  const swell = smoothstep(0.2, 0.92, tide)
  const breath = swell.mul(1 - REST).add(REST)
  const small = mix(hue, vec3(1, 0.96, 0.9), swell.mul(0.22))
    .mul(spark)
    .mul(breath)
    .mul(mix(0.06, 1, dusk))
    .mul(tune.x)
    // Light through a thin margin is the sun's: none of it is left at night.
    .add(scatter.mul(dusk.oneMinus()).mul(0.6))

  material.emissiveNode = mix(shipped, small, on)
  return { material, seconds, dusk, lights, tune }
}

/** Set the material's light uniforms from the registry. Cheap enough to call every frame. */
export function applyGlacialLight(skin: Pick<ReturnType<typeof createGlacialFloraMaterial>, 'lights' | 'tune'>): void {
  const look = Math.round(glacialLight.value)
  skin.lights.value.set(look > 0 ? 1 : 0, look === 1 ? 1 : 0, look === 2 ? 1 : 0, look === 3 ? 1 : 0)
  skin.tune.value.set(glacialLightGain.value, glacialBodyTone.value)
}
