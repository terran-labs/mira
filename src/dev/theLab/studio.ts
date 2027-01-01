/**
 * The studio every exhibit stands in: a mid grey backdrop, a little cool and darker towards its edges, and a floor
 * that runs out into it. White fur and a pale suit are read by their outline, which a beige room swallowed, and a dark
 * coat still stands out from it. The same for everybody, so that two exhibits can be compared.
 */
import * as THREE from 'three/webgpu'
import { float, fract, interleavedGradientNoise, mix, positionLocal, renderGroup, screenCoordinate, screenUV, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'

/** As light, before the film curve: on the screen they are #70777e and #41474d by day, #1d272f and #080c10 by night. */
const DAY = [new THREE.Vector3(.144, .161, .179), new THREE.Vector3(.068, .077, .087)], NIGHT = [new THREE.Vector3(.027, .038, .048), new THREE.Vector3(.0095, .0132, .0164)]

/** Whether the exhibit being drawn is seen at night, and whether by no light but its own, set before each one is. */
export const studioNight = { value: false }, studioUnlit = { value: false }
const night = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number(studioNight.value))
const unlit = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number(studioUnlit.value))

const out = screenUV.sub(vec2(.5, .47)).length()
// Less than one step of the screen's own, so that so slow a fall shows no rings.
const grain = interleavedGradientNoise(screenCoordinate).sub(.5).mul(.012).add(1)
const [middle, edge] = [0, 1].map(i => mix(vec3(DAY[i]), vec3(NIGHT[i]), night))
export const backdrop = mix(middle, edge, smoothstep(.1, .72, out)).mul(grain)

/** The backdrop's middle as one colour, for the haze far off. */
export const haze = (dark: boolean, to: THREE.Color) => { const { x, y, z } = (dark ? NIGHT : DAY)[0]; return to.setRGB(x, y, z) }

/**
 * A floor round the origin of its mesh, `reach` metres each way: a shade darker than a pale animal in the lamps, it takes
 * shadows, and from half its reach it turns into the backdrop, so it has no rim. `grid` draws a line every half metre,
 * by the mesh's own `uv`.
 */
export function studioFloor(reach: number, grid = false): THREE.MeshLambertNodeMaterial {
  const material = new THREE.MeshLambertNodeMaterial(), there = smoothstep(.5, 1, positionLocal.xz.length().div(reach)).oneMinus()
  const cell = fract(uv().mul(2)).sub(.5).abs(), line = grid ? smoothstep(.485, .497, cell.x.max(cell.y)).mul(.3) : float(0)
  material.colorNode = vec3(.138, .167, .211).mul(line.oneMinus()).mul(there)
  // With every lamp out it would be a black hole.
  material.emissiveNode = backdrop.mul(there.mul(unlit.mul(.6).oneMinus()).oneMinus())
  material.fog = false
  return material
}

/** The lamps by day, by the moon, and out: the sky all round, the key light from the left, and a weak one from behind. */
export const LAMPS = { day: { sky: 2.15, key: 2.7, rim: 1.6, colour: 0xffedcf }, night: { sky: .5, key: .9, rim: 1.1, colour: 0xa9c4e8 }, out: { sky: 0, key: 0, rim: 0, colour: 0 } }

/**
 * Where the light from behind stands for whoever looks from `yaw`: across the exhibit from them, a little up, and round
 * towards the side the key light leaves dark.
 */
export function behind(yaw: number, key: THREE.Vector3, to: THREE.Vector3): THREE.Vector3 {
  const x = Math.sin(yaw), z = Math.cos(yaw), side = (key.x * z - key.z * x) / Math.hypot(key.x, key.z)
  return to.set(-x - .8 * side * z, .55, -z + .8 * side * x)
}
