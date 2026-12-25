/** Warm breath over cold brine (#1089, #1019): one cloud for a great whale and a narwhal, sized by its height.
 * It leaves the blowhole as a narrow jet, opens to a small cloud, leans on the wind and is gone in two to three
 * seconds. Its light is the sky's own: the body takes the mean of the sky above and the darker sea below it, and
 * the side toward the sun takes the sun. So it stands grey with a bright edge on a white sky, and pale on dark
 * water, with nothing switched.
 * Each parcel has a birth time in the exhale, so a pause, a camera cut
 * or two clients with different frame rates see the same cloud. */
import * as THREE from 'three/webgpu'
import { smoothstep, uv } from 'three/tsl'
import { horizonColors, sunlightColor, type HorizonColors, type Vec3 } from '../../sky/skyMath'
import { currentSkyParams, sunIntensity } from '../../sky/skyParams'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { windDrift } from '../../weather/wind'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'

/** Seconds from the start of the exhale until the last of the cloud is gone: a taller one hangs longer. */
export const breathLife = (height: number) => 2 + .08 * height
/** The share of that life in which the blowhole blows. */
export const BREATH_BURST = .28
/** Of the light round the droplets, how much they send on; and how bright the sea below is beside the sky. */
const ALBEDO = .92, SEA_LIGHT = .12

export class WhaleBreath {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  private readonly positions: THREE.BufferAttribute
  private readonly colors: THREE.BufferAttribute
  private readonly parcels: { side: number; born: number; reach: number; angle: number; spread: number; size: number }[]
  private readonly right = new THREE.Vector3()
  private readonly across = new THREE.Vector3()
  private readonly wind = new THREE.Vector3()
  private readonly sky: HorizonColors = { toward: [0, 0, 0], away: [0, 0, 0], side: [0, 0, 0], mean: [0, 0, 0], zenith: [0, 0, 0] }
  private readonly direct: Vec3 = [0, 0, 0]
  private count = 0

  constructor(group: THREE.Group, mobile: boolean, seed: number) {
    const random = randomStream(seed), n = mobile ? 32 : 48
    this.parcels = Array.from({ length: n }, (_, i) => ({
      side: i % 2 ? 1 : -1, born: (i + random()) / n, reach: .08 + .92 * ((i * .618034 + .3 * random()) % 1) ** .75,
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
    const air = currentSkyParams(), { mean, zenith } = horizonColors(sun, air, this.sky)
    const direct = sunlightColor(sun, air, this.direct)
    const range = Math.max(.01, vent.distanceTo(eye))
    const toward = ((vent.x - eye.x) * sun[0] + (vent.y - eye.y) * sun[1] + (vent.z - eye.z) * sun[2]) / range
    // Droplets send most of the light on ahead: the edge burns when the sun is behind the cloud.
    const behind = Math.max(0, toward), glow = sunIntensity.value / Math.PI * ALBEDO * (.62 + .9 * behind ** 4)
    const density = strength * (.06 + .94 * smooth(sun[1], -.16, .05)) * .26 * 48 / this.parcels.length
    for (const p of this.parcels) {
      const t = seconds - p.born * burst
      if (t <= 0 || t >= stay) continue
      const age = t / stay, up = p.reach * (1 - Math.exp(-t / (.13 * life)))
      // Narrow at the hole, a small cloud above; the lowest of it goes first.
      const open = height * (.012 + .13 * up ** 1.4 + .06 * age), spread = open * p.spread
      const r = height * (.03 + .16 * up + .1 * age) * p.size, tall = r * (1 + 1.3 * Math.exp(-t / (.1 * life)))
      const lift = height * (.82 * up - .05 * age * age)
      const offset = vents === 1 ? 0 : p.side * height * (.022 + .22 * up)
      const blown = t - .3 * life * (1 - Math.exp(-t / (.3 * life))), late = (p.born - .5) * burst
      const px = Math.cos(p.angle) * spread, pz = Math.sin(p.angle) * spread
      const x = vent.x + side.x * offset + px + wind.x * blown + (glide ? glide.x * late : 0)
      const z = vent.z + side.z * offset + pz + wind.z * blown + (glide ? glide.z * late : 0)
      const opacity = Math.min(1, density * smooth(t, 0, .04 * life) * (1 - smooth(age, .1 + .3 * p.reach, .55 + .45 * p.reach)))
      const wide = open + r
      for (let j = 0; j < 4; j++) {
        const sx = j === 1 || j === 2 ? 1 : -1, sy = j < 2 ? -1 : 1
        const v = this.count * 4 + j
        // How far this corner is out of the cloud on the sun's side: the rest is in the cloud's own shade. With the
        // sun behind the cloud only its thin rim lets the light through.
        const out = ((px + sx * r * right.x) * sun[0] + (pz + sx * r * right.z) * sun[2]) / wide
          + ((lift + sy * tall) / height * 1.6 - .8) * sun[1]
        const rim = Math.abs(px * right.x + pz * right.z + sx * r) / wide
        const lit = smooth(out, 0, 1.1) * (1 - behind) + smooth(rim, .6, 1.1) * behind, dim = .55 + .45 * lit
        this.positions.setXYZ(v, x + sx * r * right.x, vent.y + Math.max(.01, lift + sy * tall), z + sx * r * right.z)
        this.colors.setXYZW(v, dim * this.shade(0, mean, zenith) + lit * glow * direct[0], dim * this.shade(1, mean, zenith) + lit * glow * direct[1],
          dim * this.shade(2, mean, zenith) + lit * glow * direct[2], opacity)
      }
      this.count++
    }
  }

  /** The light from all round, in the middle of the cloud: half of it sky, half of it sea. */
  private shade(i: 0 | 1 | 2, mean: Vec3, zenith: Vec3) {
    return ALBEDO * .25 * (mean[i] + zenith[i]) * (1 + SEA_LIGHT)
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
