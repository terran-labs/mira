import * as T from 'three/webgpu'
import { faceDirection, vec3 } from 'three/tsl'
import { reyCapeDrape, reyClothValue } from './params'
import { retire } from '../../core/retire'
import type { ReyPoseInput, ReyRig } from './ReyRig'
import type { ReyStopMotion } from './footGait'
import { tailSurface } from './tail'

const LINEN = '#eee0c8'
const SKIN = '#f2982c'
const LINING = .42

export function capeColor(body: string): T.Color {
  return new T.Color(body).multiply(new T.Color(0x794334)).multiplyScalar(reyClothValue.value)
}
// Tuck the open ends inside the ceramic neck ring, above the moving socket.
const COLLAR = { y: .465, z: .005, radiusX: .106, radiusZ: .102, halfArc: 2.13 }
// Spend the rows on the turn over the arm. A long triangle across that
// curve can slice through the sleeve even when each corner is clear.
const DETAIL = [
  { width: 26, shoulder: 8, drop: 9, rings: 11, sides: 10, sleeveRadius: .098 },
  { width: 12, shoulder: 6, drop: 3, rings: 6, sides: 6, sleeveRadius: .106 },
] as const

// Only the broad upper half of the sleeve can lift the yoke. Work in the
// same waist coordinates as the cloth, before the chest rotates into place.
function upperSleeve(axis: T.Line3, { clavicle, shoulder, elbow }: ReyRig['leftArm']) {
  axis.start.copy(shoulder.position).applyQuaternion(clavicle.quaternion).add(clavicle.position)
  axis.start.y += .30
  axis.end.copy(elbow.position).setLength(.14).applyQuaternion(shoulder.quaternion)
    .applyQuaternion(clavicle.quaternion).add(axis.start)
}

const { clamp, lerp, smoothstep } = T.MathUtils
const dropProgress = (row: number, drop: number) => row === drop ? 1 : .974 * row / (drop - 1)
const CAPE_FOLDS = DETAIL.map(({ width, shoulder, drop }) => {
  const columns = width + 1
  const depth = new Float32Array(columns * (shoulder + drop + 1))
  const shade = new Float32Array(depth.length)
  const hemRise = new Float32Array(depth.length)
  const waveSin = new Float32Array(depth.length)
  const waveCos = new Float32Array(depth.length)
  for (let row = 0; row <= shoulder + drop; row++) {
    const down = dropProgress(Math.max(0, row - shoulder), drop)
    const yoke = Math.min(1, row / shoulder)
    // Shade the pinched folds as they cross the yoke, then let them open into the drop.
    const gather = smoothstep(yoke, 0, .72) * (1 - smoothstep(down, 0, .34))
    const opening = 1 / (1 + .56 * down)
    for (let col = 0; col <= width; col++) {
      const u = 2 * col / width - 1
      const i = row * columns + col
      // Uneven channels open farther apart as the cloth falls. Both LODs sample this profile.
      const ridge = Math.sin(u * (9.2 + 2.1 * u) * opening + .48 + 1.18 * down)
      const fold = ridge * (.68 + .32 * Math.abs(ridge))
      depth[i] = fold * (.034 + .031 * smoothstep(down, 0, .7))
      const valley = .5 - .5 * fold
      const trough = valley * valley
      shade[i] = 1 - .14 * (1 - yoke) - trough * (.25 + .24 * gather * (.55 + .45 * valley))
      // Shorten the outer corners and lift the binding where the folds draw it up.
      hemRise[i] = down * down * down * (.014 + .052 * u * u + .038 * valley * valley + .012 * u)
      const wavePhase = -5.6 * down + u * (3.1 + u * u)
      waveSin[i] = Math.sin(wavePhase)
      waveCos[i] = Math.cos(wavePhase)
    }
  }
  return { depth, shade, hemRise, waveSin, waveCos }
})
const bounded = (value: number, lo: number, hi: number) => clamp(Number.isFinite(value) ? value : 0, lo, hi)
const TAILS = DETAIL.map(({ rings, sides }) => tailSurface(rings, sides))
const cubic = (a: number, b: number, c: number, d: number, t: number) => {
  const s = 1 - t
  return s * s * (s * a + 3 * t * b) + t * t * (3 * s * c + t * d)
}

/**
 * One indexed mesh combines a continuous, open-front cape and a closed tapered tail.
 * Mount under rig.object and update after ReyRig has posed its pelvis and torso.
 */
export class ReyDrape {
  readonly object: T.Mesh<T.BufferGeometry, T.MeshStandardNodeMaterial>
  private readonly detail: (typeof DETAIL)[number]
  private readonly capeFolds: (typeof CAPE_FOLDS)[number]
  private readonly position: T.BufferAttribute
  private readonly color: T.BufferAttribute
  private readonly tailStart: number
  private readonly material: T.MeshStandardNodeMaterial
  private readonly pelvisMatrix = new T.Matrix4()
  private readonly tailMatrix = new T.Matrix4()
  private readonly torsoMatrix = new T.Matrix4()
  private readonly gravity = new T.Vector3()
  private readonly orientation = new T.Quaternion()
  private readonly point = new T.Vector3()
  private readonly leftSleeve = new T.Line3()
  private readonly rightSleeve = new T.Line3()
  private readonly contact = new T.Vector3()
  private readonly restTail: T.Vector3[]
  private phase = 0
  private lift = 0
  private drift = 0
  private clearance = 0
  private tow = 0

  constructor(private readonly rig: Pick<ReyRig, 'object' | 'pelvis' | 'torso' | 'chest' | 'back' | 'tail' | 'leftArm' | 'rightArm'>, level: 0 | 1) {
    this.detail = DETAIL[level]
    this.restTail = TAILS[level]
    this.capeFolds = CAPE_FOLDS[level]
    const { width, shoulder, drop, rings, sides } = this.detail
    this.tailStart = (width + 1) * (shoulder + drop + 1)
    const tip = this.tailStart + rings * sides
    const indices: number[] = []
    for (let row = 0; row < shoulder + drop; row++) {
      for (let col = 0; col < width; col++) {
        const a = row * (width + 1) + col
        const b = a + width + 1
        indices.push(a, b, a + 1, a + 1, b, b + 1)
      }
    }
    for (let ring = 0; ring < rings; ring++) {
      for (let side = 0; side < sides; side++) {
        const a = this.tailStart + ring * sides + side
        const b = this.tailStart + ring * sides + (side + 1) % sides
        if (ring === rings - 1) indices.push(a, b, tip)
        else indices.push(a, b, a + sides, b, b + sides, a + sides)
      }
    }
    for (let side = 1; side < sides - 1; side++) {
      indices.push(this.tailStart, this.tailStart + side + 1, this.tailStart + side)
    }
    // Position and normals change once per pose. Colors change only on palette edits.
    // Keep versioned uploads so all shadow passes reuse the same data.
    this.position = new T.BufferAttribute(new Float32Array((tip + 1) * 3), 3)
    this.color = new T.BufferAttribute(new Float32Array((tip + 1) * 3), 3)
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', this.position)
    geometry.setAttribute('color', this.color)
    geometry.setAttribute('normal', new T.BufferAttribute(new Float32Array((tip + 1) * 3), 3))
    geometry.setIndex(indices)
    // Bounds cover the permitted rig poses and maximum billow without scanning the mesh every frame.
    geometry.boundingSphere = new T.Sphere(new T.Vector3(), 1.7)
    this.material = new T.MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.87,
      side: T.DoubleSide,
      forceSinglePass: true,
    })
    // Only the cloth exposes its inner faces. The closed tail shares this draw.
    this.material.colorNode = vec3(faceDirection.greaterThan(0).select(1, LINING))
    this.material.userData.lining = LINING
    this.material.userData.showroom = 'trim'
    this.material.userData.noScales = true
    this.object = new T.Mesh(geometry, this.material)
    this.object.name = 'rey-drape'
    this.object.castShadow = true
    this.object.receiveShadow = true
    this.setColors(LINEN, SKIN)
    this.update({
      dt: 0, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
      grounded: true, steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
    })
  }

  setColors(body: string, accent: string, trim?: string): void {
    const linen = capeColor(body)
    const binding = linen.clone().lerp(new T.Color(trim ?? 0xbea27c), .16)
    const cream = new T.Color(LINEN)
    const skin = new T.Color(accent)
    const sample = new T.Color()
    const { width, shoulder, drop, sides } = this.detail
    for (let i = 0; i < this.tailStart; i++) {
      const row = Math.floor(i / (width + 1))
      sample.copy(row === shoulder + drop ? binding : linen).multiplyScalar(this.capeFolds.shade[i])
      this.color.setXYZ(i, sample.r, sample.g, sample.b)
    }
    for (let i = this.tailStart; i < this.color.count; i++) {
      const underside = Math.max(0, -Math.sin((i - this.tailStart) % sides / sides * Math.PI * 2))
      sample.copy(skin).lerp(cream, 0.24 * underside)
      this.color.setXYZ(i, sample.r, sample.g, sample.b)
    }
    this.color.needsUpdate = true
  }

  dispose(): void {
    this.object.removeFromParent()
    this.object.geometry.dispose()
    this.material.dispose()
    retire(this.object)
  }

  /** Carry the current flutter and spring state to another sampling density. */
  copyMotionFrom(source: ReyDrape): void {
    this.phase = source.phase
    this.lift = source.lift
    this.drift = source.drift
    this.clearance = source.clearance
    this.tow = source.tow
  }

  update(p: ReyPoseInput, gather = 0, flight = 0, follow?: ReyStopMotion, seated = 0): void {
    const dt = bounded(p.dt, 0, 0.1)
    const forward = bounded(p.forwardSpeed, -20, 60)
    const speed = bounded(p.speed, 0, 60)
    const lateral = bounded(p.lateralSpeed, -24, 24)
    const vertical = bounded(p.verticalSpeed, -30, 30)
    const steer = bounded(p.steer, -1, 1)
    const board = bounded(p.boardBlend, 0, 1)
    const glide = bounded(p.glideBlend, 0, 1)
    const crouch = bounded(p.crouch, 0, 1)
    const bank = bounded(p.bankRad, -1, 1)
    const ease = p.reset ? 1 : 1 - Math.exp(-5.5 * dt)
    const falling = p.grounded ? 0 : Math.max(0, -vertical)
    const yaw = this.rig.pelvis.rotation.y
    const rearFlow = forward * Math.cos(yaw) - lateral * Math.sin(yaw)
    const crossFlow = lateral * Math.cos(yaw) + forward * Math.sin(yaw)
    this.lift = lerp(this.lift, clamp(rearFlow * 0.039 + board * speed * 0.032 + glide * 0.48 + falling * 0.021, -0.13, 1.03), ease)
    this.drift = lerp(this.drift, clamp(-crossFlow * 0.011 - steer * 0.05 + bank * 0.045, -0.22, 0.22), ease)
    this.tow = lerp(this.tow, Number(p.towed), ease)
    this.clearance = lerp(this.clearance, crouch * 0.14, ease)
    this.phase = (this.phase + dt * (2.2 + Math.min(7, speed * 0.36))) % (2 * Math.PI)

    // Solve in torso/pelvis space, then write both surfaces into the same rig-local buffer.
    this.rig.pelvis.updateMatrix()
    this.rig.torso.updateMatrix()
    this.rig.back.updateMatrix()
    this.rig.chest.updateMatrix()
    this.pelvisMatrix.copy(this.rig.pelvis.matrix)
    this.torsoMatrix.multiplyMatrices(this.pelvisMatrix, this.rig.torso.matrix)
      .multiply(this.rig.back.matrix).multiply(this.rig.chest.matrix)
    // The cloth is authored relative to the waist, pinned to the shoulder frame.
    const e = this.torsoMatrix.elements
    e[12] -= e[4] * .30
    e[13] -= e[5] * .30
    e[14] -= e[6] * .30
    this.rig.chest.getWorldQuaternion(this.orientation).invert()
    this.gravity.set(0, -1, 0).applyQuaternion(this.orientation)
    const safeGather = bounded(gather, 0, 1)
    this.writeCape(speed, safeGather, follow, bounded(flight, -1, 1))
    if (seated) this.poolHem(seated)
    this.writeTail()
    this.position.needsUpdate = true
    this.object.geometry.computeVertexNormals()
  }

  /** Roll the loose cloth behind the hips as they settle. Keep the shoulder
   * and clasp pinned and bring the two lower corners inside the tub. */
  private poolHem(amount: number): void {
    const a = this.position
    for (let i = 0; i < this.tailStart; i++) {
      const y = a.getY(i)
      const tuck = T.MathUtils.smoothstep(.212 - y, 0, .27) * amount
      const rise = Math.max(0, .072 - y)
      const fold = amount * rise * rise / (rise + .07)
      a.setXYZ(i, a.getX(i) * (1 - .13 * tuck), y + fold, a.getZ(i) + .36 * fold)
    }
  }

  private writeCape(speed: number, gather: number, follow: ReyStopMotion | undefined, flight: number): void {
    const { width, shoulder, drop, sleeveRadius } = this.detail
    upperSleeve(this.leftSleeve, this.rig.leftArm)
    upperSleeve(this.rightSleeve, this.rig.rightArm)
    const columns = width + 1
    const { depth: foldDepth, hemRise, waveSin, waveCos } = this.capeFolds
    // Keep a rearward minimum against the moving limbs, including reverse motion.
    const reach = 0.18 * this.tow + this.clearance
    const pitch = clamp(0.27 + this.lift + 0.38 * this.gravity.z + reach, 0.23 + reach, 1.24)
    const baseFall = Math.cos(pitch)
    const baseTrail = Math.sin(pitch)
    const drift = clamp(this.drift + this.gravity.x * 0.16, -0.25, 0.25)
    const airflow = Math.min(1, speed / 22)
    const flutter = 0.008 + airflow * 0.049
    const phaseSin = Math.sin(this.phase), phaseCos = Math.cos(this.phase)
    // Let each upper arm lift its own binding for a wave or a board balance.
    const amount = reyCapeDrape.value
    const left = amount * (1 - smoothstep(Math.abs(this.rig.leftArm.shoulder.rotation.z), .27, 1.24))
    const right = amount * (1 - smoothstep(Math.abs(this.rig.rightArm.shoulder.rotation.z), .27, 1.24))
    for (let col = 0; col <= width; col++) {
      const u = 2 * col / width - 1
      const edge = u * u
      const edgeTuck = u * edge * (.049 + .012 * u)
      // Ease the turn into the binding. A fourth power put the largest
      // change of direction on the final column and folded it to a spike.
      const wrapForward = .38 + .52 * smoothstep(Math.abs(u), .58, 1)
      const angle = u * COLLAR.halfArc
      const rootX = COLLAR.radiusX * Math.sin(angle)
      const rootZ = COLLAR.z + COLLAR.radiusZ * Math.cos(angle)
      const wrap = smoothstep(Math.abs(u), .56, 1)
      const fallOverArm = (u < 0 ? left : right) * smoothstep(Math.abs(u), .76, 1)
      const sleeve = u < 0 ? this.leftSleeve : this.rightSleeve
      const shoulderX = 0.30 * u
      const shoulderY = 0.37 - 0.026 * edge - .026 * fallOverArm
      const shoulderZ = 0.245 - 0.034 * edge + 0.05 * this.tow - .048 * fallOverArm
      const turnZ = lerp(shoulderZ - .055, -.080, wrap)
      for (let row = 0; row <= shoulder; row++) {
        const index = row * columns + col
        const t = row / shoulder
        const roll = 4 * t * (1 - t)
        // Fold the free edge down over the deltoid. The crest sits one strip
        // inboard so the cloth rounds off before it falls behind the arm.
        const crest = .040 * wrap * roll * roll * smoothstep(t, .22, .64)
        const lip = smoothstep(Math.abs(u), .81, 1) * roll * roll
        const ridge = wrap * (1 - smoothstep(Math.abs(u), .79, .97)) * roll
        // Roll over the outer sleeve before returning to the hanging panel.
        // Moving the cloth out first leaves room for the round of the deltoid.
        const over = fallOverArm * smoothstep(t, .32, .69) * (1 - smoothstep(t, .73, 1))
        const pleat = foldDepth[index] * t * t
        // The open edges turn forward onto the yoke, over the shoulder and then rearward.
        // The back of the collar hangs rearward from its first row.
        const p = this.point.set(
          cubic(rootX, rootX + .066 * u, shoulderX + .012 * u, shoulderX, t) + .019 * u * lip + .010 * u * over,
          cubic(COLLAR.y, .481 - .026 * wrap, shoulderY + .117, shoulderY, t) + crest + .55 * pleat
            + (.022 - .012 * amount) * ridge - .011 * lip - .029 * over,
          cubic(rootZ, lerp(rootZ + .045, -.112, wrap), turnZ, shoulderZ, t)
            + pleat * (1 - 1.45 * wrap * roll))
        // Protect the whole shoulder panel. The wider triangles at middle
        // detail need extra room where the cloth spans the curve.
        if (row > 0 && Math.abs(u) > .45) {
          sleeve.closestPointToPoint(p, true, this.contact)
          if (p.distanceToSquared(this.contact) < sleeveRadius * sleeveRadius) {
            p.sub(this.contact).setLength(sleeveRadius).add(this.contact)
          }
        }
        this.write(index, this.torsoMatrix, p.x, p.y, p.z)
      }
      for (let row = 1; row <= drop; row++) {
        // Spend the last strip on the binding without adding a row or a separate draw.
        const index = (shoulder + row) * columns + col
        const t = dropProgress(row, drop)
        const slack = 1 - t
        let length = (0.91 - edge * (0.035 + 0.095 * edge * edge) + 0.031 * u) * t
        // Gather the free drop below the pinned yoke. Ease the compression in
        // without reversing the order of the rows along the hanging length.
        if (gather > 0) length *= 1 - .72 * gather * t / (t + .11)
        const fullness = 4 * t * slack
        const widthChange = (0.016 + airflow * 0.030) * fullness + (0.034 + airflow * 0.03) * t
        const fold = foldDepth[index]
        const waveWeight = flutter * t * (1 - 0.30 * t) * (1 - 0.30 * edge)
        const wave = waveWeight * (phaseSin * waveCos[index] + phaseCos * waveSin[index])
        const belly = (0.049 + 0.047 * airflow) * (1 - 0.40 * edge) * fullness
        // The hem curls upward and trails behind the boots; the center gets more tail clearance.
        const hemCurl = hemRise[index] + .28 * (waveWeight + wave) * t * t
        const rearClearance = t * t * (.065 - .023 * edge)
        // A wave travels from shoulder to hem. Keep the middle behind the
        // tail, let the loose corners fan out and curl around the thighs.
        const carry = follow?.sample(.04 + t * .12) ?? 0
        // Air opens the lower panel on the drop. Let the binding overtake
        // the thighs once after contact without moving the pinned shoulders.
        const sweep = carry * (follow?.forward ?? 0) - flight * .91
        const angle = pitch - sweep * wrapForward * t
        const fall = sweep ? Math.cos(angle) : baseFall
        const trail = sweep ? Math.sin(angle) : baseTrail
        const flare = carry * (.14 * u + .18 * (follow?.across ?? 0)) + Math.abs(flight) * .38 * u
        this.write(index, this.torsoMatrix,
          shoulderX + (drift + .028 - edgeTuck + .36 * wave * edge + flare) * t * t + u * widthChange,
          shoulderY - length * fall + fold * (.55 * slack + trail * t) + (belly + wave) * trail - .060 * t * t * trail + hemCurl,
          shoulderZ + length * trail + fold * (slack + fall * t) + (belly + wave) * fall + rearClearance)
      }
    }
    // Round the two free corners with the existing side and binding vertices.
    // Each corner is the control point for a quadratic between its neighbours.
    this.roundHem(this.tailStart - columns, 1, columns)
    this.roundHem(this.tailStart - 1, -1, columns)
  }

  private roundHem(corner: number, inward: number, columns: number): void {
    const p = this.position.array
    for (let axis = 0; axis < 3; axis++) {
      const i = corner * 3 + axis
      const a = p[i - 6 * columns], b = p[i], c = p[i + 6 * inward]
      p[i - 3 * columns] = (9 * a + 6 * b + c) / 16
      p[i] = (a + 2 * b + c) / 4
      // The binding is thinner than a side row, especially at middle detail.
      p[i + 3 * inward] = (a + 8 * b + 16 * c) / 25
    }
  }

  private writeTail(): void {
    const { rings, sides } = this.detail
    for (let ring = 0; ring <= rings; ring++) {
      const frame = this.rig.tail.frame(ring / rings, this.tailMatrix)
      const end = Math.min((ring + 1) * sides, this.restTail.length)
      for (let i = ring * sides; i < end; i++) {
        const { x, y, z } = this.restTail[i]
        this.write(this.tailStart + i, frame, x, y, z)
      }
    }
  }

  private write(index: number, matrix: T.Matrix4, x: number, y: number, z: number): void {
    this.point.set(x, y, z).applyMatrix4(matrix)
    this.position.setXYZ(index, this.point.x, this.point.y, this.point.z)
  }
}
