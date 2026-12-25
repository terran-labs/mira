/** Warm breath over cold brine (#1089, #1019): one cloud for a great whale and a narwhal, sized by its height.
 * It leaves the blowhole as a narrow jet, opens to a small cloud, leans on the wind and is gone in two to three
 * seconds. It is white droplets, so its light is that of snow: the body sends on the light of the sky all round it,
 * most of the blue lost among them, warmed by the glow round a low sun, and the side toward the sun takes the sun.
 * So it stands white before the water. Droplets send most light on ahead, so before a sky brighter than itself it
 * shows that sky's own colour, a soft veil and no more. It must never look like smoke: never brown, never dark.
 * Each parcel has a birth time in the exhale, so a pause, a camera cut
 * or two clients with different frame rates see the same cloud. */
import * as THREE from 'three/webgpu'
import { smoothstep, uv } from 'three/tsl'
import { autoExposure, horizonColors, luminance, skyRadiance, sunlightColor, type HorizonColors, type Vec3 } from '../../sky/skyMath'
import { currentSkyParams, skyAutoExposure, skyExposure, sunIntensity } from '../../sky/skyParams'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { windDrift } from '../../weather/wind'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'

/** Seconds from the start of the exhale until the last of the cloud is gone: a taller one hangs longer. */
export const breathLife = (height: number) => 2 + .08 * height
/** The share of that life in which the blowhole blows. */
export const BREATH_BURST = .28
/** Of the sun's light, how much the droplets send on; of the horizon beside the sun, and of the narrow glow round the
 * sun; how much of the sky's blue is lost among them; and what the shaded middle of the cloud keeps of it all. */
const ALBEDO = .92, AROUND = 1.2, GLOW = .15, WHITE = .7, CORE = .9
/** While the sun is up the cloud is never dimmer than this, exposed: .83 of the screen, a pale rose at sunset. Dimmer, the
 * same warm light turns brown: the Tropic's sunset throws a fifth of the Glacial one's glow. */
const LEAST = 1.4
/** What the veil keeps of the sky right behind it, in its shade and at its edge toward the sun. */
const VEIL = .93, VEIL_EDGE = 1.05

export class WhaleBreath {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  private readonly positions: THREE.BufferAttribute
  private readonly colors: THREE.BufferAttribute
  private readonly parcels: { side: number; born: number; reach: number; angle: number; spread: number; size: number }[]
  private readonly right = new THREE.Vector3()
  private readonly across = new THREE.Vector3()
  private readonly wind = new THREE.Vector3()
  private readonly sky: HorizonColors = { toward: [0, 0, 0], away: [0, 0, 0], side: [0, 0, 0], mean: [0, 0, 0], zenith: [0, 0, 0] }
  private readonly body: Vec3 = [0, 0, 0]
  private readonly direct: Vec3 = [0, 0, 0]
  private readonly ray: Vec3 = [0, 0, 0]
  private readonly low: Vec3 = [0, 0, 0]
  private readonly high: Vec3 = [0, 0, 0]
  private count = 0

  constructor(group: THREE.Group, mobile: boolean, seed: number) {
    const random = randomStream(seed), n = mobile ? 32 : 48
    this.parcels = Array.from({ length: n }, (_, i) => ({
      side: i % 2 ? 1 : -1, born: (i + random()) / n, reach: .04 + .96 * ((i * .618034 + .3 * random()) % 1),
      angle: random() * 2 * Math.PI, spread: Math.sqrt(random()), size: .8 + .4 * random(),
    }))
    const g = new THREE.BufferGeometry()
    const corners = [], faces = []
    for (let i = 0; i < n * 3; i++) {
      const k = i * 4
      corners.push(0, 0, 1, 0, 1, 1, 0, 1)
      faces.push(k, k + 1, k + 2, k, k + 2, k + 3)
    }
    this.positions = new THREE.BufferAttribute(new Float32Array(n * 12 * 3), 3).setUsage(THREE.DynamicDrawUsage)
    this.colors = new THREE.BufferAttribute(new Float32Array(n * 12 * 4), 4).setUsage(THREE.DynamicDrawUsage)
    g.setAttribute('position', this.positions)
    g.setAttribute('color', this.colors)
    g.setAttribute('uv', new THREE.Float32BufferAttribute(corners, 2))
    g.setIndex(faces)
    const material = scenery(new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, vertexColors: true, side: THREE.DoubleSide,
    }), mobile)
    material.forceSinglePass = true
    const q = uv().mul(2).sub(1)
    const edge = smoothstep(0, 1, q.dot(q)).oneMinus()
    material.opacityNode = edge.mul(edge)
    const mesh = this.mesh = new THREE.Mesh(g, material)
    mesh.name = 'Great whale breath'
    mesh.visible = mesh.frustumCulled = false
    mesh.renderOrder = 3
    registerAcrossWater(mesh, 'above')
    group.add(mesh)
  }

  clear() {
    this.count = 0
    this.mesh.visible = false
  }

  /** Call between clear() and draw(), once per animal, up to three, for as long as `breathLife(height)` after the
   * exhale begins at `seconds` 0, also when the blowhole has closed again.
   * `vent` is where the breath left the animal, half way through the exhale, and `glide` how fast the blowhole
   * moved then, in metres a second: the cloud stays where it was breathed. `height` is all there is to its size,
   * in metres. `strength` is 0 to 1. A narwhal has a single vent. */
  add(vent: THREE.Vector3, eye: THREE.Vector3, turn: THREE.Quaternion, sun: Vec3,
    seconds: number, strength: number, height: number, vents: 1 | 2 = 2, glide?: THREE.Vector3) {
    const life = breathLife(height), burst = BREATH_BURST * life, stay = life - burst
    if (!(strength > 0) || !(seconds > 0) || seconds >= life || this.count + this.parcels.length > this.positions.count / 4) return
    const right = this.right.set(eye.z - vent.z, 0, vent.x - eye.x).normalize()
    const side = this.across.set(0, 0, 1).applyQuaternion(turn).setY(0).normalize()
    // Near the water the wind is a share of the wind aloft.
    const wind = windDrift(vent.x, vent.y, vent.z, this.wind).multiplyScalar(height / (height + 6))
    const air = currentSkyParams(), { side: beside, mean, zenith } = horizonColors(sun, air, this.sky), grey = WHITE * luminance(beside)
    const body = this.body
    for (let i = 0; i < 3; i++) body[i] = AROUND * (grey + (1 - WHITE) * beside[i]) + GLOW * mean[i]
    const exposure = skyExposure.value * autoExposure(.5 * (luminance(zenith) + luminance(beside)), skyAutoExposure.value)
    const lift = Math.max(0, LEAST / exposure - luminance(body)) * smooth(sun[1], -.05, .02) / Math.max(1e-6, luminance(mean))
    for (let i = 0; i < 3; i++) body[i] += lift * mean[i]
    const bright = luminance(body)
    for (let i = 0; i < 3; i++) body[i] = .5 * (body[i] + bright)
    const direct = sunlightColor(sun, air, this.direct)
    const range = Math.max(.01, vent.distanceTo(eye))
    const toward = ((vent.x - eye.x) * sun[0] + (vent.y - eye.y) * sun[1] + (vent.z - eye.z) * sun[2]) / range
    // The sky right behind the cloud, just over the horizon and at the cloud's top.
    const top = Math.max(.06, (vent.y + height - eye.y) / range), { low, high } = this
    this.skyBehind(vent, eye, .02, sun, low)
    this.skyBehind(vent, eye, top, sun, high)
    // Droplets send most of the light on ahead: the edge burns when the sun is behind the cloud.
    const behind = Math.max(0, toward), glow = sunIntensity.value / Math.PI * ALBEDO * (1 + .5 * behind ** 4)
    const density = strength * (.06 + .94 * smooth(sun[1], -.16, .05)) * (vents === 2 ? .36 : .26) * 48 / this.parcels.length
    for (const p of this.parcels) {
      const t = seconds - p.born * burst
      if (t <= 0 || t >= stay) continue
      const age = t / stay, up = p.reach * (1 - Math.exp(-t / (.13 * life)))
      // Narrow at the hole, a small cloud above; the lowest of it goes first.
      const open = height * (.03 + .115 * up ** 1.4 + .06 * age), spread = open * p.spread
      const r = height * (.045 + .145 * up + .1 * age) * p.size, tall = r * (1 + 1.3 * Math.exp(-t / (.1 * life)))
      const rise = height * (.82 * up - .05 * age * age)
      const offset = vents === 1 ? 0 : p.side * height * (.022 + .22 * up)
      const blown = t - .3 * life * (1 - Math.exp(-t / (.3 * life))), late = (p.born - .5) * burst
      const px = Math.cos(p.angle) * spread, pz = Math.sin(p.angle) * spread
      const x = vent.x + side.x * offset + px + wind.x * blown + (glide ? glide.x * late : 0)
      const z = vent.z + side.z * offset + pz + wind.z * blown + (glide ? glide.z * late : 0)
      const opacity = Math.min(1, density * smooth(t, 0, .04 * life) * (1 - smooth(age, .15 + .25 * p.reach, .62 + .38 * p.reach)))
      const wide = open + r
      for (let j = 0; j < 4; j++) {
        const sx = j === 1 || j === 2 ? 1 : -1, sy = j < 2 ? -1 : 1
        const v = this.count * 4 + j
        // How far this corner is out of the cloud on the sun's side: the rest is in the cloud's own shade. With the
        // sun behind the cloud only its thin rim lets the light through.
        const out = ((px + sx * r * right.x) * sun[0] + (pz + sx * r * right.z) * sun[2]) / wide
          + ((rise + sy * tall) / height * 1.6 - .8) * sun[1]
        const rim = Math.abs(px * right.x + pz * right.z + sx * r) / wide
        const lit = smooth(out, 0, 1.1) * (1 - behind) + smooth(rim, .6, 1.1) * behind, dim = CORE + (1 - CORE) * lit
        const y = vent.y + Math.max(.01, rise + sy * tall), over = (y - eye.y) / range, up01 = Math.min(1, Math.max(0, (over - .02) / (top - .02)))
        const skyLight = luminance(low) + (luminance(high) - luminance(low)) * up01
        // Before the water it is its own white; before a sky brighter than that it is a veil in the sky's colour.
        const veil = smooth(over, -.015, .015) * smooth(skyLight / bright, .7, 1.1), keep = VEIL + (VEIL_EDGE - VEIL) * lit
        this.positions.setXYZ(v, x + sx * r * right.x, y, z + sx * r * right.z)
        for (let i = 0; i < 3; i++) {
          const own = dim * body[i] + lit * glow * direct[i]
          this.colors.setComponent(v, i, own + (keep * (low[i] + (high[i] - low[i]) * up01) - own) * veil)
        }
        this.colors.setW(v, opacity)
      }
      this.count++
    }
  }

  /** The sky behind the vent as seen from the eye, that high over the horizon. */
  private skyBehind(vent: THREE.Vector3, eye: THREE.Vector3, up: number, sun: Vec3, out: Vec3) {
    const x = vent.x - eye.x, z = vent.z - eye.z, flat = Math.max(.01, Math.hypot(x, z)), n = 1 / Math.hypot(1, up)
    this.ray[0] = x / flat * n; this.ray[1] = up * n; this.ray[2] = z / flat * n
    skyRadiance(this.ray, sun, currentSkyParams(), out)
  }

  draw() {
    if (!this.count) return
    this.mesh.visible = true
    this.mesh.geometry.setDrawRange(0, this.count * 6)
    this.positions.needsUpdate = this.colors.needsUpdate = true
  }

  dispose() {
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
