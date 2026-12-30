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
  private readonly gravity = new T.Vector3()
  private readonly orientation = new T.Quaternion()
  private readonly point = new T.Vector3()
  private readonly tangent = new T.Vector3()
  private readonly cross = new T.Vector3()
  private readonly up = new T.Vector3()
  private readonly bands = Array.from({ length: BANDS }, () => ({
    pitch: new Spring(), sweep: new Spring(), fall: 0, trail: 0,
  }))
  private readonly spine = Array.from({ length: LINKS + 1 }, () => new T.Vector3())
  private readonly ground = { point: new T.Vector3(), normal: new T.Vector3() }
  private readonly local = new T.Matrix4()
  private readonly arc = new Spring()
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

  /** Carry the current flutter and spring state to another sampling density. */
  copyMotionFrom(source: ReyDrape): void {
    this.rest = source.rest
    this.tailPhase = source.tailPhase
    Object.assign(this.arc, source.arc)
    for (let i = 0; i < BANDS; i++) {
      Object.assign(this.bands[i].pitch, source.bands[i].pitch)
      Object.assign(this.bands[i].sweep, source.bands[i].sweep)
    }
    this.phase = source.phase
    this.lift = source.lift
    this.drift = source.drift
    this.clearance = source.clearance
    this.tow = source.tow
    this.tailTurn = source.tailTurn
    this.turnVelocity = source.turnVelocity
    this.tailRise = source.tailRise
    this.lastSpeed = source.lastSpeed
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
    const ease = p.reset ? 1 : 1 - Math.exp(-5.5 * dt)
    const falling = p.grounded ? 0 : Math.max(0, -vertical)
    const yaw = this.rig.pelvis.rotation.y
    const rearFlow = forward * Math.cos(yaw) - lateral * Math.sin(yaw)
    const crossFlow = lateral * Math.cos(yaw) + forward * Math.sin(yaw)
    this.lift = lerp(this.lift, clamp(rearFlow * 0.039 + board * speed * 0.032 + glide * 0.48 + falling * 0.021, -0.13, 1.03), ease)
    this.drift = lerp(this.drift, clamp(-crossFlow * 0.011 - steer * 0.05 + bank * 0.045, -0.22, 0.22), ease)
    this.tow = lerp(this.tow, Number(p.towed), ease)
    this.clearance = lerp(this.clearance, crouch * 0.14, ease)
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

    // Solve in torso/pelvis space, then write both surfaces into the same rig-local buffer.
    this.rig.pelvis.updateMatrix()
    this.rig.torso.updateMatrix()
    this.pelvisMatrix.copy(this.rig.pelvis.matrix)
    this.torsoMatrix.multiplyMatrices(this.pelvisMatrix, this.rig.torso.matrix)
    this.rig.torso.getWorldQuaternion(this.orientation).invert()
    this.gravity.set(0, -1, 0).applyQuaternion(this.orientation)
    const safeGather = bounded(gather, 0, 1)
    const safeTail = bounded(tailDeflection, -1.5, 1.5)
    const safeLift = bounded(tailLift, 0, 2)
    const loose = p.transferring ? 0 : (1 - safeGather) * (1 - board) * (1 - glide) * (1 - this.tow)
    // Calm air lets the folds close round the back. Ease out quickly
    // on launch, but give the hem time to settle after stopping.
    const still = p.grounded && !p.swimming && !p.towed && !p.transferring
      ? (1 - smoothstep(speed, .08, 1.45)) * (1 - smoothstep(Math.abs(steer), .05, .6)) * (1 - crouch) : 0
    this.rest = lerp(this.rest, still, p.reset ? 1 : 1 - Math.exp(-(still > this.rest ? 6 : 22) * dt))
    if (this.rest < .001) this.rest = 0
    const jump = p.grounded || p.swimming ? 0 : loose * (1 - .45 * Math.tanh(vertical / 5))
    this.arc.step(jump, dt, 8, !!p.reset)
    const grab = bounded(p.grab ?? 0, 0, 1)
    const free = Math.max(loose, grab)
    const clearance = free ? this.tailChain(p, speed, bounded(flick, -1, 1)) : 0
    this.writeTail(speed, board, glide, safeTail, safeLift, bounded(flick, -1, 1), free)
    this.writeCape(speed, safeGather, free, clearance, dt, !!p.reset, grab)
    if (safeGather && safeLift > 1.15) this.drapeOverTail(safeGather, safeLift, safeTail)
    if (seat || flight) this.foldIntoSeat(seat, flight)
    this.position.needsUpdate = true
    this.object.geometry.computeVertexNormals()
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

  private writeCape(speed: number, gather: number, loose: number, clearance: number, dt: number, reset: boolean, grab: number): void {
    const { width, shoulder, drop } = this.detail
    const columns = width + 1
    const { depth: foldDepth, hemRise, waveSin, waveCos } = this.capeFolds
    // Keep a rearward minimum against the moving limbs, including reverse motion.
    const reach = 0.18 * this.tow + this.clearance
    const pitch = clamp(0.27 + this.lift + 0.38 * this.gravity.z + reach, 0.23 + reach, 1.24)
    const drift = clamp(this.drift + this.gravity.x * 0.16, -0.25, 0.25)
    const airflow = Math.min(1, speed / 16)
    // Integrate unit tangents down the linen. Each band follows its
    // neighbour, so the shoulders catch a turn before the hem does.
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
    const flutter = 0.008 + airflow * 0.049 + loose * (.012 + .033 * airflow)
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
    const left = this.armClearance(this.rig.leftArm) * loose
    const right = this.armClearance(this.rig.rightArm) * loose
    for (let col = 0; col <= width; col++) {
      const u = 2 * col / width - 1
      const edge = u * u
      const edgeTuck = u * edge * (.049 + .012 * u)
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
        this.write(index, this.torsoMatrix,
          cubic(rootX, shoulderControl, shoulderX + .012 * u, shoulderX, t),
          cubic(COLLAR.y, .451 - .026 * wrap, shoulderY + .117 - .06 * tension, shoulderY, t) + crest + .55 * pleat,
          cubic(rootZ, lerp(rootZ + .045 + .055 * tension, -.182, wrap), lerp(shoulderZ - .055, -.062, wrap), shoulderZ, t)
            + pleat * (1 - 1.45 * wrap * roll))
      }
      for (let row = 1; row <= drop; row++) {
        // Spend the last strip on the binding without adding a row or a separate draw.
        const index = (shoulder + row) * columns + col
        const t = dropProgress(row, drop)
        const slack = 1 - t
        const k = Math.min(BANDS - 1, Math.floor(t * BANDS))
        const band = this.bands[k], prev = this.bands[k - 1]
        const f = t * BANDS - k
        const fall = lerp(prev?.fall ?? 0, band.fall, f) / t
        const trail = lerp(prev?.trail ?? 0, band.trail, f) / t
        const sweep = lerp(drift, 1.7 * lerp(prev?.sweep.value ?? 0, band.sweep.value, f), loose)
        let length = (0.91 - edge * (0.035 + 0.095 * edge * edge) + 0.031 * u) * t
        // Gather the free drop below the pinned yoke. Ease the compression in
        // without reversing the order of the rows along the hanging length.
        if (gather > 0) length *= 1 - .72 * gather * t / (t + .11)
        const fullness = 4 * t * slack
        const widthChange = (0.016 + airflow * 0.030) * fullness + (0.034 + airflow * 0.03) * t
        const fold = foldDepth[index] * (1 - .38 * rest * t)
        const waveWeight = flutter * t * (1 - 0.30 * t) * (1 - 0.30 * edge)
        const wave = waveWeight * (phaseSin * waveCos[index] + phaseCos * waveSin[index])
          + loose * sweep * u * t * .34
        const belly = (0.049 + 0.047 * airflow - .031 * rest) * (1 - 0.40 * edge) * fullness
        // The hem curls upward and trails behind the boots; the center gets more tail clearance.
        const hemCurl = hemRise[index] + .28 * (waveWeight + wave) * t * t
        const rearClearance = t * t * (.065 - .023 * edge) * (1 - rest)
        const x = shoulderX + (sweep + .028 - edgeTuck + .36 * wave * edge) * t * t + u * widthChange
        const y = shoulderY - length * fall + fold * (.55 * slack + trail * t) + (belly + wave) * trail - .060 * t * t * trail + hemCurl
        const z = shoulderZ - overArm * smoothstep(t, .22, .9) + length * trail + fold * (slack + fall * t) + (belly + wave) * fall + rearClearance
        if (grab) {
          const hem = this.cross.set(x, shoulderY, shoulderZ + fold)
            .addScaledVector(this.tangent, length * .94)
            .addScaledVector(this.up, length * .25 + belly + wave + hemCurl)
          hem.z = Math.max(hem.z, shoulderZ)
          const v = this.point.set(x, y, z).lerp(hem, grab)
          this.write(index, this.torsoMatrix, v.x, v.y, v.z)
        } else if (rest < .001) this.write(index, this.torsoMatrix, x, y, z)
        else {
          // Only the folds over the tail need to lift. A soft envelope
          // in pelvis space lets the outer edges hang past it freely.
          const v = this.point.set(x, y, z).applyMatrix4(this.rig.torso.matrix)
          let back = .153 - .28 * v.x * v.x
          if (v.y < .19) {
            // The last third curls out from under the cloth. Keep it
            // outside the support envelope even when the tip curls up.
            for (let i = 0; i <= LINKS * 2 / 3; i++) {
              const link = this.spine[i]
              const dx = v.x - link.x, dy = v.y - link.y
              back = Math.max(back, link.z + .102 - .05 * i / LINKS - 3 * dx * dx - 5 * dy * dy)
            }
          }
          const gap = back - v.z
          v.z += rest * .5 * (gap + Math.hypot(gap, .045))
          this.write(index, this.pelvisMatrix, v.x, v.y, v.z)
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
  private tailChain(p: ReyPoseInput, speed: number, flick: number): number {
    const run = smoothstep(speed, 1, 10)
    const brace = p.climb ? .46 * smoothstep(p.climb.time, .12, .72) * (1 - smoothstep(p.climb.time, 1, 1.56)) : 0
    const sweep = bounded(p.sweep ?? 0, -1, 1)
    const grab = bounded(p.grab ?? 0, 0, 1)
    const arch = brace + grab * (.24 + .22 * sweep) + .63 * run + (.45 - .17 * run) * this.arc.value + .65 * this.tailRise
    // Bury the first ring under the belt and sweep out of the hip
    // before hanging down. The cap must stay inside the suit.
    const rest = this.rest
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
        const sweep = reyTailWave.value * (.105 + .68 * t) * Math.sin(phase) + .47 * flick * t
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
