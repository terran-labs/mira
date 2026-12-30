import { DEFAULT_SKIN } from '../../../shared/protocol'
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import type { ReyPoseInput, ReyRig } from './ReyRig'
import { REY_REST_HEIGHT, reyCapeDrag, reyTailWave } from './params'

const LINEN = '#eee0c8'
const COLLAR = { y: 0.451, z: 0.005, radiusX: 0.119, radiusZ: 0.113, halfArc: 2.13 }
const DETAIL = [
  { width: 26, shoulder: 6, drop: 11, rings: 11, sides: 10 },
  { width: 12, shoulder: 3, drop: 6, rings: 6, sides: 6 },
] as const

// Shared 2D cloth simulation lattice sampled smoothly by both LOD0 and LOD1.
// Odd column count puts col = 4 at exact u = 0 so LOD switches match to < 1e-6.
const SIM_COLS = 9
const SIM_ROWS = 9
const SIM_COUNT = SIM_COLS * SIM_ROWS
const SIM_SUBSTEPS = 2
const SIM_ITERS = 4
const GRAVITY_ACCEL = 9.81
const MAX_LOCAL_RADIUS = 1.66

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
      shade[i] = 1 - .10 * (1 - yoke) - trough * (.10 + .24 * gather * (.55 + .45 * valley))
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
const cubic = (a: number, b: number, c: number, d: number, t: number) => {
  const s = 1 - t
  return s * s * (s * a + 3 * t * b) + t * t * (3 * s * c + t * d)
}
const catmull = (p0: number, p1: number, p2: number, p3: number, t: number) => {
  const t2 = t * t, t3 = t2 * t
  return 0.5 * (
    (2 * p1)
    + (-p0 + p2) * t
    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
    + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  )
}

/** Natural cape drop length at normalised horizontal coordinate u in [-1, 1]. */
function capeLengthAt(u: number): number {
  const edge = u * u
  return 0.855 - edge * (0.035 + 0.095 * edge * edge) + 0.031 * u
}

// Shared physical samples, independent of render detail. Exact damped
// oscillator for a target held over dt, with a little overshoot on release.
class Spring {
  value = 0
  velocity = 0

  step(target: number, dt: number, rate: number, reset: boolean): void {
    if (reset) {
      this.value = target
      this.velocity = 0
      return
    }
    const phase = rate * dt
    const c = Math.cos(phase), s = Math.sin(phase), decay = Math.exp(-phase)
    const x = this.value - target, v = this.velocity
    this.value = target + decay * (x * c + (x + v / rate) * s)
    this.velocity = decay * (v * c - (v + 2 * rate * x) * s)
  }
}

const LINKS = 12
const BANDS = 5

/**
 * One indexed mesh combines a continuous, open-front cape and a closed tapered tail.
 * Mount under rig.object and update after ReyRig has posed its pelvis and torso.
 */
export class ReyDrape {
  readonly object: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>
  private readonly detail: (typeof DETAIL)[number]
  private readonly capeFolds: (typeof CAPE_FOLDS)[number]
  private readonly position: T.BufferAttribute
  private readonly color: T.BufferAttribute
  private readonly tailStart: number
  private readonly material: T.MeshStandardMaterial
  private readonly pelvisMatrix = new T.Matrix4()
  private readonly tailMatrix = new T.Matrix4()
  private readonly tailAngles = new T.Euler()
  private readonly torsoMatrix = new T.Matrix4()
  private readonly invTorsoLocal = new T.Matrix4()
  private readonly torsoWorld = new T.Matrix4()
  private readonly prevTorsoWorld = new T.Matrix4()
  private readonly invTorsoWorld = new T.Matrix4()
  private readonly deltaTorso = new T.Matrix4()
  private readonly gravity = new T.Vector3()
  private readonly windTorso = new T.Vector3()
  private readonly groundPointTorso = new T.Vector3()
  private readonly groundNormalTorso = new T.Vector3(0, 1, 0)
  private readonly orientation = new T.Quaternion()
  private readonly point = new T.Vector3()
  private readonly tangent = new T.Vector3()
  private readonly cross = new T.Vector3()
  private readonly up = new T.Vector3()
  private readonly bands = Array.from({ length: BANDS }, () => ({
    pitch: new Spring(), sweep: new Spring(), fall: 0, trail: 0,
  }))
  private readonly spine = Array.from({ length: LINKS + 1 }, () => new T.Vector3())
  private readonly spineTorso = Array.from({ length: LINKS + 1 }, () => new T.Vector3())
  private readonly leftElbowTorso = new T.Vector3()
  private readonly rightElbowTorso = new T.Vector3()
  private hasElbows = false
  private readonly ground = { point: new T.Vector3(), normal: new T.Vector3() }
  private readonly local = new T.Matrix4()
  private readonly arc = new Spring()

  // Preallocated 2D Verlet cloth grid in torso-local space (zero per-frame heap allocations).
  private readonly clothPos = new Float32Array(SIM_COUNT * 3)
  private readonly clothPrev = new Float32Array(SIM_COUNT * 3)
  private readonly clothTarget = new Float32Array(SIM_COUNT * 3)
  private readonly clothNormal = new Float32Array(SIM_COUNT * 3)
  private readonly segV = new Float32Array(SIM_COUNT)
  private readonly segH = new Float32Array(SIM_COUNT)
  private readonly segD1 = new Float32Array(SIM_COUNT)
  private readonly segD2 = new Float32Array(SIM_COUNT)
  private readonly sampleColX = new Float32Array(4)
  private readonly sampleColY = new Float32Array(4)
  private readonly sampleColZ = new Float32Array(4)
  private readonly sampleNormX = new Float32Array(4)
  private readonly sampleNormY = new Float32Array(4)
  private readonly sampleNormZ = new Float32Array(4)
  private clothInitialized = false
  private hasPrevTorsoWorld = false
  private breezePhase = 0

  private rest = 0
  private tailPhase = 0
  private phase = 0
  private lift = 0
  private drift = 0
  private clearance = 0
  private tow = 0
  private tailTurn = 0
  private turnVelocity = 0
  private tailRise = 0
  private lastSpeed = 0

  constructor(private readonly rig: Pick<ReyRig, 'object' | 'pelvis' | 'torso'> & Partial<Pick<ReyRig, 'leftArm' | 'rightArm'>>, level: 0 | 1) {
    this.detail = DETAIL[level]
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
    this.material = new T.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.87,
      side: T.DoubleSide,
      forceSinglePass: true,
    })
    this.material.userData.noScales = true
    this.object = new T.Mesh(geometry, this.material)
    this.object.name = 'rey-drape'
    this.object.castShadow = true
    this.object.receiveShadow = true
    this.setColors(LINEN, DEFAULT_SKIN)
    this.update({
      dt: 0, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
      grounded: true, steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
      reset: true,
    })
  }

  setColors(body: string, skinHex: string, trim?: string): void {
    const linen = new T.Color(LINEN).lerp(new T.Color(body), 0.24)
    const binding = linen.clone().lerp(new T.Color(trim ?? 0xbea27c), 0.22)
    const skin = new T.Color(skinHex)
    const sample = new T.Color()
    const { width, shoulder, drop, sides } = this.detail
    for (let i = 0; i < this.tailStart; i++) {
      const row = Math.floor(i / (width + 1))
      sample.copy(row === shoulder + drop ? binding : linen).multiplyScalar(this.capeFolds.shade[i])
      sample.g *= 0.92
      sample.b *= 0.78
      this.color.setXYZ(i, sample.r, sample.g, sample.b)
    }
    for (let i = this.tailStart; i < this.color.count; i++) {
      const underside = Math.max(0, -Math.sin((i - this.tailStart) % sides / sides * Math.PI * 2))
      sample.copy(skin).lerp(linen, 0.24 * underside)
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

  /** Carry the current flutter, 2D Verlet lattice, and spring state to another sampling density. */
  copyMotionFrom(source: ReyDrape): void {
    this.rest = source.rest
    this.tailPhase = source.tailPhase
    Object.assign(this.arc, source.arc)
    for (let i = 0; i < BANDS; i++) {
      Object.assign(this.bands[i].pitch, source.bands[i].pitch)
      Object.assign(this.bands[i].sweep, source.bands[i].sweep)
    }
    this.phase = source.phase
    this.breezePhase = source.breezePhase
    this.lift = source.lift
    this.drift = source.drift
    this.clearance = source.clearance
    this.tow = source.tow
    this.tailTurn = source.tailTurn
    this.turnVelocity = source.turnVelocity
    this.tailRise = source.tailRise
    this.lastSpeed = source.lastSpeed
    this.clothPos.set(source.clothPos)
    this.clothPrev.set(source.clothPrev)
    this.clothTarget.set(source.clothTarget)
    this.clothNormal.set(source.clothNormal)
    this.clothInitialized = source.clothInitialized
    this.prevTorsoWorld.copy(source.prevTorsoWorld)
    this.hasPrevTorsoWorld = source.hasPrevTorsoWorld
  }

  /** Snapshot current hem excursion for unit-test diagnostics (rig-local centre hem position). */
  hemCenter(out: T.Vector3): T.Vector3 {
    const idx = ((SIM_ROWS - 1) * SIM_COLS + ((SIM_COLS - 1) >> 1)) * 3
    return out.set(this.clothPos[idx], this.clothPos[idx + 1], this.clothPos[idx + 2]).applyMatrix4(this.torsoMatrix)
  }

  update(p: ReyPoseInput, gather = 0, tailDeflection = 0, tailLift = 0, seat = 0, flight = 0, flick = 0): void {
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
    const hearth = bounded(p.hearth ?? 0, 0, 1)
    const ease = p.reset ? 1 : 1 - Math.exp(-5.5 * dt)
    const falling = p.grounded ? 0 : Math.max(0, -vertical)
    const yaw = this.rig.pelvis.rotation.y
    const rearFlow = forward * Math.cos(yaw) - lateral * Math.sin(yaw)
    const crossFlow = lateral * Math.cos(yaw) + forward * Math.sin(yaw)
    this.lift = lerp(this.lift, clamp(rearFlow * 0.039 + board * speed * 0.032 + glide * 0.48 + falling * 0.021, -0.13, 1.03), ease)
    this.drift = lerp(this.drift, clamp(-crossFlow * 0.011 - steer * 0.05 + bank * 0.045, -0.22, 0.22), ease)
    this.tow = lerp(this.tow, Number(p.towed), ease)
    this.clearance = lerp(this.clearance, crouch * 0.14 + hearth * 0.08, ease)
    // A damped tail overshoots when the turn stops. Substep the spring so
    // a low frame rate cannot amplify the tip instead of damping it.
    const target = clamp(-steer * .25 - crossFlow * .009, -.32, .32)
    if (p.reset) {
      this.tailTurn = target
      this.turnVelocity = this.tailRise = 0
      this.lastSpeed = speed
    }
    const h = dt / 4
    for (let i = 0; i < 4; i++) {
      this.turnVelocity += ((target - this.tailTurn) * 154 - 14 * this.turnVelocity) * h
      this.tailTurn += this.turnVelocity * h
    }
    if (dt > 0) {
      this.tailRise = clamp(this.tailRise * Math.exp(-7 * dt) + (speed - this.lastSpeed) * .034, -.16, .2)
      this.lastSpeed = speed
    }
    this.tailPhase = (this.tailPhase + dt * (1.82 + Math.min(4, speed * .37))) % (2 * Math.PI)
    this.phase = (this.phase + dt * (2.2 + Math.min(7, speed * 0.36))) % (2 * Math.PI)
    this.breezePhase = (this.breezePhase + dt * (1.45 + Math.min(2.6, speed * 0.18))) % (2 * Math.PI)

    // Solve in torso/pelvis space, then write both surfaces into the same rig-local buffer.
    const root = p.root ?? this.rig.object
    root.updateMatrixWorld(true)
    this.rig.pelvis.updateMatrix()
    this.rig.torso.updateMatrix()
    this.pelvisMatrix.copy(this.rig.pelvis.matrix)
    this.torsoMatrix.multiplyMatrices(this.pelvisMatrix, this.rig.torso.matrix)
    this.invTorsoLocal.copy(this.rig.torso.matrix).invert()
    this.torsoWorld.multiplyMatrices(root.matrixWorld, this.torsoMatrix)
    this.rig.torso.getWorldQuaternion(this.orientation).invert()
    this.gravity.set(0, -1, 0).applyQuaternion(this.orientation)

    // Transform live world wind (if provided) into torso space.
    if (p.wind && Number.isFinite(p.wind.x + p.wind.y + p.wind.z)) {
      this.windTorso.set(
        clamp(p.wind.x, -30, 30),
        clamp(p.wind.y, -15, 15),
        clamp(p.wind.z, -30, 30),
      ).applyQuaternion(this.orientation)
    } else {
      this.windTorso.set(0, 0, 0)
    }

    const safeGather = bounded(gather, 0, 1)
    const safeTail = bounded(tailDeflection, -1.5, 1.5)
    const safeLift = bounded(tailLift, 0, 2)
    const loose = p.transferring ? 0 : (1 - safeGather) * (1 - board) * (1 - glide) * (1 - this.tow)
    // Calm air lets the folds close round the back. Ease out quickly
    // on launch, but give the hem time to settle after stopping.
    const still = p.grounded && !p.swimming && !p.towed && !p.transferring
      ? (1 - smoothstep(speed, .08, 1.45)) * (1 - smoothstep(Math.abs(steer), .05, .6)) * (1 - crouch) * (1 - hearth * 0.5) : 0
    this.rest = lerp(this.rest, still, p.reset ? 1 : 1 - Math.exp(-(still > this.rest ? 6 : 22) * dt))
    if (this.rest < .001) this.rest = 0
    const jump = p.grounded || p.swimming ? 0 : loose * (1 - .45 * Math.tanh(vertical / 5))
    this.arc.step(jump, dt, 8, !!p.reset)
    const grab = bounded(p.grab ?? 0, 0, 1)
    const free = Math.max(loose, grab)
    const clearance = free ? this.tailChain(p, speed, bounded(flick, -1, 1), hearth) : this.sampleFallbackGround(p)
    // Cache tail spine points and elbows in torso space for solid cloth clearance.
    for (let i = 0; i <= LINKS; i++) {
      this.spineTorso[i].copy(this.spine[i]).applyMatrix4(this.invTorsoLocal)
    }
    this.invTorsoWorld.copy(this.torsoWorld).invert()
    if (this.rig.leftArm && this.rig.rightArm) {
      this.rig.leftArm.elbow.getWorldPosition(this.leftElbowTorso).applyMatrix4(this.invTorsoWorld)
      this.rig.rightArm.elbow.getWorldPosition(this.rightElbowTorso).applyMatrix4(this.invTorsoWorld)
      this.hasElbows = true
    } else {
      this.hasElbows = false
    }
    // Transform ground support plane into torso space so hem pools smoothly over snow.
    this.groundPointTorso.copy(this.ground.point).applyMatrix4(this.invTorsoWorld)
    this.groundNormalTorso.copy(this.ground.normal).transformDirection(this.invTorsoWorld).normalize()

    this.writeTail(speed, board, glide, safeTail, safeLift, bounded(flick, -1, 1), free)
    this.writeCape(
      p, speed, forward, lateral, vertical, steer, safeGather, loose, free, clearance,
      dt, !!p.reset, grab, seat, hearth,
    )
    if (safeGather && safeLift > 1.15) this.drapeOverTail(safeGather, safeLift, safeTail)
    if (seat || flight) this.foldIntoSeat(seat, flight)
    this.clampRigBounds()
    this.position.needsUpdate = true
    this.object.geometry.computeVertexNormals()
  }

  private sampleFallbackGround(p: ReyPoseInput): number {
    const root = p.root ?? this.rig.object
    const y = root.matrixWorld.elements[13]
    const x = root.matrixWorld.elements[12]
    const z = root.matrixWorld.elements[14]
    if (!p.terrain?.(x, z, y, this.ground) || this.ground.normal.y < .2) {
      this.ground.normal.set(0, 1, 0)
      this.ground.point.set(x, y - REY_REST_HEIGHT, z)
    }
    return 0
  }

  /** Guarantee every cape vertex remains inside the static bounding sphere (radius 1.7). */
  private clampRigBounds(): void {
    const a = this.position
    const maxR2 = MAX_LOCAL_RADIUS * MAX_LOCAL_RADIUS
    for (let i = 0; i < this.tailStart; i++) {
      const x = a.getX(i), y = a.getY(i), z = a.getZ(i)
      const r2 = x * x + y * y + z * z
      if (!Number.isFinite(r2)) {
        a.setXYZ(i, 0, 0.3, 0.25)
      } else if (r2 > maxR2) {
        const s = MAX_LOCAL_RADIUS / Math.sqrt(r2)
        a.setXYZ(i, x * s, y * s, z * s)
      }
    }
  }

  /** The tail lifts the gathered linen off the back at the sill. Let the
   * centre folds open over the tip and fall as it curls around the hip.
   * Work in pelvis space so the arch follows the tail during the lean. */
  private drapeOverTail(gather: number, lift: number, turn: number): void {
    const { width, shoulder, drop } = this.detail
    const arch = gather * smoothstep(lift, 1.15, 1.62) * (1 - smoothstep(Math.abs(turn), .52, 1.16))
    const crest = smoothstep(lift, 1.52, 2)
    const a = this.position
    for (let col = 0; col <= width; col++) {
      const u = 2 * col / width - 1
      const weight = arch * (1 - smoothstep(Math.abs(u), .32, 1))
      if (!weight) continue
      for (let row = 1; row <= shoulder + drop; row++) {
        const i = row * (width + 1) + col
        const yoke = smoothstep(row / shoulder, .18, 1)
        const down = Math.max(0, (row - shoulder) / drop)
        this.point.set(0, weight * yoke * (.04 + .12 * crest) * (1 - down),
          weight * yoke * lerp(.15 + .11 * crest, .38, down * (2 - down)))
          .applyQuaternion(this.rig.pelvis.quaternion)
        a.setXYZ(i, a.getX(i) + this.point.x, a.getY(i) + this.point.y, a.getZ(i) + this.point.z)
      }
    }
  }

  /** Pool the hem behind the hips, then curl the tail along the well.
   * During the hop the lower cloth catches the air after the shoulders. */
  private foldIntoSeat(seat: number, flight: number): void {
    const a = this.position
    const { width, shoulder, drop, sides, rings } = this.detail
    for (let i = 0; i < this.tailStart; i++) {
      const row = Math.floor(i / (width + 1))
      const loose = Math.max(0, (row - shoulder) / drop)
      const y = a.getY(i), rise = Math.max(0, .072 - y)
      const fold = seat * rise * rise / (rise + .07)
      const tuck = T.MathUtils.smoothstep(.212 - y, 0, .27) * seat
      const lift = flight * loose * loose
      a.setXYZ(i, a.getX(i) * (1 - .18 * tuck + .20 * lift),
        y + fold + .32 * lift, a.getZ(i) + .25 * fold + .30 * lift)
    }
    if (!seat) return
    for (let ring = 0; ring <= rings; ring++) {
      const t = ring / rings, start = this.tailStart + ring * sides
      const count = ring === rings ? 1 : sides
      const weight = T.MathUtils.smoothstep(seat, .34 * t, .68 + .32 * t)
      this.point.set(0, 0, 0)
      for (let i = start; i < start + count; i++) this.point.add(this.cross.fromBufferAttribute(a, i))
      this.point.divideScalar(count)
      this.cross.set(.18 * Math.sin(Math.PI * t), -.018 + .05 * t * t, .116 + .54 * t)
        .sub(this.point).multiplyScalar(weight)
      for (let i = start; i < start + count; i++) {
        a.setXYZ(i, a.getX(i) + this.cross.x, a.getY(i) + this.cross.y, a.getZ(i) + this.cross.z)
      }
    }
  }

  /** Compute shoulder anchor & reference cab-safe envelope for a column u in [-1, 1]. */
  private computeClothTargets(
    gather: number, loose: number, tension: number, rest: number,
    airflow: number, drift: number, pitch: number,
    leftArm: number, rightArm: number,
  ): void {
    const pos = this.clothTarget
    for (let c = 0; c < SIM_COLS; c++) {
      const u = 2 * c / (SIM_COLS - 1) - 1
      const edge = u * u
      const edgeTuck = u * edge * (.049 + .012 * u)
      const shoulderX = (.30 - .065 * tension) * u
      const shoulderY = .37 - .064 * tension - (.026 + .022 * rest) * edge
      const overArm = (u < 0 ? leftArm : rightArm) * smoothstep(Math.abs(u), .27, .75)
      const shoulderZ = 0.245 - 0.034 * edge + 0.05 * this.tow + overArm
      const totalLen = capeLengthAt(u)
      for (let r = 0; r < SIM_ROWS; r++) {
        const idx = (r * SIM_COLS + c) * 3
        const t = r / (SIM_ROWS - 1)
        if (r === 0) {
          pos[idx] = shoulderX
          pos[idx + 1] = shoulderY
          pos[idx + 2] = shoulderZ
          continue
        }
        const slack = 1 - t
        const k = Math.min(BANDS - 1, Math.floor(t * BANDS))
        const band = this.bands[k], prev = this.bands[k - 1]
        const f = t * BANDS - k
        const fall = lerp(prev?.fall ?? 0, band.fall, f) / t
        const trail = lerp(prev?.trail ?? 0, band.trail, f) / t
        const sweep = lerp(drift, 1.5 * lerp(prev?.sweep.value ?? 0, band.sweep.value, f), loose)
        let length = totalLen * t
        if (gather > 0) length *= 1 - .72 * gather * t / (t + .11)
        const fullness = 4 * t * slack
        const widthChange = (0.020 + airflow * 0.036) * fullness + (0.044 + airflow * 0.042) * t
        const rearClearance = t * t * (.062 - .020 * edge) * (1 - rest)
        const x = shoulderX + (sweep + .022 - edgeTuck) * t * t + u * widthChange
        const y = shoulderY - length * fall - .045 * t * t * trail
        const z = shoulderZ - overArm * smoothstep(t, .22, .9) + length * trail + rearClearance
        pos[idx] = x
        pos[idx + 1] = y
        pos[idx + 2] = z
      }
    }
    // Rest segment lengths reflect current gather state so cloth smoothly unfurls on Omega step-out.
    for (let r = 0; r < SIM_ROWS; r++) {
      for (let c = 0; c < SIM_COLS; c++) {
        const i = r * SIM_COLS + c
        const i3 = i * 3
        if (r + 1 < SIM_ROWS) {
          const j3 = ((r + 1) * SIM_COLS + c) * 3
          this.segV[i] = Math.hypot(
            pos[j3] - pos[i3], pos[j3 + 1] - pos[i3 + 1], pos[j3 + 2] - pos[i3 + 2],
          )
        }
        if (c + 1 < SIM_COLS) {
          const j3 = (r * SIM_COLS + (c + 1)) * 3
          // Slight horizontal generosity allows soft natural folds to form as the hem swings.
          this.segH[i] = Math.hypot(
            pos[j3] - pos[i3], pos[j3 + 1] - pos[i3 + 1], pos[j3 + 2] - pos[i3 + 2],
          ) * (1 + 0.04 * (r / (SIM_ROWS - 1)))
        }
        if (r + 1 < SIM_ROWS && c + 1 < SIM_COLS) {
          const j3 = ((r + 1) * SIM_COLS + (c + 1)) * 3
          this.segD1[i] = Math.hypot(
            pos[j3] - pos[i3], pos[j3 + 1] - pos[i3 + 1], pos[j3 + 2] - pos[i3 + 2],
          )
        }
        if (r + 1 < SIM_ROWS && c > 0) {
          const j3 = ((r + 1) * SIM_COLS + (c - 1)) * 3
          this.segD2[i] = Math.hypot(
            pos[j3] - pos[i3], pos[j3 + 1] - pos[i3 + 1], pos[j3 + 2] - pos[i3 + 2],
          )
        }
      }
    }
    void pitch
  }

  /** Step the 2D multi-row Verlet cloth lattice with world-space inertia, breeze, and solid collisions. */
  private stepCloth(
    dt: number, reset: boolean, speed: number, forward: number, lateral: number, vertical: number,
    steer: number, gather: number, free: number, seat: number, hearth: number,
    transferring: boolean, leftArm: number, rightArm: number,
  ): void {
    const pos = this.clothPos
    const prev = this.clothPrev
    const target = this.clothTarget
    const norm = this.clothNormal

    // Re-seed cleanly on first update, explicit reset, or sudden teleport/wrap jump (> 1.5 m).
    let teleported = false
    if (this.hasPrevTorsoWorld && !reset) {
      const dx = this.torsoWorld.elements[12] - this.prevTorsoWorld.elements[12]
      const dy = this.torsoWorld.elements[13] - this.prevTorsoWorld.elements[13]
      const dz = this.torsoWorld.elements[14] - this.prevTorsoWorld.elements[14]
      if (!Number.isFinite(dx + dy + dz) || dx * dx + dy * dy + dz * dz > 2.25) teleported = true
    }

    if (reset || !this.clothInitialized || teleported) {
      pos.set(target)
      prev.set(target)
      this.clothInitialized = true
      this.prevTorsoWorld.copy(this.torsoWorld)
      this.hasPrevTorsoWorld = true
      this.computeClothNormals()
      return
    }

    // Zero dt (e.g. LOD switch copyMotionFrom -> update(dt=0)): preserve exact simulated lattice.
    if (dt <= 0) {
      this.computeClothNormals()
      return
    }

    // Transfer previous frame's world-space cloth state into current torso space so
    // step-out descent, shoulder twist, stride bounce, and turning all impart true inertia!
    let torsoWorldSpeed = 0
    if (this.hasPrevTorsoWorld) {
      const dx = this.torsoWorld.elements[12] - this.prevTorsoWorld.elements[12]
      const dy = this.torsoWorld.elements[13] - this.prevTorsoWorld.elements[13]
      const dz = this.torsoWorld.elements[14] - this.prevTorsoWorld.elements[14]
      torsoWorldSpeed = Math.hypot(dx, dy, dz) / dt
      this.deltaTorso.multiplyMatrices(this.invTorsoWorld, this.prevTorsoWorld)
      const m = this.deltaTorso.elements
      // Damp extreme rotational/translational impulses during transfer/cab snaps.
      const inertiaCarry = seat > 0.2 ? 0.35 : transferring ? lerp(0.86, 0.35, gather) : 0.88
      for (let i = SIM_COLS; i < SIM_COUNT; i++) {
        const i3 = i * 3
        const px = pos[i3], py = pos[i3 + 1], pz = pos[i3 + 2]
        const qx = prev[i3], qy = prev[i3 + 1], qz = prev[i3 + 2]
        const tx = m[0] * px + m[4] * py + m[8] * pz + m[12]
        const ty = m[1] * px + m[5] * py + m[9] * pz + m[13]
        const tz = m[2] * px + m[6] * py + m[10] * pz + m[14]
        const pqx = m[0] * qx + m[4] * qy + m[8] * qz + m[12]
        const pqy = m[1] * qx + m[5] * qy + m[9] * qz + m[13]
        const pqz = m[2] * qx + m[6] * qy + m[10] * qz + m[14]
        pos[i3] = lerp(px, tx, inertiaCarry)
        pos[i3 + 1] = lerp(py, ty, inertiaCarry)
        pos[i3 + 2] = lerp(pz, tz, inertiaCarry)
        prev[i3] = lerp(qx, pqx, inertiaCarry)
        prev[i3 + 1] = lerp(qy, pqy, inertiaCarry)
        prev[i3 + 2] = lerp(qz, pqz, inertiaCarry)
      }
    }
    this.prevTorsoWorld.copy(this.torsoWorld)
    this.hasPrevTorsoWorld = true

    // Pin row 0 to the exact shoulder yoke line.
    for (let c = 0; c < SIM_COLS; c++) {
      const i3 = c * 3
      pos[i3] = prev[i3] = target[i3]
      pos[i3 + 1] = prev[i3 + 1] = target[i3 + 1]
      pos[i3 + 2] = prev[i3 + 2] = target[i3 + 2]
    }

    // Build torso-space airflow vector: world wind + gentle outdoor breeze + relative rider airflow.
    // Avoid double-counting velocity already captured by world-space deltaTorso when the rig moved.
    const dragGain = reyCapeDrag.value
    const syntheticShare = clamp(1 - torsoWorldSpeed / Math.max(0.5, speed + 0.5), 0.25, 1)
    const yaw = this.rig.pelvis.rotation.y
    const rearFlow = forward * Math.cos(yaw) - lateral * Math.sin(yaw)
    const crossFlow = lateral * Math.cos(yaw) + forward * Math.sin(yaw)
    const flowZ = rearFlow * (0.45 + 0.55 * syntheticShare) * dragGain
    const flowX = (-crossFlow * (0.45 + 0.55 * syntheticShare) - steer * (0.65 + 0.12 * speed)) * dragGain
    const flowY = Math.max(0, -vertical) * 0.42 * dragGain + this.arc.value * 2.2
    const outdoor = (1 - smoothstep(gather, 0.35, 0.9)) * (1 - seat)
    // Gentle living glacial/hearth breeze so the cape never reads dead or frozen at idle or step-out.
    const bp = this.breezePhase
    const breezeBase = outdoor * (0.95 + 0.35 * Math.sin(bp * 0.61) + 0.22 * hearth)
    const windX = this.windTorso.x * 0.28 + breezeBase * (0.55 * Math.sin(bp * 0.83) + 0.32 * Math.cos(bp * 1.47))
    const windY = this.windTorso.y * 0.20 + hearth * outdoor * 0.42 * (0.6 + 0.4 * Math.sin(bp * 1.9))
    const windZ = this.windTorso.z * 0.28 + breezeBase * (0.68 + 0.32 * Math.cos(bp * 0.71))

    const airX = flowX + windX
    const airY = flowY + windY
    const airZ = flowZ + windZ
    const airSpeed = Math.hypot(airX, airY, airZ)

    const gx = this.gravity.x * GRAVITY_ACCEL
    const gy = this.gravity.y * GRAVITY_ACCEL
    const gz = this.gravity.z * GRAVITY_ACCEL
    const subDt = dt / SIM_SUBSTEPS
    const subDt2 = subDt * subDt
    const invSubDt = 1 / subDt
    // Heavy-linen damping: fluid swing with soft overshoot, zero jitter.
    const velDamp = Math.exp(-3.1 * subDt)
    const maxStep = 0.22 * (subDt / (1 / 120))
    const maxStep2 = maxStep * maxStep
    // Soft cab-safe gather guide ONLY while tucked inside the Omega cabin (gather > 0.25).
    const cabGuide = transferring ? smoothstep(gather, 0.22, 0.85) : gather * 0.65
    const highSpeedGuide = clamp(smoothstep(speed, 16, 36) * 0.22 + (1 - free) * (transferring ? 0 : 0.16), 0, 0.32)

    for (let step = 0; step < SIM_SUBSTEPS; step++) {
      this.computeClothNormals()

      // 1. Verlet integration with gravity, normal-projected aerodynamic billow, and travelling hem gusts.
      for (let r = 1; r < SIM_ROWS; r++) {
        const t = r / (SIM_ROWS - 1)
        const flex = t * (0.55 + 0.45 * t)
        for (let c = 0; c < SIM_COLS; c++) {
          const i = r * SIM_COLS + c
          const i3 = i * 3
          const u = 2 * c / (SIM_COLS - 1) - 1
          const px = pos[i3], py = pos[i3 + 1], pz = pos[i3 + 2]
          let vx = (px - prev[i3]) * velDamp
          let vy = (py - prev[i3 + 1]) * velDamp
          let vz = (pz - prev[i3 + 2]) * velDamp
          const v2 = vx * vx + vy * vy + vz * vz
          if (v2 > maxStep2) {
            const s = maxStep / Math.sqrt(v2)
            vx *= s; vy *= s; vz *= s
          }
          prev[i3] = px; prev[i3 + 1] = py; prev[i3 + 2] = pz

          // Local gust ripple varies across columns and rows so left and right corners flutter organically.
          const gustArg = this.phase * 1.65 - t * 4.2 + u * 2.35
          const gust2Arg = bp * 2.35 - t * 3.1 - u * 1.9
          const rippleAmp = outdoor * flex * (0.72 + Math.min(2.8, airSpeed * 0.32))
          const localAirX = airX + rippleAmp * (0.55 * Math.sin(gustArg) + 0.35 * Math.cos(gust2Arg))
          const localAirY = airY + rippleAmp * 0.25 * Math.sin(gust2Arg + 1.1)
          const localAirZ = airZ + rippleAmp * (0.65 * Math.cos(gustArg) + 0.38 * Math.sin(gust2Arg))

          // Relative velocity of air past this cloth patch.
          const rvx = localAirX - vx * invSubDt
          const rvy = localAirY - vy * invSubDt
          const rvz = localAirZ - vz * invSubDt
          const nx = norm[i3], ny = norm[i3 + 1], nz = norm[i3 + 2]
          const vDotN = rvx * nx + rvy * ny + rvz * nz
          // Aerodynamic pressure normal to cloth creates natural billow + tangential drag.
          const aeroN = clamp(vDotN, -18, 18) * (1.25 + 0.85 * flex) * (1 - 0.65 * cabGuide)
          const aeroT = (0.85 + 0.55 * flex) * (1 - 0.5 * cabGuide)
          const ax = gx + nx * aeroN + clamp(rvx, -18, 18) * aeroT
          const ay = gy + ny * aeroN + clamp(rvy, -18, 18) * aeroT
          const az = gz + nz * aeroN + clamp(rvz, -18, 18) * aeroT

          // Gentle natural outward flare at lower outer corners so the hem reads open and flowing.
          const edgeFlare = outdoor * t * t * (0.85 + 0.4 * Math.min(1, speed / 6))
          pos[i3] = px + vx + (ax + u * edgeFlare) * subDt2
          pos[i3 + 1] = py + vy + ay * subDt2
          pos[i3 + 2] = pz + vz + (az + 0.45 * outdoor * flex) * subDt2

          // Soft guide toward cab-safe envelope while tucked inside Omega's doorway.
          if (cabGuide > 0.001) {
            const pull = clamp(cabGuide * (0.35 + 0.45 * cabGuide), 0, 0.85)
            pos[i3] = lerp(pos[i3], target[i3], pull)
            pos[i3 + 1] = lerp(pos[i3 + 1], target[i3 + 1], pull)
            pos[i3 + 2] = lerp(pos[i3 + 2], target[i3 + 2], pull)
          } else if (highSpeedGuide > 0.001) {
            pos[i3] = lerp(pos[i3], target[i3], highSpeedGuide)
            pos[i3 + 1] = lerp(pos[i3 + 1], target[i3 + 1], highSpeedGuide)
            pos[i3 + 2] = lerp(pos[i3 + 2], target[i3 + 2], highSpeedGuide)
          }
        }
      }

      // 2. Iterative distance, bending, and solid body/tail/ground collision constraints.
      for (let iter = 0; iter < SIM_ITERS; iter++) {
        // Re-pin shoulder row.
        for (let c = 0; c < SIM_COLS; c++) {
          const i3 = c * 3
          pos[i3] = target[i3]
          pos[i3 + 1] = target[i3 + 1]
          pos[i3 + 2] = target[i3 + 2]
        }

        // Structural vertical constraints (top-down inextensible linen warp eliminates rubbery sag).
        for (let r = 0; r < SIM_ROWS - 1; r++) {
          for (let c = 0; c < SIM_COLS; c++) {
            const i = r * SIM_COLS + c
            const j = (r + 1) * SIM_COLS + c
            this.satisfyDistance(i, j, this.segV[i], r === 0 ? 1 : 0.96, r === 0)
          }
        }
        // Final top-down max-length clamp so gravity never stretches the hem past its authored drop.
        if (iter === SIM_ITERS - 1) {
          for (let r = 0; r < SIM_ROWS - 1; r++) {
            for (let c = 0; c < SIM_COLS; c++) {
              const i = r * SIM_COLS + c
              const j = (r + 1) * SIM_COLS + c
              this.satisfyMaxDistance(i, j, this.segV[i] * 1.01, true)
            }
          }
        }

        // Structural horizontal constraints (gentle weft compliance preserves natural vertical pleats).
        for (let r = 1; r < SIM_ROWS; r++) {
          for (let c = 0; c < SIM_COLS - 1; c++) {
            const i = r * SIM_COLS + c
            this.satisfyDistance(i, i + 1, this.segH[i], 0.52, false)
          }
        }

        // Shear diagonals prevent grid collapse without making the cape rigid.
        for (let r = 0; r < SIM_ROWS - 1; r++) {
          for (let c = 0; c < SIM_COLS; c++) {
            const i = r * SIM_COLS + c
            if (c + 1 < SIM_COLS) {
              this.satisfyDistance(i, (r + 1) * SIM_COLS + c + 1, this.segD1[i], 0.24, r === 0)
            }
            if (c > 0) {
              this.satisfyDistance(i, (r + 1) * SIM_COLS + c - 1, this.segD2[i], 0.24, r === 0)
            }
          }
        }

        // Soft vertical bending constraint (r to r+2) gives smooth sweeping curves instead of sharp kinks.
        if (iter === 0 || iter === SIM_ITERS - 1) {
          for (let r = 0; r < SIM_ROWS - 2; r++) {
            for (let c = 0; c < SIM_COLS; c++) {
              const i = r * SIM_COLS + c
              const k = (r + 2) * SIM_COLS + c
              const rest2 = (this.segV[i] + this.segV[(r + 1) * SIM_COLS + c]) * 0.96
              this.satisfyMinDistance(i, k, rest2 * 0.78, 0.16, r === 0)
            }
          }
        }

        // Solid body, pelvis, arm, tail, cab, and ground collisions.
        this.applyClothCollisions(gather, transferring, seat, hearth, leftArm, rightArm)
      }
    }

    this.computeClothNormals()
  }

  private satisfyDistance(i: number, j: number, restLen: number, stiffness: number, pinI: boolean): void {
    const pos = this.clothPos
    const i3 = i * 3, j3 = j * 3
    const dx = pos[j3] - pos[i3]
    const dy = pos[j3 + 1] - pos[i3 + 1]
    const dz = pos[j3 + 2] - pos[i3 + 2]
    const dist = Math.hypot(dx, dy, dz)
    if (dist < 1e-6 || !Number.isFinite(dist)) return
    const diff = (dist - restLen) / dist * stiffness
    if (pinI) {
      pos[j3] -= dx * diff
      pos[j3 + 1] -= dy * diff
      pos[j3 + 2] -= dz * diff
    } else {
      const half = 0.5 * diff
      pos[i3] += dx * half
      pos[i3 + 1] += dy * half
      pos[i3 + 2] += dz * half
      pos[j3] -= dx * half
      pos[j3 + 1] -= dy * half
      pos[j3 + 2] -= dz * half
    }
  }

  private satisfyMaxDistance(i: number, j: number, maxLen: number, pinI: boolean): void {
    const pos = this.clothPos
    const i3 = i * 3, j3 = j * 3
    const dx = pos[j3] - pos[i3]
    const dy = pos[j3 + 1] - pos[i3 + 1]
    const dz = pos[j3 + 2] - pos[i3 + 2]
    const dist = Math.hypot(dx, dy, dz)
    if (dist <= maxLen || dist < 1e-6 || !Number.isFinite(dist)) return
    const diff = (dist - maxLen) / dist
    if (pinI) {
      pos[j3] -= dx * diff
      pos[j3 + 1] -= dy * diff
      pos[j3 + 2] -= dz * diff
    } else {
      const half = 0.5 * diff
      pos[i3] += dx * half
      pos[i3 + 1] += dy * half
      pos[i3 + 2] += dz * half
      pos[j3] -= dx * half
      pos[j3 + 1] -= dy * half
      pos[j3 + 2] -= dz * half
    }
  }

  private satisfyMinDistance(i: number, j: number, minLen: number, stiffness: number, pinI: boolean): void {
    const pos = this.clothPos
    const i3 = i * 3, j3 = j * 3
    const dx = pos[j3] - pos[i3]
    const dy = pos[j3 + 1] - pos[i3 + 1]
    const dz = pos[j3 + 2] - pos[i3 + 2]
    const dist = Math.hypot(dx, dy, dz)
    if (dist >= minLen || dist < 1e-6 || !Number.isFinite(dist)) return
    const diff = (dist - minLen) / dist * stiffness
    if (pinI) {
      pos[j3] -= dx * diff
      pos[j3 + 1] -= dy * diff
      pos[j3 + 2] -= dz * diff
    } else {
      const half = 0.5 * diff
      pos[i3] += dx * half
      pos[i3 + 1] += dy * half
      pos[i3 + 2] += dz * half
      pos[j3] -= dx * half
      pos[j3 + 1] -= dy * half
      pos[j3 + 2] -= dz * half
    }
  }

  private applyClothCollisions(
    gather: number, transferring: boolean, seat: number, hearth: number,
    leftArm: number, rightArm: number,
  ): void {
    const pos = this.clothPos
    const target = this.clothTarget
    const gpx = this.groundPointTorso.x
    const gpy = this.groundPointTorso.y
    const gpz = this.groundPointTorso.z
    const gnx = this.groundNormalTorso.x
    const gny = this.groundNormalTorso.y
    const gnz = this.groundNormalTorso.z
    const checkGround = !seat && (!transferring || gather < 0.25)
    const cabEnvelope = transferring ? smoothstep(gather, 0.15, 0.72) : 0

    for (let r = 1; r < SIM_ROWS; r++) {
      const t = r / (SIM_ROWS - 1)
      for (let c = 0; c < SIM_COLS; c++) {
        const i = r * SIM_COLS + c
        const i3 = i * 3
        const u = 2 * c / (SIM_COLS - 1) - 1
        let x = pos[i3], y = pos[i3 + 1], z = pos[i3 + 2]

        // 1. Torso & upper back capsule clearance (zero clipping into backplate, waist, or chest).
        if (y > -0.08 && y < 0.44 && Math.abs(x) < 0.28) {
          const chestBack = 0.172 + 0.028 * smoothstep(y, 0.08, 0.34) - 0.28 * x * x
          if (z < chestBack) {
            z = chestBack
          }
        }

        // 2. Retreating upper arm / shoulder clearance on rows 1..3.
        if (r <= 3) {
          const armPush = (u < 0 ? leftArm : rightArm) * smoothstep(Math.abs(u), 0.24, 0.78) * (1 - smoothstep(t, 0.22, 0.6))
          if (armPush > 0.001) {
            const minZ = 0.22 + armPush * 0.85
            if (z < minZ) z = minZ
          }
        }

        // 3. Pelvis, hips & rear thighs clearance (keeps cloth draped smoothly over crouched/sitting hips).
        if (y <= -0.02 && y > -0.62 && Math.abs(x) < 0.27) {
          const hipBack = 0.162 + hearth * 0.075 * (1 - smoothstep(Math.abs(y + 0.24), 0.1, 0.36)) - 0.32 * x * x
          if (z < hipBack) {
            z = hipBack
          }
        }

        // 4. Live elbow & full tail capsule clearance (reserve room for deep linen pleats & chord cuts).
        if (!seat && this.hasElbows) {
          for (let e = 0; e < 2; e++) {
            const elbow = e === 0 ? this.leftElbowTorso : this.rightElbowTorso
            const dx = x - elbow.x, dy = y - elbow.y, dz = z - elbow.z
            const rad = 0.118
            const d2 = dx * dx + dy * dy + dz * dz
            if (d2 < rad * rad) {
              if (d2 > 1e-6) {
                const d = Math.sqrt(d2)
                const push = rad - d
                const nx = dx / d, ny = dy / d, nz = Math.max(dz / d, 0.55)
                const nl = Math.hypot(nx, ny, nz)
                x += (nx / nl) * push
                y += (ny / nl) * push
                z += (nz / nl) * push
              } else {
                z += rad
              }
            }
          }
        }
        if (!seat) {
          for (let s = 0; s < LINKS; s++) {
            const a = this.spineTorso[s], b = this.spineTorso[s + 1]
            const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z
            const ab2 = abx * abx + aby * aby + abz * abz
            const proj = ab2 > 1e-8 ? clamp(((x - a.x) * abx + (y - a.y) * aby + (z - a.z) * abz) / ab2, 0, 1) : 0
            const cx = a.x + abx * proj, cy = a.y + aby * proj, cz = a.z + abz * proj
            const dx = x - cx, dy = y - cy, dz = z - cz
            const frac = (s + proj) / LINKS
            const rad = 0.065 * Math.pow(1 - frac, 1.18) + 0.088
            const d2 = dx * dx + dy * dy + dz * dz
            if (d2 < rad * rad) {
              if (d2 > 1e-6) {
                const d = Math.sqrt(d2)
                const push = rad - d
                const nx = dx / d
                const ny = Math.max(dy / d, 0.25)
                const nz = Math.max(dz / d, 0.65)
                const nl = Math.hypot(nx, ny, nz)
                x += (nx / nl) * push
                y += (ny / nl) * push
                z += (nz / nl) * push
              } else {
                z += rad
              }
            }
          }
        }

        // 5. Snow / ground plane clearance (hem glides and pools cleanly on the snow).
        if (checkGround) {
          const planeDist = (x - gpx) * gnx + (y - gpy) * gny + (z - gpz) * gnz
          const minFloor = 0.032
          if (planeDist < minFloor) {
            const lift = minFloor - planeDist
            x += gnx * lift
            y += gny * lift
            z += gnz * lift
            // Spread pooled hem gently rearward when pressed against snow.
            z += lift * 0.35
          }
        }

        // 6. Cab/door/boot envelope during Omega cabin transit (keeps zero cabin/door/boot intersections).
        if (cabEnvelope > 0.001) {
          const tx = target[i3], ty = target[i3 + 1], tz = target[i3 + 2]
          const maxDev = lerp(0.16, 0.018, cabEnvelope)
          const dx = x - tx, dy = y - ty, dz = z - tz
          const d2 = dx * dx + dy * dy + dz * dz
          if (d2 > maxDev * maxDev) {
            const s = maxDev / Math.sqrt(d2)
            x = tx + dx * s
            y = ty + dy * s
            z = tz + dz * s
          }
        }

        pos[i3] = x
        pos[i3 + 1] = y
        pos[i3 + 2] = z
      }
    }
  }

  private computeClothNormals(): void {
    const pos = this.clothPos
    const norm = this.clothNormal
    for (let r = 0; r < SIM_ROWS; r++) {
      const r0 = Math.max(0, r - 1), r1 = Math.min(SIM_ROWS - 1, r + 1)
      for (let c = 0; c < SIM_COLS; c++) {
        const c0 = Math.max(0, c - 1), c1 = Math.min(SIM_COLS - 1, c + 1)
        const a = (r * SIM_COLS + c0) * 3, b = (r * SIM_COLS + c1) * 3
        const d = (r0 * SIM_COLS + c) * 3, e = (r1 * SIM_COLS + c) * 3
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
        const vx = pos[e] - pos[d], vy = pos[e + 1] - pos[d + 1], vz = pos[e + 2] - pos[d + 2]
        // Outward back normal (+Z when hanging down along -Y and spanning +X).
        let nx = uy * vz - uz * vy
        let ny = uz * vx - ux * vz
        let nz = ux * vy - uy * vx
        const len = Math.hypot(nx, ny, nz)
        const i3 = (r * SIM_COLS + c) * 3
        if (len > 1e-6) {
          norm[i3] = nx / len
          norm[i3 + 1] = ny / len
          norm[i3 + 2] = nz / len
        } else {
          norm[i3] = 0
          norm[i3 + 1] = 0
          norm[i3 + 2] = 1
        }
      }
    }
  }

  /** Smooth Catmull-Rom bicubic sample of the 9x9 cloth grid at u in [-1, 1], t in [0, 1]. */
  private sampleClothSurface(u: number, t: number, outPos: T.Vector3, outNorm: T.Vector3): void {
    const pos = this.clothPos
    const norm = this.clothNormal
    const fc = clamp((u + 1) * 0.5 * (SIM_COLS - 1), 0, SIM_COLS - 1)
    const fr = clamp(t * (SIM_ROWS - 1), 0, SIM_ROWS - 1)
    const c1 = Math.min(SIM_COLS - 2, Math.floor(fc))
    const r1 = Math.min(SIM_ROWS - 2, Math.floor(fr))
    const tc = fc - c1
    const tr = fr - r1
    const c0 = Math.max(0, c1 - 1), c2 = c1 + 1, c3 = Math.min(SIM_COLS - 1, c1 + 2)
    const r0 = Math.max(0, r1 - 1), r2 = r1 + 1, r3 = Math.min(SIM_ROWS - 1, r1 + 2)
    const rows = [r0, r1, r2, r3]
    for (let k = 0; k < 4; k++) {
      const base = rows[k] * SIM_COLS
      const i0 = (base + c0) * 3, i1 = (base + c1) * 3, i2 = (base + c2) * 3, i3 = (base + c3) * 3
      this.sampleColX[k] = catmull(pos[i0], pos[i1], pos[i2], pos[i3], tc)
      this.sampleColY[k] = catmull(pos[i0 + 1], pos[i1 + 1], pos[i2 + 1], pos[i3 + 1], tc)
      this.sampleColZ[k] = catmull(pos[i0 + 2], pos[i1 + 2], pos[i2 + 2], pos[i3 + 2], tc)
      this.sampleNormX[k] = catmull(norm[i0], norm[i1], norm[i2], norm[i3], tc)
      this.sampleNormY[k] = catmull(norm[i0 + 1], norm[i1 + 1], norm[i2 + 1], norm[i3 + 1], tc)
      this.sampleNormZ[k] = catmull(norm[i0 + 2], norm[i1 + 2], norm[i2 + 2], norm[i3 + 2], tc)
    }
    outPos.set(
      catmull(this.sampleColX[0], this.sampleColX[1], this.sampleColX[2], this.sampleColX[3], tr),
      catmull(this.sampleColY[0], this.sampleColY[1], this.sampleColY[2], this.sampleColY[3], tr),
      catmull(this.sampleColZ[0], this.sampleColZ[1], this.sampleColZ[2], this.sampleColZ[3], tr),
    )
    outNorm.set(
      catmull(this.sampleNormX[0], this.sampleNormX[1], this.sampleNormX[2], this.sampleNormX[3], tr),
      catmull(this.sampleNormY[0], this.sampleNormY[1], this.sampleNormY[2], this.sampleNormY[3], tr),
      catmull(this.sampleNormZ[0], this.sampleNormZ[1], this.sampleNormZ[2], this.sampleNormZ[3], tr),
    )
    if (outNorm.lengthSq() > 1e-8) outNorm.normalize()
    else outNorm.set(0, 0, 1)
  }

  private writeCape(
    p: ReyPoseInput, speed: number, forward: number, lateral: number, vertical: number, steer: number,
    gather: number, loose: number, free: number, clearance: number,
    dt: number, reset: boolean, grab: number, seat: number, hearth: number,
  ): void {
    const { width, shoulder, drop } = this.detail
    const columns = width + 1
    const { depth: foldDepth, hemRise, waveSin, waveCos } = this.capeFolds
    // Keep a rearward minimum against the moving limbs, including reverse motion.
    const reach = 0.18 * this.tow + this.clearance
    const pitch = clamp(0.27 + this.lift + 0.38 * this.gravity.z + reach, 0.23 + reach, 1.24)
    const drift = clamp(this.drift + this.gravity.x * 0.16, -0.25, 0.25)
    const airflow = Math.min(1, speed / 16)
    // Integrate unit tangents down the linen for the reference cab/high-speed envelope.
    const drag = Math.min(1, Math.max(0, this.lift) * 1.7) * reyCapeDrag.value
    const base = clamp(pitch + .39 * drag + .28 * this.arc.value, .22, 1.53)
    let fall = 0, trail = 0
    for (let i = 0; i < BANDS; i++) {
      const band = this.bands[i], prev = this.bands[i - 1]
      const wave = Math.sin(this.phase * 2 - i * 1.3)
      const goal = base + (.095 + .15 * airflow) * wave - .045 * i
      band.pitch.step(prev ? lerp(prev.pitch.value, goal, .4) : goal, dt, 17, reset)
      band.sweep.step(prev ? lerp(prev.sweep.value, drift, .24) : drift, dt, 15, reset)
      const blown = clamp(Math.max(clearance, band.pitch.value), .19, 1.59)
      const hang = Math.atan2(this.gravity.z, -this.gravity.y) + .022 * wave
      const angle = lerp(pitch, lerp(blown, hang, this.rest), loose)
      fall += Math.cos(angle) / BANDS
      trail += Math.sin(angle) / BANDS
      band.fall = fall
      band.trail = trail
    }
    const flutter = 0.006 + airflow * 0.028 + loose * (.007 + .018 * airflow)
    const phaseSin = Math.sin(this.phase), phaseCos = Math.cos(this.phase)
    const rest = this.rest * loose
    // Tension draws the two forward folds back before the shoulders turn.
    // Leave the collar stitches fixed. Resolve the air stream in the same
    // torso frame so it cannot drag a loose row back through the rider.
    const tension = smoothstep(grab, 0, .58)
    if (grab) {
      this.local.copy(this.torsoMatrix).invert()
      this.tangent.set(0, 0, 1).transformDirection(this.local)
      this.up.set(0, 1, 0).transformDirection(this.local)
    }
    const left = this.armClearance(this.rig.leftArm) * Math.max(loose, p.transferring ? 1 - gather : 0)
    const right = this.armClearance(this.rig.rightArm) * Math.max(loose, p.transferring ? 1 - gather : 0)

    // Step the shared 9x9 Verlet cloth lattice in torso space.
    this.computeClothTargets(gather, loose, tension, rest, airflow, drift, pitch, left, right)
    this.stepCloth(
      dt, reset, speed, forward, lateral, vertical, steer, gather, free, seat, hearth,
      !!p.transferring, left, right,
    )

    for (let col = 0; col <= width; col++) {
      const u = 2 * col / width - 1
      const edge = u * u
      const angle = u * COLLAR.halfArc
      const rootX = COLLAR.radiusX * Math.sin(angle)
      const rootZ = COLLAR.z + COLLAR.radiusZ * Math.cos(angle)
      const wrap = smoothstep(Math.abs(u), .56, 1) * (1 - tension)
      // Round the shoulder before drawing the edges inward. The seam is
      // tucked into the suit, but the first loose row must clear its shell.
      const shoulderControl = rootX + (.066 + .087 * tension) * u
      const shoulderX = (.30 - .065 * tension) * u
      const shoulderY = .37 - .064 * tension - (.026 + .022 * rest) * edge
      // Carry the yoke over a retreating elbow. Keep the central folds
      // free and the outer seam behind the arm through the backswing.
      const overArm = (u < 0 ? left : right) * smoothstep(Math.abs(u), .27, .75)
      const shoulderZ = 0.245 - 0.034 * edge + 0.05 * this.tow + overArm
      for (let row = 0; row <= shoulder; row++) {
        const index = row * columns + col
        const t = row / shoulder
        const roll = 4 * t * (1 - t)
        const crest = .063 * wrap * roll * roll * smoothstep(t, .32, .66)
        const pleat = foldDepth[index] * t * t
        // The open edges turn forward onto the yoke, over the shoulder and then rearward.
        // The back of the collar hangs rearward from its first row.
        let sx = cubic(rootX, shoulderControl, shoulderX + .012 * u, shoulderX, t)
        let sy = cubic(COLLAR.y, .451 - .026 * wrap, shoulderY + .117 - .06 * tension, shoulderY, t) + crest + .55 * pleat
        let sz = cubic(rootZ, lerp(rootZ + .045 + .055 * tension, -.182, wrap), lerp(shoulderZ - .055, -.062, wrap), shoulderZ, t)
          + pleat * (1 - 1.45 * wrap * roll)
        if (row > 0 && !seat && gather < 0.2 && this.hasElbows) {
          for (let e = 0; e < 2; e++) {
            const elbow = e === 0 ? this.leftElbowTorso : this.rightElbowTorso
            const dx = sx - elbow.x, dy = sy - elbow.y, dz = sz - elbow.z
            const rad = 0.082
            const d2 = dx * dx + dy * dy + dz * dz
            if (d2 < rad * rad && d2 > 1e-6) {
              const d = Math.sqrt(d2)
              const push = rad - d
              const nz = Math.max(dz / d, 0.55)
              const nl = Math.hypot(dx / d, dy / d, nz)
              sx += (dx / d / nl) * push
              sy += (dy / d / nl) * push
              sz += (nz / nl) * push
            }
          }
        }
        this.write(index, this.torsoMatrix, sx, sy, sz)
      }
      for (let row = 1; row <= drop; row++) {
        // Spend the last strip on the binding without adding a row or a separate draw.
        const index = (shoulder + row) * columns + col
        const t = dropProgress(row, drop)
        const slack = 1 - t
        this.sampleClothSurface(u, t, this.point, this.cross)
        // Layer subtle authored linen pleats and micro-ripples along the simulated cloth surface normal.
        const fold = foldDepth[index] * (1 - .32 * rest * t) * (1 - 0.35 * gather)
        const waveWeight = flutter * t * (1 - 0.25 * t) * (1 - 0.22 * edge) * (1 - 0.75 * gather)
        const microWave = waveWeight * (phaseSin * waveCos[index] + phaseCos * waveSin[index])
        const relief = fold + microWave
        const hemCurl = hemRise[index] * (1 - 0.55 * gather)
        let x = this.point.x + this.cross.x * relief
        let y = this.point.y + this.cross.y * relief + hemCurl
        let z = this.point.z + this.cross.z * relief
        // Slight vertical-pleat softening right below the shoulder seam for seamless yoke join.
        if (slack > 0.75) {
          const seam = smoothstep(slack, 0.75, 1)
          y += fold * 0.35 * seam
        }
        if (grab) {
          const length = capeLengthAt(u) * t
          const hem = this.cross.set(x, shoulderY, shoulderZ + fold)
            .addScaledVector(this.tangent, length * .94)
            .addScaledVector(this.up, length * .25 + microWave + hemCurl)
          hem.z = Math.max(hem.z, shoulderZ)
          const v = this.point.set(x, y, z).lerp(hem, grab)
          this.write(index, this.torsoMatrix, v.x, v.y, v.z)
        } else {
          if (!seat && gather < 0.2) {
            // Post-pleat clearance guarantees deep inward linen folds & triangle chords never touch elbows or tail.
            if (this.hasElbows) {
              for (let e = 0; e < 2; e++) {
                const elbow = e === 0 ? this.leftElbowTorso : this.rightElbowTorso
                const dx = x - elbow.x, dy = y - elbow.y, dz = z - elbow.z
                const rad = 0.088
                const d2 = dx * dx + dy * dy + dz * dz
                if (d2 < rad * rad) {
                  if (d2 > 1e-6) {
                    const d = Math.sqrt(d2)
                    const push = rad - d
                    const nz = Math.max(dz / d, 0.55)
                    const nl = Math.hypot(dx / d, dy / d, nz)
                    x += (dx / d / nl) * push
                    y += (dy / d / nl) * push
                    z += (nz / nl) * push
                  } else {
                    z += rad
                  }
                }
              }
            }
            for (let s = 0; s < LINKS; s++) {
              const a = this.spineTorso[s], b = this.spineTorso[s + 1]
              const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z
              const ab2 = abx * abx + aby * aby + abz * abz
              const proj = ab2 > 1e-8 ? clamp(((x - a.x) * abx + (y - a.y) * aby + (z - a.z) * abz) / ab2, 0, 1) : 0
              const cx = a.x + abx * proj, cy = a.y + aby * proj, cz = a.z + abz * proj
              const dx = x - cx, dy = y - cy, dz = z - cz
              const frac = (s + proj) / LINKS
              const rad = 0.065 * Math.pow(1 - frac, 1.18) + 0.056
              const d2 = dx * dx + dy * dy + dz * dz
              if (d2 < rad * rad) {
                if (d2 > 1e-6) {
                  const d = Math.sqrt(d2)
                  const push = rad - d
                  const ny = Math.max(dy / d, 0.25)
                  const nz = Math.max(dz / d, 0.62)
                  const nl = Math.hypot(dx / d, ny, nz)
                  x += (dx / d / nl) * push
                  y += (ny / nl) * push
                  z += (nz / nl) * push
                } else {
                  z += rad
                }
              }
            }
          }
          this.write(index, this.torsoMatrix, x, y, z)
        }
      }
    }
  }

  private armClearance(arm?: ReyRig['leftArm']): number {
    if (!arm) return 0
    const elbow = this.point.copy(arm.elbow.position).applyQuaternion(arm.shoulder.quaternion)
    const wrist = this.cross.copy(arm.wrist.position).applyQuaternion(arm.elbow.quaternion)
      .applyQuaternion(arm.shoulder.quaternion).add(elbow)
    return Math.max(0, elbow.z - .095, wrist.z - .14)
  }

  /** Constant length links. Integrate a travelling bend rather than moving
   * just the end point. The tip continues to move when the hips stop. */
  private tailChain(p: ReyPoseInput, speed: number, flick: number, hearth = 0): number {
    const run = smoothstep(speed, 1, 10)
    const brace = p.climb ? .46 * smoothstep(p.climb.time, .12, .72) * (1 - smoothstep(p.climb.time, 1, 1.56)) : 0
    const sweep = bounded(p.sweep ?? 0, -1, 1)
    const grab = bounded(p.grab ?? 0, 0, 1)
    const arch = brace + grab * (.24 + .22 * sweep) + .63 * run + (.45 - .17 * run) * this.arc.value + .65 * this.tailRise
    // Bury the first ring under the belt and sweep out of the hip
    // before hanging down. The cap must stay inside the suit.
    const rest = Math.max(this.rest, hearth * 0.85)
    this.spine[0].set(0, -.043 + rest * .058, .115 - rest * .075)
    for (let i = 1; i <= LINKS; i++) {
      const t = (i - .5) / LINKS
      const phase = this.tailPhase - (4.5 + 1.1 * rest) * t
      const sway = reyTailWave.value * (.23 + .44 * t) * Math.sin(phase)
      const yaw = sway * (1 - .56 * grab) + t * (1.9 * this.tailTurn + .48 * flick - .72 * grab * sweep) - this.rig.pelvis.rotation.y
      const down = 1.28 - 1.58 * t ** 3 - arch * (1.15 - .55 * t)
        + .15 * t * Math.cos(phase) - .24 * Math.abs(flick) * t
      const back = Math.cos(down)
      const link = this.spine[i].set(back * Math.sin(yaw), -Math.sin(down), back * Math.cos(yaw))
      if (rest > .001) {
        // Bend sideways even on the vertical stretch. Yaw alone would
        // make the wave vanish as the tangent approaches straight down.
        const hearthCurl = hearth * 0.62 * t
        const sweep = reyTailWave.value * (.105 + .68 * t) * Math.sin(phase) + .47 * flick * t + hearthCurl
        const curl = .48 + 1.02 * smoothstep(t, 0, .3) - 2.09 * smoothstep(t, .44, 1)
          + (.055 + .27 * t) * Math.cos(phase)
        this.point.set(Math.sin(sweep), -Math.sin(curl) * Math.cos(sweep), Math.cos(curl) * Math.cos(sweep))
        link.lerp(this.point, rest).normalize()
      }
      link.multiplyScalar((.91 + .11 * rest) / LINKS).add(this.spine[i - 1])
    }
    // Sample under the tip once and use the local support plane along
    // the chain. Bend the last links gradually as they approach the snow.
    const root = p.root ?? this.rig.object
    const frame = this.tailMatrix.multiplyMatrices(root.matrixWorld, this.pelvisMatrix)
    const tip = this.point.copy(this.spine[LINKS]).applyMatrix4(frame)
    const y = root.matrixWorld.elements[13]
    const { normal, point } = this.ground
    if (!p.terrain?.(tip.x, tip.z, y, this.ground) || normal.y < .2) {
      normal.set(0, 1, 0)
      point.set(0, y - REY_REST_HEIGHT, 0)
    }
    const up = this.up.set(0, 1, 0).transformDirection(this.local.copy(frame).invert())
    this.local.copy(this.rig.torso.matrix).invert()
    let clearance = 0
    for (let i = 1; i <= LINKS; i++) {
      const joint = this.spine[i]
      const gap = this.point.copy(joint).applyMatrix4(frame).sub(point).dot(normal) / normal.y
      const offset = .015 + .065 * (1 - i / LINKS) - gap
      joint.addScaledVector(up, .5 * (offset + Math.hypot(offset, .05)))
      // Tangent from the yoke over the thickest part of the tail, in
      // torso space. Reserve space for the deepest inward linen pleat.
      const v = this.point.copy(joint).applyMatrix4(this.local)
      const reach = v.distanceToSquared(this.cross.set(0, .37, .245))
      const under = (1 - smoothstep(Math.abs(v.x), .36, .5)) * (1 - smoothstep(reach, .96, 1.22))
      clearance = Math.max(clearance, under * (Math.atan2(v.z - .245, .37 - v.y) + .11))
    }
    return clearance
  }

  private writeTail(speed: number, board: number, glide: number, deflection: number, lift: number, flick: number, loose: number): void {
    const { rings, sides } = this.detail
    const tipX = this.tailTurn + .19 * flick + Math.sin(this.phase - 1.5) * (0.043 + Math.min(0.04, speed * 0.005))
    const midX = this.tailTurn * 0.48 + Math.sin(this.phase) * 0.052
    // Let the tail stream behind the runner. Rotate the curve as a unit so
    // its length stays constant and the tip clears the recovering heel.
    lift += (1 - loose) * (1 - board) * (1 - glide) * (1 - this.tow) * Math.min(.49, Math.max(0, speed - 2) * .072)
    const tipY = -.565 + .065 * Math.abs(flick) + .14 * glide + this.tailRise + .12 * this.lift
    const tipZ = .455 + .09 * board + .10 * glide + .13 * this.lift
    const rootY = -0.043, rootZ = 0.115
    let frame = this.pelvisMatrix
    if (deflection !== 0 || lift !== 0) {
      // Rotate the entire sweep about its first ring. This keeps the root pinned
      // and preserves the length, radius and perpendicular frame of every ring.
      frame = this.tailMatrix.makeRotationFromEuler(this.tailAngles.set(-lift, 0, deflection))
      const pivot = this.point.set(0, rootY, rootZ).applyMatrix4(frame)
      frame.setPosition(-pivot.x, rootY - pivot.y, rootZ - pivot.z).premultiply(this.pelvisMatrix)
    }
    // Per-ring perpendicular frame keeps a round cross-section through turns.
    for (let ring = 0; ring < rings; ring++) {
      // Concentrate the existing rings around the free curl at rest.
      const fraction = ring / rings
      const t = fraction + .26 * loose * this.rest * fraction * (1 - fraction)
      const s = 1 - t
      const n = t * LINKS, i = Math.floor(n)
      const center = this.point.lerpVectors(this.spine[i], this.spine[i + 1], n - i)
      const x = lerp(cubic(0, 0, midX, tipX, t), center.x, loose)
      const y = lerp(cubic(rootY, -0.27, tipY - 0.047, tipY, t), center.y, loose)
      const z = lerp(cubic(rootZ, 0.174, tipZ - 0.17, tipZ, t), center.z, loose)
      this.tangent.set(
        2 * s * t * midX + t * t * (tipX - midX),
        -0.227 * s * s + 2 * s * t * (tipY + 0.223) + 0.047 * t * t,
        0.059 * s * s + 2 * s * t * (tipZ - 0.344) + 0.17 * t * t,
      ).normalize()
      if (loose) {
        this.cross.subVectors(this.spine[i + 1], this.spine[Math.max(0, i - 1)]).normalize()
        this.tangent.lerp(this.cross, loose).normalize()
      }
      this.cross.set(1, 0, 0).addScaledVector(this.tangent, -this.tangent.x).normalize()
      this.up.crossVectors(this.tangent, this.cross)
      const radius = 0.065 * (1 - t) ** 1.18
      for (let side = 0; side < sides; side++) {
        const a = side * Math.PI * 2 / sides
        const across = radius * Math.cos(a)
        const above = 0.89 * radius * Math.sin(a)
        this.write(this.tailStart + ring * sides + side, frame,
          x + this.cross.x * across + this.up.x * above,
          y + this.cross.y * across + this.up.y * above,
          z + this.cross.z * across + this.up.z * above)
      }
    }
    const tip = this.spine[LINKS]
    this.write(this.position.count - 1, frame, lerp(tipX, tip.x, loose), lerp(tipY, tip.y, loose), lerp(tipZ, tip.z, loose))
  }

  private write(index: number, matrix: T.Matrix4, x: number, y: number, z: number): void {
    this.point.set(x, y, z).applyMatrix4(matrix)
    this.position.setXYZ(index, this.point.x, this.point.y, this.point.z)
  }
}
