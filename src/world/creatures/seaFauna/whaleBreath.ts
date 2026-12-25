/** Warm breath over cold brine (#1089). Both vents feed the same draw.
 * Each parcel has a birth time in the exhale, so a pause, a camera cut
 * or two clients with different frame rates see the same cloud. */
import * as THREE from 'three/webgpu'
import { smoothstep, uv } from 'three/tsl'
import { skyRadiance, sunlightColor, sunE, SKY_SCALE, type Vec3 } from '../../sky/skyMath'
import { currentSkyParams } from '../../sky/skyParams'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'

export class WhaleBreath {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  private readonly positions: THREE.BufferAttribute
  private readonly colors: THREE.BufferAttribute
  private readonly parcels: { side: number; born: number; speed: number; angle: number; spread: number }[]
  private readonly right = new THREE.Vector3()
  private readonly across = new THREE.Vector3()
  private readonly view: Vec3 = [0, 0, 0]
  private readonly sky: Vec3 = [0, 0, 0]
  private readonly direct: Vec3 = [0, 0, 0]
  private count = 0

  constructor(group: THREE.Group, mobile: boolean, seed: number) {
    const random = randomStream(seed), n = mobile ? 32 : 48
    this.parcels = Array.from({ length: n }, (_, i) => ({
      side: i % 2 ? 1 : -1, born: (i + random()) * 1.52 / n,
      speed: 7.5 + random() * 2.2, angle: random() * 2 * Math.PI, spread: .2 + .8 * random(),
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

  /** Call between clear() and draw(), once per animal, up to three.
   * Seconds are relative to peak exhale. A narwhal has a single vent. */
  add(vent: THREE.Vector3, eye: THREE.Vector3, turn: THREE.Quaternion, sun: Vec3,
    seconds: number, open: number, scale: number, vents: 1 | 2 = 2) {
    if (!(open > 0)) return
    const right = this.right.set(eye.z - vent.z, 0, vent.x - eye.x).normalize()
    const side = this.across.set(0, 0, 1).applyQuaternion(turn).setY(0).normalize()
    // Borrow the same graded sky and transmitted sun as a low cloud.
    const v = this.view, air = currentSkyParams()
    const range = Math.max(.01, vent.distanceTo(eye))
    v[0] = (vent.x - eye.x) / range
    v[1] = Math.abs(vent.y - eye.y) / range
    v[2] = (vent.z - eye.z) / range
    const sky = skyRadiance(v, sun, air, this.sky)
    const direct = sunlightColor(sun, air, this.direct)
    const forward = Math.max(0, v[0] * sun[0] + v[1] * sun[1] + v[2] * sun[2])
    const light = sunE(1) * SKY_SCALE * .22 * (.76 + .4 * forward ** 3)
    const density = smooth(open, 0, .55) * (.06 + .94 * smooth(sun[1], -.16, .05))
      * (1 - .68 * smooth(seconds, .06, 1.15)) * 48 / this.parcels.length
    for (const p of this.parcels) {
      const t = seconds + .99 - p.born
      if (t <= 0 || t >= 1.6) continue
      // The paired fans spread immediately, then drift as the drops slow.
      const h = p.speed * t - 4.7 * t * t
      const lift = scale * h, spread = (.03 + .84 * t * t) * p.spread
      const offset = vents === 1 ? 0 : p.side * (.212 + .54 * h)
      const x = vent.x + scale * (side.x * offset + Math.cos(p.angle) * spread + .85 * t * t)
      const z = vent.z + scale * (side.z * offset + Math.sin(p.angle) * spread)
      const r = scale * (.19 + .87 * t + .36 * spread)
      const opacity = density * smooth(t, 0, .035) * (1 - smooth(t, .62, 1.6)) * .103 / (1 + 1.35 * t)
      for (let j = 0; j < 4; j++) {
        const sx = j === 1 || j === 2 ? 1 : -1, sy = j < 2 ? -1 : 1
        const v = this.count * 4 + j
        this.positions.setXYZ(v, x + sx * r * right.x, vent.y + Math.max(.01, lift + sy * r), z + sx * r * right.z)
        this.colors.setXYZW(v, sky[0] + light * direct[0], sky[1] + light * direct[1], sky[2] + light * direct[2], opacity)
      }
      this.count++
    }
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
