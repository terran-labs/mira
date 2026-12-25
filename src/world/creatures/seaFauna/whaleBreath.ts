/** Warm breath over cold brine (#1089). Both vents feed the same draw.
 * Each parcel has a birth time in the exhale, so a pause, a camera cut
 * or two clients with different frame rates see the same cloud. */
import * as THREE from 'three/webgpu'
import { smoothstep, uv } from 'three/tsl'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'

export class WhaleBreath {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  private readonly positions: THREE.BufferAttribute
  private readonly colors: THREE.BufferAttribute
  private readonly parcels: { side: number; born: number; speed: number; angle: number; spread: number }[]
  private readonly right = new THREE.Vector3()
  private readonly across = new THREE.Vector3()
  private count = 0

  constructor(group: THREE.Group, mobile: boolean, seed: number) {
    const random = randomStream(seed), n = mobile ? 32 : 48
    this.parcels = Array.from({ length: n }, (_, i) => ({
      side: i % 2 ? 1 : -1, born: (i + random()) * 1.62 / n,
      speed: 8.9 + random() * 1.2, angle: random() * 2 * Math.PI, spread: .25 + .55 * random(),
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
    material.opacityNode = smoothstep(.01, 1, q.dot(q)).oneMinus()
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

  add(vent: THREE.Vector3, eye: THREE.Vector3, turn: THREE.Quaternion, sun: readonly number[],
    seconds: number, open: number, scale: number) {
    if (!(open > 0)) return
    const right = this.right.set(eye.z - vent.z, 0, vent.x - eye.x).normalize()
    const side = this.across.set(0, 0, 1).applyQuaternion(turn).setY(0).normalize()
    const day = smooth(sun[1], -.12, .32)
    const towards = sun[0] * right.x + sun[2] * right.z
    for (const p of this.parcels) {
      const t = seconds + .97 - p.born
      if (t <= 0 || t >= 1.42) continue
      // The jet loses speed to drag, widens, then hangs briefly in the air.
      const h = p.speed * t - 4.1 * t * t
      const lift = scale * h, spread = (.05 + t * t) * p.spread
      const offset = p.side * (.212 + .085 * h)
      const x = vent.x + scale * (side.x * offset + Math.cos(p.angle) * spread + .45 * t * t)
      const z = vent.z + scale * (side.z * offset + Math.sin(p.angle) * spread)
      const r = scale * (.22 + .55 * t + .29 * spread)
      const opacity = smooth(open, 0, .55) * smooth(t, 0, .06) * (1 - smooth(t, .68, 1.42)) * (.58 - .23 * t)
      for (let j = 0; j < 4; j++) {
        const sx = j === 1 || j === 2 ? 1 : -1, sy = j < 2 ? -1 : 1
        const v = this.count * 4 + j
        this.positions.setXYZ(v, x + sx * r * right.x, vent.y + Math.max(.01, lift + sy * r * 1.4), z + sx * r * right.z)
        // A slate shadow at the foot reads against a pale horizon. Light
        // comes through the thinning, sunward side of each parcel.
        const lit = smooth(.1 * h + .16 * sy + .28 * towards * sx + .09 * Math.sin(p.angle), .13, .73)
        const value = .025 + day * (.13 + lit * .94)
        this.colors.setXYZW(v, value * .83, value * .97, value * 1.1, opacity)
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
