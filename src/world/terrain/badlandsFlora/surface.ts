/**
 * The one material every Badlands plant shares (#864): leaf and bark from the atlas, hue from the
 * vertex, light that comes through a leaf from behind, and the room's own wind.
 *
 * The wind is the one the ground cover leans in (groundcover.ts): the same heading, strength and
 * gust front, whose crests cross the world. Leaves on long stalks answer first: they tremble in a
 * wind too light to move a branch. The clocks move only with the game's time step, so everything
 * stops dead when the game is paused.
 */
import { createPlantWind } from '../plantWind'
import * as THREE from 'three/webgpu'
import { Fn, attribute, cross, dFdx, dFdy, float, mix, modelWorldMatrix, normalViewGeometry, normalize, positionLocal, positionPrevious, positionView, positionGeometry, sin, smoothstep, texture, uv, vec4 } from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { holdPlantAtNight } from '../barkGround'
import { stationaryHistory } from '../chainSlots'
import { LEAF_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { rootInGround, usePlantIrradiance } from '../vegBlend'
import { LEAF_CUTOFF } from './atlas'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
export function createSurface(atlas: THREE.Texture, size: number) {
  const field = createPlantWind()
  const { clock } = field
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
    const d = field.offset(at.x, at.y, positionGeometry.y, flora.x, flora.y, flora.w)
    // Preserve the painted tremble of individual leaves on long stalks.
    const shake = flora.z.mul(field.amplitude).mul(positionGeometry.y.mul(10).clamp(0, 1)).toVar()
    p.x.addAssign(d.x.add(shake.mul(flutter(5.3))))
    p.z.addAssign(d.z.add(shake.mul(flutter(4.1))))
    p.y.addAssign(d.y.add(shake.mul(flutter(6.7)).mul(.7)))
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
  rootInGround(material, { layers: { badlands: true, shore: true }, wood: flora.x.oneMinus() })
  applyCurve(material, 'instance')

  return {
    material,
    /** Advance the wind by one game step; `dt` is 0 while paused, and then nothing moves. */
    step: (dt: number) => field.step(dt, size),
    clocks: () => [field.waves.value.x, clock.value] as const,
  }
}
