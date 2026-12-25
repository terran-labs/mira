/**
 * The one material every Badlands plant shares (#864): leaf and bark from the atlas, hue from the
 * vertex, light that comes through a leaf from behind, and the room's own wind.
 *
 * The wind is the one the ground cover leans in (groundcover.ts): the same heading, strength and
 * gust front, whose crests cross the world. Leaves on long stalks answer first: they tremble in a
 * wind too light to move a branch. The clocks move only with the game's time step, so everything
 * stops dead when the game is paused.
 */
import * as THREE from 'three/webgpu'
import { Fn, attribute, cross, dFdx, dFdy, float, mix, modelWorldMatrix, normalViewGeometry, normalize, positionLocal, positionPrevious, positionView, renderGroup, sin, smoothstep, texture, uniform, uv, vec4 } from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { prevailingWindHeading, prevailingWindStrength } from '../../weather/wind'
import { holdPlantAtNight } from '../barkGround'
import { stationaryHistory } from '../chainSlots'
import { LEAF_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { usePlantIrradiance } from '../vegBlend'
import { LEAF_CUTOFF } from './atlas'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
/** The leaf clock wraps after a whole number of turns of every frequency below (all multiples of 0.1). */
const CLOCK_WRAP = Math.PI * 20

export function createSurface(atlas: THREE.Texture) {
  const wind = uniform(new THREE.Vector2(1, 0)).setGroup(renderGroup)
  const strength = uniform(.35).setGroup(renderGroup), gust = uniform(0).setGroup(renderGroup), clock = uniform(0).setGroup(renderGroup)
  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: .92, metalness: 0, alphaTest: LEAF_CUTOFF })
  material.name = 'Badlands flora'
  material.userData.foliage = true
  material.alphaToCoverage = true
  const mobile = resolvedQualityProfile() === 'mobile'
  if (mobile) material.userData.leanFog = 'fx'

  // x: light through the leaf, y: metres it sways, z: metres it trembles, w: where in the tremble it starts.
  const flora = attribute('flora', 'vec4') as N
  const flutter = (rate: number) => sin((clock as N).mul(rate).add(flora.w)) as N
  material.positionNode = Fn((_: unknown[], builder: N) => {
    const p = (positionLocal as N).toVar()
    const at = (modelWorldMatrix as N).mul(vec4(p, 1)).xz.toVar()
    const dir = wind as N, amp = strength as N
    const front = sin(at.dot(dir).mul(.08).sub(gust as N)).mul(.5).add(.5).toVar()
    const own = at.x.mul(.13).add(at.y.mul(.11))
    const down = flora.y.mul(amp).mul(front.mul(.65).add(.35).add(sin((clock as N).mul(1.1).add(own)).mul(.4)))
    const side = flora.y.mul(amp).mul(.3).mul(sin((clock as N).mul(.7).add(own.mul(1.7))))
    // A light air already shakes the leaves, so their strength is held near full at every wind.
    const shake = flora.z.mul(amp.mul(1.6).min(1.3)).mul(front.mul(.5).add(.5)).toVar()
    p.x.addAssign(dir.x.mul(down).sub(dir.y.mul(side)).add(shake.mul(flutter(5.3))))
    p.z.addAssign(dir.y.mul(down).add(dir.x.mul(side)).add(shake.mul(flutter(4.1))))
    p.y.addAssign(shake.mul(flutter(6.7)).mul(.7).sub(down.abs().mul(.2)))
    // Motion vectors see the plant where it is drawn now, as chainSlots.ts does.
    if (builder.needsPreviousData()) (positionPrevious as N).addAssign(p.sub(positionLocal))
    return p
  })()
  Object.assign(material, { stationaryPositionHistory: stationaryHistory() })

  const paint = texture(atlas, uv()) as N
  // Leaves turning over catch the light, only near enough for a leaf to be wider than a pixel.
  const near = float(1).sub(smoothstep(18, 45, (positionView as N).length()))
  const glint = flora.z.mul(flutter(5.3)).mul(near).mul(4)
  material.colorNode = (attribute('pigment', 'vec3') as N).mul(paint.r).mul(glint.add(1.06))
  // A spray seen along its sheet is a line, which reads as a stick: it dissolves as it turns away.
  const sheet = normalize(cross(dFdx(positionView), dFdy(positionView))) as N
  const turned = smoothstep(.05, .26, sheet.dot(normalize(positionView)).abs())
  material.opacityNode = paint.a.mul(mix(float(1), turned, flora.x.greaterThan(.48).select(float(1), float(0))))
  // Foliage keeps the normal of the mass it belongs to on both faces, so a crown shades as one volume.
  material.normalNode = normalViewGeometry
  useSubsurfaceLighting(material, flora.x, LEAF_TINT, false)
  usePlantIrradiance(material)
  holdPlantAtNight(material, flora.x)
  // When #1067's shared foot lands it goes here: `rootInGround(material, { layers: { badlands: true, shore: true }, wood: flora.x.oneMinus() })`.
  applyCurve(material, 'instance')

  return {
    material,
    /** Advance the wind by one game step; `dt` is 0 while paused, and then nothing moves. */
    step(dt: number) {
      if (!(dt > 0)) return
      const heading = prevailingWindHeading(), force = prevailingWindStrength()
      wind.value.set(Math.cos(heading), Math.sin(heading))
      strength.value = .35 + 1.25 * force
      gust.value = (gust.value + dt * (.9 + 1.4 * force)) % (Math.PI * 2)
      clock.value = (clock.value + dt * (.8 + .5 * force)) % CLOCK_WRAP
    },
    clocks: () => [gust.value, clock.value] as const,
  }
}
