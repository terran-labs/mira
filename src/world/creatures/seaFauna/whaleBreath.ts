/** Warm breath over cold brine (#1089, #1019): one cloud for a great whale and a narwhal, sized by its height.
 * It leaves the blowhole as a narrow jet, opens to a small cloud, leans on the wind and is gone in two to three
 * seconds. It is white droplets, and it is drawn as the light they send on, added to whatever is behind them: white
 * before the water, hardly to be seen before a bright sky, nothing at night. It takes no light away, so it can never
 * stand dark before a sky and look like smoke (#1019: three tries at a colour did, each before another sky).
 * Each parcel has a birth time in the exhale, so a pause, a camera cut
 * or two clients with different frame rates see the same cloud. */
import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { attribute, mix, sin, smoothstep, uv } from 'three/tsl'
import { horizonColors, luminance, sunlightColor, type HorizonColors, type Vec3 } from '../../sky/skyMath'
import { currentSkyParams, sunIntensity } from '../../sky/skyParams'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { windDrift } from '../../weather/wind'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'

/** Seconds from the start of the exhale until the last of the cloud is gone: a taller one hangs longer. */
export const breathLife = (height: number) => 2 + .08 * height
/** The share of that life in which the blowhole blows. */
export const BREATH_BURST = .28
/** Of the sun's light, how much the droplets send on; of the horizon beside the sun, and of the narrow glow round the
 * sun; and how much of the colour is lost among them. */
const ALBEDO = .92, AROUND = 1.2, GLOW = .1, WHITE = .7
/** A great whale's breath stands ten metres high, before the sky and not before the water. So it is denser, thickest at
 * the blowholes where it leaves the animal, and it is still seen when the sun has gone down. */
const PAIR = .36, ROOT = 1.5, LAST = -.2
/** How far a slow noise eats into the rim of a frayed puff once it is old, and how many times that noise turns over the
 * height of the cloud, in radians. Seen from above, before dark water, whole puffs are balls. The fade
 * at that broken rim widens with age, round the place MID where a puff is half gone: old mist has no hard edge. */
const FRAY = 1.2, GRAIN = 16, MID = .35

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
  /** For each corner its place in the noise, how far the noise eats in there, and how hard the rim still is. */
  private readonly fray?: THREE.BufferAttribute
  private count = 0

  /** `frayed`: puffs that come apart at the rim as they age, for a cloud seen from near and from above. */
  constructor(group: THREE.Group, mobile: boolean, seed: number, frayed = false) {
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
    this.positions = new THREE.BufferAttribute(new Float32Array(n * 12 * 3), 3).setUsage(THREE.StreamDrawUsage)
    this.colors = new THREE.BufferAttribute(new Float32Array(n * 12 * 4), 4).setUsage(THREE.StreamDrawUsage)
    g.setAttribute('position', this.positions)
    g.setAttribute('color', this.colors)
    if (frayed) g.setAttribute('aFray', this.fray = new THREE.BufferAttribute(new Float32Array(n * 12 * 4), 4).setUsage(THREE.StreamDrawUsage))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(corners, 2))
    g.setIndex(faces)
    const material = scenery(new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true, side: THREE.DoubleSide,
    }), mobile)
    material.forceSinglePass = true
    const q = uv().mul(2).sub(1)
    const round: any = q.dot(q) // TSL's arithmetic nodes are dynamically typed.
    let out = round
    if (frayed) {
      // Sines bent by sines: long threads, and no more than four of them a pixel. The middle of a puff stays whole.
      const at: any = attribute('aFray', 'vec4')
      const noise = sin(at.x.add(sin(at.y.mul(1.7)).mul(1.6))).mul(sin(at.y.mul(1.3).add(sin(at.x.mul(1.9)).mul(1.6))))
      out = round.mul(noise.add(1).mul(at.z).add(1))
      // Flatter round MID, and still nothing at the puff's own circle.
      out = mix(round.mul(round).mul(1 - MID).add(MID), out, at.w)
    }
    const edge = smoothstep(0, 1, out).oneMinus()
    material.opacityNode = edge.mul(edge)
    softenParticle(material, .32)
    const mesh = this.mesh = new THREE.Mesh(g, material)
    mesh.name = 'Whale breath'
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
    const air = currentSkyParams(), { side: beside, mean } = horizonColors(sun, air, this.sky), body = this.body
    for (let i = 0; i < 3; i++) body[i] = AROUND * beside[i] + GLOW * mean[i]
    const grey = WHITE * luminance(body)
    for (let i = 0; i < 3; i++) body[i] = grey + (1 - WHITE) * body[i]
    const direct = sunlightColor(sun, air, this.direct)
    const range = Math.max(.01, vent.distanceTo(eye))
    const toward = ((vent.x - eye.x) * sun[0] + (vent.y - eye.y) * sun[1] + (vent.z - eye.z) * sun[2]) / range
    // Droplets send most of the light on ahead: the edge burns when the sun is behind the cloud.
    const behind = Math.max(0, toward), glow = sunIntensity.value / Math.PI * ALBEDO * (1 + .5 * behind ** 4)
    const day = smooth(sun[1], vents === 2 ? LAST : -.16, .05)
    const density = strength * (.06 + .94 * day) * (vents === 2 ? PAIR : .08) * 48 / this.parcels.length
    // The noise belongs to the cloud, so neighbours fray together. It opens with the cloud and sinks slowly through it.
    const grain = GRAIN / (height * (.5 + .7 * seconds / life)), shift = 5 * this.count / this.parcels.length, along = side.x * right.x + side.z * right.z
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
      const root = vents === 2 ? 1 + ROOT * (1 - p.reach) ** 2 : 1
      const opacity = Math.min(1, density * root * smooth(t, 0, .04 * life) * (1 - smooth(age, .15 + .25 * p.reach, .62 + .38 * p.reach)))
      const wide = open + r
      for (let j = 0; j < 4; j++) {
        const sx = j === 1 || j === 2 ? 1 : -1, sy = j < 2 ? -1 : 1
        const v = this.count * 4 + j
        // How far this corner is out of the cloud on the sun's side: the rest is in the cloud's own shade. With the
        // sun behind the cloud only its thin rim lets the light through.
        const out = ((px + sx * r * right.x) * sun[0] + (pz + sx * r * right.z) * sun[2]) / wide
          + ((rise + sy * tall) / height * 1.6 - .8) * sun[1]
        const rim = Math.abs(px * right.x + pz * right.z + sx * r) / wide
        const lit = smooth(out, 0, 1.1) * (1 - behind) + smooth(rim, .6, 1.1) * behind
        this.positions.setXYZ(v, x + sx * r * right.x, vent.y + Math.max(.01, rise + sy * tall), z + sx * r * right.z)
        for (let i = 0; i < 3; i++) this.colors.setComponent(v, i, body[i] + lit * glow * direct[i])
        this.colors.setW(v, opacity)
        this.fray?.setXYZW(v, shift + grain * (offset * along + px * right.x + pz * right.z + sx * r), grain * (rise + sy * tall) + seconds, FRAY * (.25 + .75 * age), 1 - age)
      }
      this.count++
    }
  }

  draw() {
    if (!this.count) return
    this.mesh.visible = true
    this.mesh.geometry.setDrawRange(0, this.count * 6)
    // Only the clouds drawn this frame are sent to the graphics card.
    for (const a of [this.positions, this.colors, this.fray]) if (a) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, this.count * 4 * a.itemSize)
      a.needsUpdate = true
    }
  }

  dispose() {
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
