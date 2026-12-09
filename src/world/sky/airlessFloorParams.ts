/**
 * Settings and the per-frame hook for the airless shadow floor (#510; the math is `airlessFloor`
 * in airlessLighting.ts). A preview: off in production, on in beta. Every value is read on the
 * CPU each frame into the hemisphere light's colours, so dragging a slider builds nothing.
 */
import * as THREE from 'three/webgpu'
import { defineParam, params } from '../../../shared/params'
import { paletteFor } from '../terrain/palettes'
import { airlessFloor, type AirlessFloor } from './airlessLighting'

const g = 'Sun', c = 'client' as const
export const airlessFloorOn = defineParam<number>({ id: 'light.airlessFloor', label: 'Starlight and bounce in airless shadow', group: g, scope: c, default: 0, betaDefault: 1, min: 0, max: 1, step: 1 })
export const airlessStarlight = defineParam({ id: 'light.airlessStarlight', label: 'Airless starlight floor', group: g, scope: c, default: 0.4, min: 0, max: 2, step: 0.01 })
export const airlessBounce = defineParam({ id: 'light.airlessBounce', label: 'Airless ground bounce into shadow', group: g, scope: c, default: 0.07, min: 0, max: 0.5, step: 0.01 })
export const airlessPlanetshine = defineParam({ id: 'light.planetshine', label: 'Planetshine', group: g, scope: c, default: 0.2, min: 0, max: 2, step: 0.02 })

let lookParam: { value: unknown } | undefined, cachedLook = Number.NaN
const albedo: [number, number, number] = [0, 0, 0], scratch = new THREE.Color(), dark = new THREE.Color()
/** The ground's mean albedo, as applyBounce takes it (src/world/lightRig.ts). */
function groundAlbedo(): [number, number, number] {
  lookParam ??= params.get('terrain.look')
  const look = Number(lookParam?.value ?? 0)
  if (look !== cachedLook) {
    cachedLook = look
    const pal = paletteFor(look)
    scratch.setHex(pal.groundLight, THREE.SRGBColorSpace)
    dark.setHex(pal.groundDark, THREE.SRGBColorSpace)
    scratch.lerp(dark, 0.5)
    albedo[0] = scratch.r; albedo[1] = scratch.g; albedo[2] = scratch.b
  }
  return albedo
}

const out: AirlessFloor = { sky: [0, 0, 0], ground: [0, 0, 0] }
const sunlight: [number, number, number] = [0, 0, 0]
const tune = { on: 0, starlight: 0, bounce: 0, planetshine: 0 }

/**
 * Adds the floor to the hemisphere light's sky colour and to the sky's ground term before the
 * ground bounce is applied. Does nothing with the setting off or with any air.
 * `sun` is the direct light's colour (the sun's by day); `moon` is skyMath's moonAmount.
 */
export function addAirlessFloor(sky: THREE.Color, skyGround: THREE.Color, air: number, sunY: number, sun: THREE.Color, moon: number, parent: number): void {
  tune.on = airlessFloorOn.value; tune.starlight = airlessStarlight.value; tune.bounce = airlessBounce.value; tune.planetshine = airlessPlanetshine.value
  if (!(tune.on > 0) || !(air < 0.05)) return
  const lit = moon <= 0 ? 1 : 0
  sunlight[0] = sun.r * lit; sunlight[1] = sun.g * lit; sunlight[2] = sun.b * lit
  airlessFloor({ air, sunY, sunlight, albedo: groundAlbedo(), parent, moon }, tune, out)
  sky.r += out.sky[0]; sky.g += out.sky[1]; sky.b += out.sky[2]
  skyGround.r += out.ground[0]; skyGround.g += out.ground[1]; skyGround.b += out.ground[2]
}

const stamp = [Number.NaN, Number.NaN, Number.NaN, Number.NaN]
/** True once after any floor setting changes, so the terminator's cached sky light keys are rebuilt. Allocates nothing. */
export function airlessFloorChanged(): boolean {
  const v0 = airlessFloorOn.value, v1 = airlessStarlight.value, v2 = airlessBounce.value, v3 = airlessPlanetshine.value
  if (v0 === stamp[0] && v1 === stamp[1] && v2 === stamp[2] && v3 === stamp[3]) return false
  stamp[0] = v0; stamp[1] = v1; stamp[2] = v2; stamp[3] = v3
  return true
}

/** Luminance the floor adds at a sun height, for the terminator's sky light keys. */
export function airlessFloorKey(air: number, sunY: number, sunIrradiance: number, moon: number, parent: number): number {
  tune.on = airlessFloorOn.value; tune.starlight = airlessStarlight.value; tune.bounce = airlessBounce.value; tune.planetshine = airlessPlanetshine.value
  if (!(tune.on > 0) || !(air < 0.05)) return 0
  const lit = moon <= 0 ? sunIrradiance : 0
  sunlight[0] = lit; sunlight[1] = lit; sunlight[2] = lit
  airlessFloor({ air, sunY, sunlight, albedo: groundAlbedo(), parent, moon }, tune, out)
  return 0.2126 * out.sky[0] + 0.7152 * out.sky[1] + 0.0722 * out.sky[2]
}
