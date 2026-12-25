/** Night marks in the whale's rest frame, in metres. The same coat and
 * seed serve all three shapes. The half of the map on the hands
 * uses distance out from the spine instead of height up the flank. */
import * as THREE from 'three/webgpu'
import { positionGeometry, select, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import { tropicWhaleGlow } from '../../../../../shared/faunaParams'
import { skipInNormalsPrePass } from '../../../../core/prePassSkip'
import { deferTextureDispose } from '../../../../core/textureLifecycle'
import { randomStream, smooth } from '../../worldFauna/sculpt'
import { strokePhase } from '../swimBody'

export type WhalePattern = 'arcs' | 'stars'
const width = 1024, half = 128
const flank = 3.5, hand = 5.2, shoulder = 3.4, lower = 1.65
const { min, max, exp, sin, cos, PI } = Math

export function whaleMask(seed: number, pattern: WhalePattern) {
  const pixels = new Uint8Array(width * half * 2)
  const random = randomStream(seed)
  const vary = (amount: number) => (random() * 2 - 1) * amount

  // Draw only within each mark's halo. Leave a dark margin on both
  // sides of the join so the mip levels cannot light the shoulder.
  function dab(x: number, y: number, radius: number, value: number, fin = false) {
    const sx = width / 28, sy = half / (fin ? hand : flank)
    const u = (x + 14) * sx - .5
    const v = (fin ? (y - shoulder) : y + lower) * sy - .5
    const rx = radius * sx, ry = radius * sy
    for (let j = max(2, Math.ceil(v - 5 * ry)); j <= min(half - 3, v + 5 * ry); j++) {
      const dy = ((j - v) / ry) ** 2
      for (let i = max(1, Math.ceil(u - 5 * rx)); i <= min(width - 2, u + 5 * rx); i++) {
        const d = dy + ((i - u) / rx) ** 2
        const light = .84 * exp(-d) + .13 * exp(-.24 * d) + .03 * exp(-.09 * d)
        const index = (j + (fin ? half : 0)) * width + i
        pixels[index] = max(pixels[index], Math.round(255 * light * value))
      }
    }
  }

  if (pattern === 'stars') {
    // One bright star in each group, fainter companions, and
    // stretches of dark water between them. Leave the eye in shadow.
    function group(x: number, y: number, step: number, slope: number, count: number, size: number, scatter: number, fin = false) {
      const main = 1 + Math.floor(random() * (count - 2))
      for (let i = 0; i < count; i++) {
        const a = x - step * (i + vary(.38))
        const b = y + i * slope + vary(scatter)
        const weight = i === main ? 1 : .18 + .53 * random() ** 2
        dab(a, b, size * (.29 + .71 * weight), weight, fin)
        if (i === main && x >= -9) dab(a + .17, b + .23, size * .34, .23, fin)
      }
    }
    group(11.58, .57, .32, .085, 6, .071, .26)
    group(8.84, .54, .27, -.11, 4, .06, .25)
    group(6.3, .7, .34, -.058, 6, .112, .46)
    group(2.3, -.33, .39, .1, 8, .113, .46)
    group(-4, .55, .38, -.088, 6, .093, .28)
    group(-9.41, .21, .32, -.04, 4, .056, .1)
    group(4.82, 4.55, .31, .25, 5, .096, .12, true)
    group(1.22, 6.94, .31, .18, 4, .071, .12, true)
  } else {
    function arc(x: number, end: number, y: (x: number) => number, size: number, strength: number, fin = false) {
      const shift = vary(.075), bend = vary(.105)
      const steps = Math.ceil((end - x) * width / 14)
      for (let i = 1; i < steps; i++) {
        const t = i / steps, u = x + t * (end - x), f = sin(t * PI)
        dab(u, y(u) + shift + bend * f, .014 + size * f, strength * Math.sqrt(f), fin)
      }
    }
    const brow = (x: number) => .64 + .29 * sin((x - 9.9) * 1.35) - .1 * (x - 10)
    arc(9.59, 11.95, brow, .044, .64)
    arc(10.46, 11.31, x => brow(x) + .23, .019, .37)
    arc(7.08, 9.36, x => .21 + (9.4 - x) * .47 - .082 * (9.4 - x) ** 2, .046, .73)
    arc(2.27, 6.25, x => .41 - .28 * cos(.83 * (x - 4)), .067, 1)
    arc(3.21, 5.27, x => .05 - .2 * cos(.8 * (x - 4)), .021, .54)
    arc(-4.77, .8, x => .23 + .235 * cos(.76 * (x + 3.9)), .056, 1)
    arc(-10.82, -7.16, x => .14 + .038 * (x + 10.82), .034, .64)
    arc(3.1, 5.9, x => 4.91 + (4.36 - x) * .8, .078, .8, true)
    arc(.48, 1.84, x => 7.3 + (1.33 - x) * .68, .066, .59, true)
  }

  const mask = new THREE.DataTexture(pixels, width, 2 * half, THREE.RedFormat)
  mask.magFilter = THREE.LinearFilter
  mask.minFilter = THREE.LinearMipmapLinearFilter
  mask.generateMipmaps = true
  mask.needsUpdate = true
  return mask
}

// Same dusk interval as the reef lights. The stand supplies its sky
// directly because the rising whale looks out of the water.
export function whaleIntensity(seconds: number, daylight: number, offset: number) {
  const tide = .85 + .15 * cos(strokePhase(seconds, 1 / 16, offset))
  return tropicWhaleGlow.value * (1 - smooth(daylight, .08, .65)) * tide
}

/** Attach once to the whale's own coat, before building its batch. */
export function whaleLight(coat: THREE.MeshStandardNodeMaterial, seed: number, pattern: WhalePattern) {
  const mask = whaleMask(seed, pattern)
  coat.addEventListener('dispose', () => deferTextureDispose(mask))
  const p = positionGeometry, z = p.z.abs()
  const v = select(z.greaterThan(shoulder),
    z.sub(shoulder).div(2 * hand).add(.5),
    p.y.add(lower).div(2 * flank).clamp(0, .5))
  const ink = texture(mask, vec2(p.x.add(14).div(28), v)).r
  // Rigid eye and vent vertices are in their own local frame, close to z=0.
  const light = uniform(new THREE.Color(0))
  coat.emissiveNode = skipInNormalsPrePass(light.mul(ink).mul(smoothstep(.33, .43, z)), vec3(0))
  const tint = pattern === 'stars' ? new THREE.Color(1, .75, .37) : new THREE.Color(.23, .94, 1)
  const offset = randomStream(Math.imul(seed, 0x779b43))()
  return (seconds: number, daylight: number) => {
    light.value.copy(tint).multiplyScalar(whaleIntensity(seconds, daylight, offset))
  }
}
