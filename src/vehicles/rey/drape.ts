import { DEFAULT_SKIN } from '../../../shared/protocol'
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import type { ReyPoseInput, ReyRig } from './ReyRig'
import { boardDeckHeight, REY_BOARD_LENGTH, REY_BOARD_WIDTH } from './boardContact'
import { riderContact } from '../../world/npcContact'
import type { Vector3 } from 'three/webgpu'
import { REY_REST_HEIGHT, reyCapeDrag, reyTailWave } from './params'

const LINEN = '#eee0c8'
const COLLAR = { y: 0.451, z: 0.005, radiusX: 0.119, radiusZ: 0.113, halfArc: 2.13 }
// Each return rolls into a recessed flex ring. The next shell grows out
// of that same loop, so there are no independent pieces to part or clash.
// Stations are fractions of the posed centreline, including in the carve.
type Station = readonly [distance: number, build: number, finish: 'seal' | 'shell' | 'lip' | 'skin']
// Keep the entire return on the body side of halfway, even when the
// coarse tip spans a bend with a shorter chord than the collision spine.
const CUFF_END = .485
const sleeve: Station[] = [
  [0, 0, 'seal'], [.041, .010, 'lip'], [.060, .012, 'shell'], [.127, .010, 'shell'],
  [.139, .003, 'seal'], [.154, .010, 'shell'], [.232, .010, 'shell'],
  [.244, .002, 'seal'], [.259, .009, 'shell'], [.331, .009, 'shell'],
  [.344, .002, 'seal'], [.360, .008, 'shell'], [.424, .008, 'shell'],
  [.437, .002, 'seal'], [.452, .008, 'lip'], [.473, .008, 'lip'],
  [CUFF_END, 0, 'skin'], [.60, 0, 'skin'], [.72, 0, 'skin'], [.82, 0, 'skin'], [.92, 0, 'skin'],
]
const midSleeve = [0, 2, 7, 15, 16, 18, 19].map(i => sleeve[i])
const DETAIL = [
  { width: 26, shoulder: 6, drop: 9, rings: sleeve.length, sides: 10, stations: sleeve },
  { width: 12, shoulder: 3, drop: 6, rings: midSleeve.length, sides: 6, stations: midSleeve },
] as const

// Odd grids share the exact centre hem when changing detail.
const SIM_COUNT = 11 * 11
const SIM_SUBSTEPS = 3
const SIM_ITERS = 5
const GRAVITY_ACCEL = 9.81
const MAX_LOCAL_RADIUS = 1.66

const { clamp, lerp, smoothstep } = T.MathUtils
// Ease the taper through the cuff so the exposed half keeps its volume.
const tailRadius = (t: number) => .065 * (1 - t) ** (1.18 - .18 * smoothstep(t, .32, .72))
const dropProgress = (row: number, drop: number) => row === drop ? 1 : .974 * row / (drop - 1)
const CAPE_FOLDS = DETAIL.map(({ width, shoulder, drop }) => {
  const columns = width + 1
  const depth = new Float32Array(columns * (shoulder + drop + 1))
  const shade = new Float32Array(depth.length)
  const hemRise = new Float32Array(depth.length)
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
    }
  }
  return { depth, shade, hemRise }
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
  private readonly arcLength = new Float32Array(LINKS + 1)
  private readonly spineTorso = Array.from({ length: LINKS + 1 }, () => new T.Vector3())
  private readonly capsules = Array.from({ length: LINKS + 8 }, () => ({
    start: new T.Vector3(), axis: new T.Vector3(), min: new T.Vector3(), max: new T.Vector3(),
    invLengthSq: 0, radius: 0,
  }))
  private capsuleCount = 0
  private tailCapsule = 0
  private readonly separation = new T.Vector3()
  private readonly boardToTorso = new T.Matrix4()
  private readonly torsoToBoard = new T.Matrix4()
  private boardContact = false
  private cushion?: Readonly<Vector3>
  private deckSide = 1
  private readonly ground = { point: new T.Vector3(), normal: new T.Vector3() }
  private readonly local = new T.Matrix4()
  private readonly arc = new Spring()

  private readonly size: number
  private readonly clothPos = new Float32Array(SIM_COUNT * 3)
  private readonly clothPrev = new Float32Array(SIM_COUNT * 3)
  private readonly clothTarget = new Float32Array(SIM_COUNT * 3)
  private readonly clothNormal = new Float32Array(SIM_COUNT * 3)
  private readonly segV = new Float32Array(SIM_COUNT)
  private readonly segH = new Float32Array(SIM_COUNT)
  private readonly diagonal = new Float32Array(SIM_COUNT)
  private readonly velocity = new Float32Array(SIM_COUNT * 3)
  private readonly force = new Float32Array(SIM_COUNT * 3)
  private readonly lambda = new Float32Array(SIM_COUNT * 6)
  private readonly impulse = new T.Vector3()
  private readonly air = new T.Vector3()
  private readonly frameSpeed = new T.Vector3()
  private readonly frameRotation = new T.Quaternion()
  private lastGather = -1
  private readonly sampleColX = new Float32Array(4)
  private readonly sampleColY = new Float32Array(4)
  private readonly sampleColZ = new Float32Array(4)
  private readonly sampleNormX = new Float32Array(4)
  private readonly sampleNormY = new Float32Array(4)
  private readonly sampleNormZ = new Float32Array(4)
  private clothInitialized = false
  private breezePhase = 0

  private rest = 0
  private restingDrop = 0
  private tailPhase = 0
  private swimming = 0
  private phase = 0
  private lift = 0
  private drift = 0
  private clearance = 0
  private tow = 0
  /** 0 to 1: how far the board is overhead as a wing, sheltering the cape from rising air. */
  private wing = 0
  private tailTurn = 0
  private turnVelocity = 0
  private tailRise = 0
  private lastSpeed = 0

  constructor(private readonly rig: Pick<ReyRig, 'object' | 'pelvis' | 'torso'> & Partial<Pick<ReyRig, 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg' | 'boardAnchor'>>, level: 0 | 1) {
    this.size = level ? 7 : 11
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
    const shell = new T.Color(body)
    const titanium = new T.Color(trim ?? 0xb1a89a).multiplyScalar(.64)
    const seal = new T.Color(0x263544), lip = new T.Color(0xd79949)
    for (let i = this.tailStart; i < this.color.count; i++) {
      const ring = Math.floor((i - this.tailStart) / sides)
      const finish = this.detail.stations[ring]?.[2] ?? 'skin'
      const dorsal = Math.sin((i - this.tailStart) % sides / sides * Math.PI * 2)
      if (finish === 'skin') sample.copy(skin).lerp(linen, .24 * Math.max(0, -dorsal))
      else if (finish === 'seal') sample.copy(seal)
      else if (finish === 'lip') sample.copy(lip)
      else sample.copy(dorsal < -.65 ? seal : dorsal < 0 ? titanium : shell)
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

  /** Carry the current flutter, XPBD state, and spring state to another sampling density. */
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
    this.frameSpeed.copy(source.frameSpeed)
    for (let r = 0; r < this.size; r++) {
      for (let c = 0; c < this.size; c++) {
        const i = 3 * (r * this.size + c)
        const u = 2 * c / (this.size - 1) - 1, t = r / (this.size - 1)
        source.sampleClothSurface(u, t, this.point, this.cross)
        this.point.toArray(this.clothPos, i)
        this.cross.toArray(this.clothNormal, i)
        source.sampleClothSurface(u, t, this.point, this.cross, source.velocity)
        this.point.toArray(this.velocity, i)
      }
    }
    this.clothInitialized = source.clothInitialized
    this.prevTorsoWorld.copy(source.prevTorsoWorld)
  }

  /** Snapshot current hem excursion for unit-test diagnostics (rig-local centre hem position). */
  hemCenter(out: T.Vector3): T.Vector3 {
    const idx = ((this.size - 1) * this.size + ((this.size - 1) >> 1)) * 3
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
    // Under the glider the body hangs level while the wing banks: the cape swings to the low side.
    const wingBank = bounded(p.glider?.bankRad ?? 0, -1, 1) * bounded(p.glider?.swing ?? 0, 0, 1)
    this.wing = p.reset ? bounded(p.glider?.swing ?? 0, 0, 1) : lerp(this.wing, bounded(p.glider?.swing ?? 0, 0, 1), ease)
    this.drift = lerp(this.drift, clamp(-crossFlow * 0.011 - steer * 0.05 + bank * 0.045 + wingBank * 0.09, -0.22, 0.22), ease)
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
    this.swimming = lerp(this.swimming, Number(!!p.swimming), p.reset ? 1 : 1 - Math.exp(-10 * dt))
    this.tailPhase = (this.tailPhase + dt * (1.82 + Math.min(4, speed * .37) + this.swimming * 3)) % (2 * Math.PI)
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
    this.invTorsoWorld.copy(this.torsoWorld).invert()
    // Transform ground support plane into torso space so hem pools smoothly over snow.
    this.groundPointTorso.copy(this.ground.point).applyMatrix4(this.invTorsoWorld)
    this.groundNormalTorso.copy(this.ground.normal).transformDirection(this.invTorsoWorld).normalize()

    this.writeTail(speed, board, glide, safeTail, safeLift, bounded(flick, -1, 1), free)
    this.cushion = p.cushion
    this.prepareContacts(p, seat)
    this.writeCape(
      p, speed, forward, lateral, vertical, safeGather, loose, clearance,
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
      const t = this.detail.stations[ring]?.[0] ?? 1, start = this.tailStart + ring * sides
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
    airflow: number, drift: number,
    leftArm: number, rightArm: number, full: boolean,
  ): void {
    const pos = this.clothTarget
    for (let c = 0; c < this.size; c++) {
      const u = 2 * c / (this.size - 1) - 1
      const edge = u * u
      const edgeTuck = u * edge * (.049 + .012 * u)
      const shoulderX = (.30 - .065 * tension) * u
      const shoulderY = .37 - .064 * tension - (.026 + .022 * rest) * edge
      const overArm = (u < 0 ? leftArm : rightArm) * smoothstep(Math.abs(u), .27, .75)
      const shoulderZ = 0.245 - 0.034 * edge + 0.05 * this.tow + overArm
      const totalLen = capeLengthAt(u)
      for (let r = 0; r < (full ? this.size : 1); r++) {
        const idx = (r * this.size + c) * 3
        const t = r / (this.size - 1)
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
  }

  /** Material distances are independent of pose, airspeed and frame time.
   * Only the physical gather at the cabin shortens a warp thread. */
  private prepareThreads(gather: number): void {
    if (this.lastGather === gather) return
    this.lastGather = gather
    const n = this.size
    for (let r = 0; r < n; r++) {
      const t = r / (n - 1), next = (r + 1) / (n - 1)
      const length = next - t - .72 * gather * (next * next / (next + .11) - t * t / (t + .11))
      const width = (.60 + .105 * t) / (n - 1)
      for (let c = 0; c < n; c++) {
        const i = r * n + c
        this.segV[i] = capeLengthAt(2 * c / (n - 1) - 1) * length
        this.segH[i] = width
        this.diagonal[i] = Math.hypot(width, this.segV[i])
      }
    }
  }

  /** Integrate in m/s, so changing dt never rescales the stored momentum.
   * Carry the rotational frame change and subtract only the change in
   * translational velocity. A steady cruise must not kick the cloth. */
  private stepCloth(dt: number, reseed: boolean, forward: number, lateral: number, vertical: number,
    gather: number, seat: number, hearth: number, transferring: boolean): void {
    const n = this.size, end = n * n * 3
    const pos = this.clothPos, vel = this.velocity, target = this.clothTarget
    const frame = this.frameSpeed
    const m = this.deltaTorso.elements
    if (!reseed && !dt) return
    this.prevTorsoWorld.copy(this.torsoWorld)
    this.prepareThreads(gather)
    if (reseed) {
      pos.set(target)
      vel.fill(0)
      frame.set(0, 0, 0)
      this.clothInitialized = true
      this.collide(gather, seat, transferring)
      this.computeClothNormals()
      return
    }

    const rotation = this.frameRotation.setFromRotationMatrix(this.deltaTorso).normalize()
    const impulse = this.impulse.copy(frame).applyQuaternion(rotation)
    frame.set(m[12], m[13], m[14]).multiplyScalar(-1 / dt).clampLength(0, 70)
    impulse.sub(frame).clampLength(0, 6)
    for (let i = 0; i < end; i += 3) {
      if (i < n * 3) {
        pos[i] = target[i]
        pos[i + 1] = target[i + 1]
        pos[i + 2] = target[i + 2]
      } else {
        this.point.fromArray(pos, i).applyQuaternion(rotation).toArray(pos, i)
        this.point.fromArray(vel, i).applyQuaternion(rotation).add(impulse).toArray(vel, i)
      }
    }
    // The velocity input is in rider axes. Transfers supply movement via
    // the world matrix alone. Transform world-up heat just like gravity.
    const air = this.air.set(-lateral, -vertical, forward)
      .applyQuaternion(this.frameRotation.setFromRotationMatrix(this.torsoMatrix).invert())
    if (transferring) air.copy(frame).negate()
    air.add(this.windTorso)
    // Seated behind the ring of coats, the linen is below the camp wind.
    // Keep a little convection at the hem without lifting it like a wing.
    if (hearth) {
      const speed = air.length()
      if (speed > .85) air.multiplyScalar(lerp(1, .85 / speed, hearth))
      air.addScaledVector(this.gravity, -hearth * (.38 + .14 * Math.sin(this.breezePhase * 2)))
    }
    const lift = riderContact(this.rig.object)?.lift ?? 0
    if (lift) air.z += lift * (9 + 2 * Math.sin(this.breezePhase * 3))
    if (this.wing > 0) {
      // He sinks under a board held a forearm above his head. The air that would lift the
      // cape into his raised arms meets the deck first, and what reaches the cloth runs
      // back along the underside. Take the rising part away in step with the swing.
      const rising = -air.dot(this.gravity)
      if (rising > 0) air.addScaledVector(this.gravity, rising * this.wing)
      air.addScaledVector(this.gravity, 2.2 * this.wing)
    }
    air.multiplyScalar(1 - gather)
    const h = dt / SIM_SUBSTEPS, invH2 = 1 / (h * h)
    const damping = Math.exp(-2.4 * h)
    const warp = 1e-6 * invH2, weft = 4e-4 * invH2, shear = 1.8e-4 * invH2
    const bend = 1.4e-3 * invH2
    for (let step = 0; step < SIM_SUBSTEPS; step++) {
      this.aerodynamics(air, h, this.phase - (SIM_SUBSTEPS - 1 - step) * h * 8)
      this.clothPrev.set(pos)
      for (let i = 3 * n; i < end; i += 3) {
        this.point.fromArray(vel, i).multiplyScalar(damping)
          .addScaledVector(this.gravity, GRAVITY_ACCEL * h)
          .addScaledVector(this.cross.fromArray(this.force, i), h)
          .clampLength(0, 12)
        pos[i] += this.point.x * h
        pos[i + 1] += this.point.y * h
        pos[i + 2] += this.point.z * h
      }
      // One multiplier per constraint, persistent across all iterations
      // of this substep. Row zero has zero inverse mass.
      this.lambda.fill(0)
      for (let iter = 0; iter < SIM_ITERS; iter++) {
        let k = 0
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            const i = r * n + c
            if (r && c + 1 < n) this.thread(i, i + 1, this.segH[i], weft, k++)
            if (r + 1 < n && c + 1 < n) {
              this.thread(i, i + n + 1, this.diagonal[i], shear, k++)
              this.thread(i + 1, i + n, this.diagonal[i + 1], shear, k++)
            }
            if (r + 2 < n) this.curvature(i, n, bend, k++)
            if (r && c + 2 < n) this.curvature(i, 1, bend * 3, k++)
            if (r + 1 < n) this.thread(i, i + n, this.segV[i], warp, k++)
          }
        }
        if (iter === SIM_ITERS - 1) {
          // One-sided strain limit removes residual stretch in the long
          // chains when a large impulse outruns five local iterations.
          for (let i = 0; i < n * (n - 1); i++) {
            const a = 3 * i, b = 3 * (i + n)
            const x = pos[b] - pos[a], y = pos[b + 1] - pos[a + 1], z = pos[b + 2] - pos[a + 2]
            const d = x * x + y * y + z * z, limit = this.segV[i] * 1.01
            if (d > limit * limit) {
              const scale = limit / Math.sqrt(d)
              pos[b] = pos[a] + scale * x
              pos[b + 1] = pos[a + 1] + scale * y
              pos[b + 2] = pos[a + 2] + scale * z
            }
          }
        }
        if (iter === 1 || iter === SIM_ITERS - 1) this.collide(gather, seat, transferring)
      }
      for (let i = 3 * n; i < end; i++) vel[i] = clamp((pos[i] - this.clothPrev[i]) / h, -12, 12)
    }
    this.computeClothNormals()
  }

  private thread(i: number, j: number, rest: number, alpha: number, k: number): void {
    const p = this.clothPos, a = 3 * i, b = 3 * j
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2]
    const d = Math.sqrt(x * x + y * y + z * z)
    if (d < 1e-7) return
    const moving = i >= this.size
    const dl = (rest - d - alpha * this.lambda[k]) / ((moving ? 2 : 1) + alpha)
    this.lambda[k] += dl
    const s = dl / d
    if (moving) {
      p[a] -= s * x
      p[a + 1] -= s * y
      p[a + 2] -= s * z
    }
    p[b] += s * x
    p[b + 1] += s * y
    p[b + 2] += s * z
  }

  /** Discrete bending energy along a yarn. The second difference has
   * gradient weights (1, -2, 1), with a softer bend across the pleats. */
  private curvature(i: number, stride: number, alpha: number, k: number): void {
    const p = this.clothPos, a = i * 3, b = a + stride * 3, c = b + stride * 3
    const x = p[a] - 2 * p[b] + p[c]
    const y = p[a + 1] - 2 * p[b + 1] + p[c + 1]
    const z = p[a + 2] - 2 * p[b + 2] + p[c + 2]
    const d = Math.sqrt(x * x + y * y + z * z)
    if (d < 1e-7) return
    const moving = i >= this.size
    const dl = (-d - alpha * this.lambda[k]) / ((moving ? 6 : 5) + alpha)
    this.lambda[k] += dl
    const s = dl / d
    if (moving) {
      p[a] += s * x
      p[a + 1] += s * y
      p[a + 2] += s * z
    }
    p[b] -= 2 * s * x
    p[b + 1] -= 2 * s * y
    p[b + 2] -= 2 * s * z
    p[c] += s * x
    p[c + 1] += s * y
    p[c + 2] += s * z
  }

  /** The cross of the diagonals gives twice the oriented quad area.
   * Pressure along n includes lift across the flow. Skin friction acts
   * along the sheet. Split each force between its four corner masses. */
  private aerodynamics(air: T.Vector3, h: number, phase: number): void {
    const p = this.clothPos, v = this.velocity, f = this.force, n = this.size
    const invMass = (n - 1) ** 2 / (.65 * .82 * .42)
    const pressure = .5 * 1.225 * reyCapeDrag.value * invMass / 4
    f.fill(0)
    for (let r = 0; r < n - 1; r++) {
      for (let col = 0; col < n - 1; col++) {
        const a = 3 * (r * n + col), b = a + 3, c = a + n * 3, d = c + 3
        const normal = this.tangent.set(p[d] - p[a], p[d + 1] - p[a + 1], p[d + 2] - p[a + 2])
          .cross(this.cross.set(p[b] - p[c], p[b + 1] - p[c + 1], p[b + 2] - p[c + 2]))
        const area = .5 * normal.length()
        if (area < 1e-8) continue
        normal.multiplyScalar(.5 / area)
        const flow = this.point.set(
          air.x - .25 * (v[a] + v[b] + v[c] + v[d]),
          air.y - .25 * (v[a + 1] + v[b + 1] + v[c + 1] + v[d + 1]),
          air.z - .25 * (v[a + 2] + v[b + 2] + v[c + 2] + v[d + 2]))
        const speed = flow.length()
        const flutter = Math.sin(2 * phase - 7 * r / n + 3 * col / n) * Math.min(1.6, speed * .085) * r / n
        const normalSpeed = flow.dot(normal)
        // Semi-implicit drag cannot reverse the entire relative velocity
        // in a long frame, even during a sudden broadside gust.
        const gain = area * pressure * speed
        flow.multiplyScalar(.075).addScaledVector(normal, .925 * normalSpeed + flutter)
          .multiplyScalar(gain / (1 + 4 * gain * h))
        for (let corner = 0; corner < 4; corner++) {
          const i = corner < 2 ? (corner ? b : a) : (corner === 2 ? c : d)
          f[i] += flow.x
          f[i + 1] += flow.y
          f[i + 2] += flow.z
        }
      }
    }
  }

  private capsule(a: T.Vector3, b: T.Vector3, radius: number): void {
    const shape = this.capsules[this.capsuleCount++]
    shape.start.copy(a)
    shape.axis.subVectors(b, a)
    shape.invLengthSq = 1 / Math.max(1e-9, shape.axis.lengthSq())
    shape.radius = radius
    shape.min.copy(a).min(b).addScalar(-radius)
    shape.max.copy(a).max(b).addScalar(radius)
  }

  private limb(a: T.Object3D, b: T.Object3D, radius: number): void {
    this.capsule(this.point.setFromMatrixPosition(a.matrixWorld).applyMatrix4(this.invTorsoWorld),
      this.cross.setFromMatrixPosition(b.matrixWorld).applyMatrix4(this.invTorsoWorld), radius)
  }

  private prepareContacts(p: ReyPoseInput, seat: number): void {
    this.capsuleCount = 0
    this.capsule(this.point.set(0, .03, 0), this.cross.set(0, .27, 0), .195)
    this.capsule(this.point.set(-.09, -.04, 0).applyMatrix4(this.invTorsoLocal),
      this.cross.set(.09, -.04, 0).applyMatrix4(this.invTorsoLocal), .145)
    for (let i = 0; i < 2; i++) {
      const arm = i ? this.rig.rightArm : this.rig.leftArm
      const leg = i ? this.rig.rightLeg : this.rig.leftLeg
      if (arm) {
        this.limb(arm.shoulder, arm.elbow, .105)
        this.limb(arm.elbow, arm.wrist, .095)
      }
      if (leg) this.limb(leg.hip, leg.knee, .117)
    }
    this.tailCapsule = this.capsuleCount
    if (!seat) {
      for (let i = 0; i < LINKS; i++) {
        // Leave the same linen clearance over the raised shell as over bare skin.
        const jacket = this.arcLength[i] <= CUFF_END * this.arcLength[LINKS] ? .012 : 0
        this.capsule(this.spineTorso[i], this.spineTorso[i + 1], tailRadius(i / LINKS) + jacket + .052)
      }
    }
    const board = p.clothBoard ?? this.rig.boardAnchor
    this.boardContact = !!board && (!!p.clothBoard || p.boardBlend > .01 || !!p.boardActive)
    if (board && this.boardContact) {
      board.updateWorldMatrix(true, false)
      this.boardToTorso.multiplyMatrices(this.invTorsoWorld, board.matrixWorld)
      this.torsoToBoard.copy(this.boardToTorso).invert()
      // Keep the cloth on the rider's side of an underfoot or overhead deck.
      this.deckSide = this.point.set(0, .35, .24).applyMatrix4(this.torsoToBoard).y < 0 ? -1 : 1
    }
  }

  /** Project both the simulation and the final interpolated pleats. The
   * back is one-sided so a sudden change of pose cannot trap linen inside. */
  private project(v: T.Vector3, yoke = false): void {
    for (let i = yoke ? 2 : 0; i < this.capsuleCount; i++) {
      const { start, axis, invLengthSq, radius, min, max } = this.capsules[i]
      if (v.x < min.x || v.x > max.x || v.y < min.y || v.y > max.y || v.z > max.z || v.z < min.z) continue
      const d = this.separation.subVectors(v, start)
      d.addScaledVector(axis, -clamp(d.dot(axis) * invLengthSq, 0, 1))
      const sq = d.lengthSq()
      if (sq >= radius * radius) continue
      if (sq < 1e-9 || (d.z < 0 && (i < 2 || i >= this.tailCapsule))) {
        v.z += Math.sqrt(Math.max(0, radius * radius - d.x * d.x - d.y * d.y)) - d.z
      } else v.addScaledVector(d, radius / Math.sqrt(sq) - 1)
    }
    if (!yoke) {
      const center = 1 - smoothstep(Math.abs(v.x), .18, .31)
      v.z = Math.max(v.z, lerp(-.12, .118, center) + .052 * center * smoothstep(v.y, -.36, .04))
      if (v.y > .39 && Math.abs(v.x) < .16) v.z = Math.max(v.z, .132)
    }
    // Also project the final pleats. A simulation-only constraint lets
    // the binding cut through the welt between neighbouring particles.
    if (this.cushion) {
      const q = this.separation.copy(v).applyMatrix4(this.torsoWorld)
      const r = Math.hypot(q.x - this.cushion.x, q.z - this.cushion.z)
      const support = this.cushion.y + .415 - .09 * smoothstep(r, .55, .69) - .292 * smoothstep(r, .713, .83)
      if (q.y < support) v.copy(q.setY(support)).applyMatrix4(this.invTorsoWorld)
    }
    if (!this.boardContact) return
    const q = this.separation.copy(v).applyMatrix4(this.torsoToBoard)
    const along = clamp(2 * q.z / REY_BOARD_LENGTH, -1, 1)
    if (Math.abs(q.z) > REY_BOARD_LENGTH / 2 + .045 || Math.abs(q.x) > REY_BOARD_WIDTH / 2 + .045) return
    const deck = boardDeckHeight(along, 0)
    const limit = this.deckSide > 0 ? deck + .045 : -.11
    if ((q.y - limit) * this.deckSide < 0) v.copy(q.setY(limit)).applyMatrix4(this.boardToTorso)
  }

  private collide(gather: number, seat: number, transferring: boolean): void {
    const n = this.size, pos = this.clothPos
    const cab = transferring ? smoothstep(gather, .15, .72) : 0
    // Keep the gathered shoulder seam inside the door lining during
    // the turn over the sill. This bound applies only inside the cab.
    const maxDev = lerp(.16, .004, cab)
    for (let i = n * 3; i < n * n * 3; i += 3) {
      const v = this.point.fromArray(pos, i)
      // Braking can flip the hem over the shoulder seam. As the rider settles,
      // restore a downward hang along each thread before resolving body contacts.
      // Keep lateral swing and leave the cloth free on the board and in the air.
      if (this.restingDrop > 0) {
        const pin = i % (n * 3), row = Math.floor(i / (n * 3))
        const length = row * this.segV[pin / 3]
        const drop = this.cross.subVectors(v, this.separation.fromArray(pos, pin)).dot(this.gravity)
        const minimum = length * lerp(-1, .45, this.restingDrop)
        if (drop < minimum) v.addScaledVector(this.gravity, minimum - drop)
      }
      this.project(v)
      if (!seat && (!transferring || gather < .25)) {
        const gap = this.cross.subVectors(v, this.groundPointTorso).dot(this.groundNormalTorso)
        if (gap < .032) v.addScaledVector(this.groundNormalTorso, .032 - gap)
      }
      if (cab > .001) {
        const centre = this.cross.fromArray(this.clothTarget, i)
        v.sub(centre).clampLength(0, maxDev).add(centre)
      }
      v.toArray(pos, i)
    }
  }

  private computeClothNormals(): void {
    const pos = this.clothPos
    const norm = this.clothNormal
    for (let r = 0; r < this.size; r++) {
      const r0 = Math.max(0, r - 1), r1 = Math.min(this.size - 1, r + 1)
      for (let c = 0; c < this.size; c++) {
        const c0 = Math.max(0, c - 1), c1 = Math.min(this.size - 1, c + 1)
        const a = (r * this.size + c0) * 3, b = (r * this.size + c1) * 3
        const d = (r0 * this.size + c) * 3, e = (r1 * this.size + c) * 3
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
        const vx = pos[e] - pos[d], vy = pos[e + 1] - pos[d + 1], vz = pos[e + 2] - pos[d + 2]
        // Outward back normal (+Z when hanging down along -Y and spanning +X).
        let nx = uy * vz - uz * vy
        let ny = uz * vx - ux * vz
        let nz = ux * vy - uy * vx
        const len = Math.hypot(nx, ny, nz)
        const i3 = (r * this.size + c) * 3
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

  /** Smooth Catmull-Rom bicubic sample of the cloth grid at u in [-1, 1], t in [0, 1]. */
  private sampleClothSurface(u: number, t: number, outPos: T.Vector3, outNorm: T.Vector3, pos = this.clothPos): void {
    const norm = this.clothNormal
    const fc = clamp((u + 1) * 0.5 * (this.size - 1), 0, this.size - 1)
    const fr = clamp(t * (this.size - 1), 0, this.size - 1)
    const c1 = Math.min(this.size - 2, Math.floor(fc))
    const r1 = Math.min(this.size - 2, Math.floor(fr))
    const tc = fc - c1
    const tr = fr - r1
    const c0 = Math.max(0, c1 - 1), c2 = c1 + 1, c3 = Math.min(this.size - 1, c1 + 2)
    const r0 = Math.max(0, r1 - 1), r2 = r1 + 1, r3 = Math.min(this.size - 1, r1 + 2)
    for (let k = 0; k < 4; k++) {
      const base = (k < 2 ? (k ? r1 : r0) : (k === 2 ? r2 : r3)) * this.size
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
    p: ReyPoseInput, speed: number, forward: number, lateral: number, vertical: number,
    gather: number, loose: number, clearance: number,
    dt: number, reset: boolean, grab: number, seat: number, hearth: number,
  ): void {
    const { width, shoulder, drop } = this.detail
    const columns = width + 1
    const { depth: foldDepth, hemRise } = this.capeFolds
    // Keep a rearward minimum against the moving limbs, including reverse motion.
    const reach = 0.18 * this.tow + this.clearance
    const pitch = clamp(0.27 + this.lift + 0.38 * this.gravity.z + reach, 0.23 + reach, 1.24)
    const drift = clamp(this.drift + this.gravity.x * 0.16, -0.25, 0.25)
    const airflow = Math.min(1, speed / 16)
    // Integrate unit tangents down the linen for the initial and gathered shapes.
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
    const rest = this.rest * loose
    this.restingDrop = p.grounded && !p.swimming && !seat && !hearth ? rest : 0
    // Tension draws the two forward folds back before the shoulders turn.
    // Leave the collar stitches fixed. Resolve the air stream in the same
    // torso frame so it cannot drag a loose row back through the rider.
    const tension = smoothstep(grab, 0, .58)
    const left = this.armClearance(this.rig.leftArm) * Math.max(loose, p.transferring ? 1 - gather : 0)
    const right = this.armClearance(this.rig.rightArm) * Math.max(loose, p.transferring ? 1 - gather : 0)

    this.deltaTorso.multiplyMatrices(this.invTorsoWorld, this.prevTorsoWorld)
    const m = this.deltaTorso.elements
    const travel = Math.hypot(m[12], m[13], m[14])
    const reseed = reset || !this.clothInitialized || !Number.isFinite(travel) || travel > Math.max(1.5, 70 * dt)
    this.computeClothTargets(gather, loose, tension, rest, airflow, drift, left, right, reseed || !!p.transferring)
    this.stepCloth(dt, reseed, forward, lateral, vertical, gather, seat, hearth, !!p.transferring)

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
        const sx = cubic(rootX, shoulderControl, shoulderX + .012 * u, shoulderX, t)
        const sy = cubic(COLLAR.y, .451 - .026 * wrap, shoulderY + .117 - .06 * tension, shoulderY, t) + crest + .55 * pleat
        const sz = cubic(rootZ, lerp(rootZ + .045 + .055 * tension, -.182, wrap), lerp(shoulderZ - .055, -.062, wrap), shoulderZ, t)
          + pleat * (1 - 1.45 * wrap * roll)
        const v = this.point.set(sx, sy, sz)
        if (row > 0 && !seat && gather < .2) this.project(v, true)
        this.write(index, this.torsoMatrix, v.x, v.y, v.z)
      }
      for (let row = 1; row <= drop; row++) {
        // Spend the last strip on the binding without adding a row or a separate draw.
        const index = (shoulder + row) * columns + col
        const t = dropProgress(row, drop)
        const slack = 1 - t
        this.sampleClothSurface(u, t, this.point, this.cross)
        // Layer subtle authored linen pleats along the simulated cloth surface normal.
        const relief = foldDepth[index] * (1 - .32 * rest * t) * (1 - 0.35 * gather)
        const hemCurl = hemRise[index] * (1 - 0.55 * gather)
        const x = this.point.x + this.cross.x * relief
        let y = this.point.y + this.cross.y * relief + hemCurl
        const z = this.point.z + this.cross.z * relief
        // Slight vertical-pleat softening right below the shoulder seam for seamless yoke join.
        if (slack > 0.75) {
          const seam = smoothstep(slack, 0.75, 1)
          y += relief * 0.35 * seam
        }
        const v = this.point.set(x, y, z)
        if (!seat && gather < .2) this.project(v)
        if (grab) v.z = Math.max(v.z, -.02 * tension)
        this.write(index, this.torsoMatrix, v.x, v.y, v.z)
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
      if (this.swimming > .001) {
        // The pitched pelvis points local -Y down the wake. Pass a kick
        // along the spine instead of curling the tip over the rider's back.
        this.point.set(sway, -1, .19 + .15 * t * Math.cos(phase))
        link.lerp(this.point, this.swimming).normalize()
      }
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
    // Sample the same blended curve and rotation as the drawn tail,
    // including the board pose where the free spine is inactive.
    this.local.copy(this.torsoMatrix).invert().multiply(frame)
    for (let link = 0; link <= LINKS; link++) {
      const t = link / LINKS
      this.spineTorso[link].set(cubic(0, 0, midX, tipX, t),
        cubic(rootY, -.27, tipY - .047, tipY, t), cubic(rootZ, .174, tipZ - .17, tipZ, t))
        .lerp(this.spine[link], loose).applyMatrix4(this.local)
    }
    // Use the collision spine itself. A frame transported down its length
    // keeps the ceramic backs facing out as the sweep changes direction.
    const chain = this.spineTorso, arc = this.arcLength
    for (let i = 1; i <= LINKS; i++) arc[i] = arc[i - 1] + chain[i].distanceTo(chain[i - 1])
    this.cross.set(1, 0, 0).transformDirection(this.local)
    let link = 0
    for (let ring = 0; ring < rings; ring++) {
      const [t, build] = this.detail.stations[ring]
      const distance = t * arc[LINKS]
      while (link < LINKS - 1 && arc[link + 1] < distance) link++
      const f = (distance - arc[link]) / Math.max(1e-6, arc[link + 1] - arc[link])
      const a = chain[link], b = chain[link + 1]
      this.tangent.subVectors(b, chain[Math.max(0, link - 1)]).normalize()
      this.up.subVectors(chain[Math.min(LINKS, link + 2)], a).normalize()
      this.tangent.lerp(this.up, f).normalize()
      this.cross.addScaledVector(this.tangent, -this.tangent.dot(this.cross)).normalize()
      this.up.crossVectors(this.tangent, this.cross)
      const { x, y, z } = this.point.lerpVectors(a, b, f)
      const radius = tailRadius(t)
      for (let side = 0; side < sides; side++) {
        const angle = side * Math.PI * 2 / sides
        const dorsal = Math.sin(angle)
        const outer = radius + build * (.45 + .55 * smoothstep(dorsal, -.8, .3))
        const across = outer * Math.cos(angle), above = .89 * outer * dorsal
        // Sweep the overlapping lips back over the dorsal ridge, leaving
        // the underside free to compress. Both edges of each flexure sweep together.
        const lip = .012 * dorsal * smoothstep(t, .06, .14) * (1 - smoothstep(t, .36, .452))
        this.write(this.tailStart + ring * sides + side, this.torsoMatrix,
          x + this.cross.x * across + this.up.x * above + this.tangent.x * lip,
          y + this.cross.y * across + this.up.y * above + this.tangent.y * lip,
          z + this.cross.z * across + this.up.z * above + this.tangent.z * lip)
      }
    }
    const tip = chain[LINKS]
    this.write(this.position.count - 1, this.torsoMatrix, tip.x, tip.y, tip.z)
  }

  private write(index: number, matrix: T.Matrix4, x: number, y: number, z: number): void {
    this.point.set(x, y, z).applyMatrix4(matrix)
    this.position.setXYZ(index, this.point.x, this.point.y, this.point.z)
  }
}
