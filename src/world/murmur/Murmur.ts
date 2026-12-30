/**
 * The Murmur (issue #1094): Mars's people, one mind made of thousands of small fliers.
 *
 * Owner, 24 December 2026: "One mind, the mirror." A single bird is just a bird; only the
 * flock thinks. It greets a visitor by drawing the visitor's vehicle in the sky, flies it
 * alongside, and draws an arrow toward the nearest sea.
 *
 * This first study draws the flock. Every bird is moved in the vertex shader by a closed
 * formula of its own number, the world seed and the frame `score.ts` computes from the room
 * clock. There is no simulation step and nothing stored between frames, so every player, a
 * late joiner included, sees the same drawing, and WebGPU and WebGL 2 run the same code.
 * The price: birds do not react to one another. The flocking is choreographed, with shared
 * waves and each bird's own lag, not emergent.
 *
 * How it reads as alive and never as points snapping to a mesh:
 * - Loose flight is the resting state and never stops: the flock trails along one wandering
 *   path, each bird a little behind the last, so the mass stretches into a ribbon.
 * - A gather leaves in a wave. Each bird flies a bowed path and overshoots its station a little.
 * - About one bird in twenty is late, and one in eighty never joins and keeps circling.
 * - Held, the drawing breathes, a ripple runs along it, and each bird circles its station.
 * - Loosening peels away gradually. Nothing appears or vanishes: far birds and birds within a
 *   twenty metres of the camera shrink to nothing, so a jet flying up to the flock sees it thin
 *   around the windscreen instead of paper triangles filling it.
 * - It never flees. The drawing keeps its place in its driver's view whatever the driver does, and
 *   comes nearer, smaller, when a hill or a mesa would hide it.
 *
 * Cost (docs/PERFORMANCE-STANDARDS.md): one instanced draw of two triangles a bird, no texture
 * and no shadow. It is drawn with the transparent things but is solid. The count comes from `murmur.birds`, set per graphics
 * level, and only changes the instance count of the one mesh built at construction. Frame
 * cost not yet measured.
 */
import * as THREE from 'three/webgpu'
import {
  abs, attribute, cameraPosition, clamp, cos, cross, exp, float, length, max, mix, normalize, positionGeometry,
  sin, smoothstep, step, uniform, vec3,
} from 'three/tsl'
import { applyCurve } from '../curve'
import { rng } from '../terrain/noise'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { MURMUR_CAPACITY, murmurBirdSize, murmurBirds, murmurDrawingLength } from './params'
import {
  RIBBON, SLOW_HZ, T_ARROW, T_GATHER, T_RELEASE, WANDER, murmurFrame, newMurmurFrame,
  type MurmurFrame, type MurmurHome, type MurmurOptions, type MurmurPerson,
} from './score'
import { SHAPE_POINTS, arrowShape, type MurmurShape } from './shape'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const TAU = Math.PI * 2
/** Seconds between the two points a bird's heading is taken from. */
const HEADING_STEP = 0.12
/** Birds shrink to nothing between these distances from the camera, metres. */
const NEAR_FROM = 5, NEAR_TO = 20
/**
 * With fewer birds than this each is drawn wider, up to `WIDEST` times, so a drawing is about as
 * dark on a phone as on a desktop.
 */
const FULL_FLOCK = 4000, WIDEST = 1.9
/**
 * A bird on station spreads its wings and tail: this much wider, and this long for its span against
 * `SLIM` in flight. Outlines must be a few pixels deep. The temporal upscaler (src/fx/post/TAAUNode.ts)
 * takes the flock for sky, and as the driver turns it mixes any thinner line away with the sky beside it.
 */
const SPREAD = 1.4, BROAD = 0.8, SLIM = 0.55
/** Loose flight rides this far above its centre, metres, so its lowest birds stay clear of the ground. */
const LIFT = 16
/** The flock is drawn out to this distance, metres, shrinking over the last fifth. */
const FAR = 900

export interface MurmurHooks {
  /** World seed and where the flock flies when nobody is near. */
  home(): MurmurHome
  /** Room clock, seconds: the same clock the sea and the whale sharks run on. */
  roomTime(): number
  /** People in the room with their vehicles' poses, own player included. Never bots. */
  people(): readonly MurmurPerson[]
  /** The drawing of a person's vehicle, or null while it is not sampled yet. */
  shape(id: number): MurmurShape | null
  /** Ground height, so the drawing clears it. */
  ground?(x: number, z: number): number
  /** Where the arrow points. */
  target?(subject: MurmurPerson): { x: number; z: number } | null
  /**
   * Metres to move the whole flock by before drawing, for a world that wraps: the frame is
   * computed in one agreed copy of the world and drawn in the copy nearest this camera.
   */
  shift?(frame: MurmurFrame, out: { x: number; z: number }): void
}

export class Murmur {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial>
  /** The frame last drawn, for the laboratory and for tests. */
  readonly frame: MurmurFrame = newMurmurFrame()
  private readonly options: MurmurOptions = {}
  private readonly slowA = uniform(new THREE.Vector4())
  private readonly slowB = uniform(new THREE.Vector4())
  private readonly flap = uniform(new THREE.Vector2())
  private readonly turnAt = uniform(0)
  private readonly near = uniform(0)
  private readonly come = uniform(0)
  private readonly arrow = uniform(0)
  private readonly mirror = uniform(new THREE.Vector3(1, 1, 1))
  private readonly centre = uniform(new THREE.Vector3())
  private readonly anchor = uniform(new THREE.Vector3())
  private readonly velocity = uniform(new THREE.Vector3())
  private readonly attitude = uniform(new THREE.Matrix3())
  private readonly arrowAttitude = uniform(new THREE.Matrix3())
  private readonly size = uniform(1)
  private readonly scale = uniform(1)
  private readonly span = uniform(murmurBirdSize.value)
  private readonly vehicle: THREE.InstancedBufferAttribute
  private seed = Number.NaN
  private readonly moved = { x: 0, z: 0 }
  private drawn: MurmurShape | null = null

  constructor(private readonly scene: THREE.Object3D, private readonly hooks: MurmurHooks) {
    const g = new THREE.InstancedBufferGeometry()
    // One bird: two triangles hinged on its spine. x is across the wings, z along the body.
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0, 0, 0.5, 0, 0, -0.35, -1, 0, -0.1,
      0, 0, 0.5, 1, 0, -0.1, 0, 0, -0.35,
    ]), 3))
    g.setAttribute('murmurA', new THREE.InstancedBufferAttribute(new Float32Array(MURMUR_CAPACITY * 4), 4))
    g.setAttribute('murmurB', new THREE.InstancedBufferAttribute(new Float32Array(MURMUR_CAPACITY * 4), 4))
    this.vehicle = new THREE.InstancedBufferAttribute(new Float32Array(MURMUR_CAPACITY * 3), 3)
    g.setAttribute('murmurVehicle', this.vehicle)
    g.setAttribute('murmurArrow', new THREE.InstancedBufferAttribute(new Float32Array(MURMUR_CAPACITY * 3), 3))
    g.instanceCount = 0
    this.mesh = new THREE.Mesh(g, this.material())
    // Seed before the covered draw uploads the buffers. Direct links can stay
    // paused until play, so waiting for update uploaded 440,000 bytes twice.
    this.reseed(hooks.home().seed)
    this.mesh.name = 'murmur'
    // For captures and diagnosis: what the flock is doing, read from the scene.
    this.mesh.userData.frame = this.frame
    this.mesh.frustumCulled = false
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    this.mesh.matrixAutoUpdate = false
    // The flock keeps to the air: always on the upper side of any water.
    registerAcrossWater(this.mesh, 'above')
    scene.add(this.mesh)
  }

  /** Each bird's own numbers and its place in the arrow: fixed by the world seed. */
  private reseed(seed: number): void {
    this.seed = seed
    const random = rng(seed ^ 0x666c6f63)
    const g = this.mesh.geometry
    const a = g.getAttribute('murmurA') as THREE.InstancedBufferAttribute
    const b = g.getAttribute('murmurB') as THREE.InstancedBufferAttribute
    const arrow = g.getAttribute('murmurArrow') as THREE.InstancedBufferAttribute
    const points = arrowShape(seed)
    for (let i = 0; i < MURMUR_CAPACITY; i++) {
      // A point inside the unit ball: where the bird rides in the ribbon's cross section.
      let x = 0, y = 0, z = 0
      do { x = random() * 2 - 1; y = random() * 2 - 1; z = random() * 2 - 1 } while (x * x + y * y + z * z > 1)
      a.setXYZW(i, random(), x, y * 0.8, z)
      b.setXYZW(i, random(), random(), random(), random())
      const p = (i % SHAPE_POINTS) * 3
      arrow.setXYZ(i, points[p], points[p + 1], points[p + 2])
    }
    a.needsUpdate = b.needsUpdate = arrow.needsUpdate = true
  }

  private material(): THREE.MeshBasicNodeMaterial {
    // Solid, but drawn with the transparent things and writing no depth. Motion blur takes every
    // surface for one fixed to the world and would smear birds that travel with the driver; it
    // leaves whatever has the sky's depth alone.
    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true })
    const a: N = attribute('murmurA', 'vec4'), b: N = attribute('murmurB', 'vec4')
    const onVehicle: N = attribute('murmurVehicle', 'vec3').mul(this.mirror), onArrow: N = attribute('murmurArrow', 'vec3')
    const lag: N = a.x, ride: N = a.yzw
    const wave = (phase: N): N => sin(phase.mul(TAU))
    const slowA: N = this.slowA, slowB: N = this.slowB

    // Loose flight `back` seconds ago: a wandering path the whole flock trails along.
    const loose = (back: N): N => {
      const p0 = slowA.x.sub(back.mul(SLOW_HZ[0])), p1 = slowA.y.sub(back.mul(SLOW_HZ[1]))
      const p2 = slowA.z.sub(back.mul(SLOW_HZ[2])), p3 = slowA.w.sub(back.mul(SLOW_HZ[3]))
      const path = vec3(
        wave(p0).mul(WANDER.x[0]).add(wave(p2.add(0.16)).mul(WANDER.x[1])),
        wave(p1).mul(9).add(wave(p3.add(0.32)).mul(5)).add(LIFT),
        wave(p1.add(0.21)).mul(WANDER.z[0]).add(wave(p3).mul(WANDER.z[1])),
      )
      // The ribbon swells and narrows along its length, and the swelling travels.
      const swell = wave(p2.add(lag.mul(1.5))).mul(0.3).add(0.7)
      return (this.centre as N).add(path).add(ride.mul(swell.mul(15)))
    }
    // A bird's own small wandering, `back` seconds ago: no bird hovers.
    const flutter = (back: N): N => {
      const f0 = slowB.x.sub(back.mul(SLOW_HZ[4])).add(b.w), f1 = slowB.y.sub(back.mul(SLOW_HZ[5])).add(b.z)
      return vec3(wave(f0), wave(f1).mul(0.6), wave(f0.add(f1).add(0.25))).mul(1.1)
    }
    // Arrival: 0 before `t` reaches 0, then up to 1 with one small overshoot and a settle.
    const arrive = (t: N): N => {
      const s = max(t, 0)
      return float(1).sub(exp(s.mul(-1.4)).mul(cos(s.mul(1.428)).add(sin(s.mul(1.428)).mul(0.98))))
    }

    const back0: N = lag.mul(RIBBON), back1: N = back0.add(HEADING_STEP)
    const loose0 = loose(back0), flutter0 = flutter(back0)

    const u: N = this.turnAt
    const late = step(b.y, 0.05), never = step(b.y, 0.012)
    const leave = lag.mul(2.2).add(b.x.mul(0.8)).add(late.mul(b.x.mul(4).add(3)))
    const gathered = arrive(u.sub(T_GATHER).sub(leave)).mul(float(1).sub(never))
    const released = smoothstep(0, 3.5, u.sub(T_RELEASE).sub(lag.mul(2).add(b.x.mul(1.5))))
    const hold: N = gathered.mul(float(1).sub(released)).mul(this.near)
    const held = clamp(hold, 0, 1)
    const toArrow = (this.arrow as N).mul(arrive(u.sub(T_ARROW).sub(b.x.mul(1.2).add(lag))))

    const breath = wave(slowB.w).mul(0.03).add(1)
    const asVehicle = (this.attitude as N).mul(onVehicle.mul(breath).mul(this.size))
    const asArrow = (this.arrowAttitude as N).mul(onArrow.mul(this.size))
    const ripple = vec3(0, wave(slowB.z.sub(onVehicle.x.mul(0.8))).mul(0.5).mul(this.scale), 0)
    // From one drawing to the next the birds swell outward first: straight lines between two
    // shapes all cross at the middle, and the flock would pinch to a lump halfway.
    const turning = clamp(toArrow, 0, 1)
    const swirl = ride.mul(this.size).mul(turning.mul(float(1).sub(turning)).mul(3.2))
    const station = (this.anchor as N).add(mix(asVehicle, asArrow, toArrow)).add(swirl).add(ripple)
      .add(ride.mul(0.2).add(flutter0.mul(0.25)).mul(this.scale))

    // Between loose flight and its station the bird's path bows out to one side.
    const bow = ride.mul(held.mul(float(1).sub(held)).mul(20))
    const at = mix(loose0, station, hold).add(bow)

    // Heading: where the bird is against where it was a moment ago. A flock that has come out
    // to a visitor travels with them, so its birds face the way they really move over the ground.
    const heading = loose0.sub(loose(back1)).mul(float(1).sub(held))
      .add(flutter0.sub(flutter(back1)).mul(held.mul(0.5)))
      .add((this.velocity as N).mul((this.come as N).mul(HEADING_STEP)))
      .add(vec3(1e-4, 0, 0))
    const forward: N = normalize(heading)
    const right: N = normalize(cross(forward, vec3(0, 1, 0)).add(vec3(0, 0, 1e-4)))
    const up: N = cross(right, forward)
    // Holding its station a bird rears up on its wings. Level, a flock ahead of the driver would show
    // them nothing but wing edges.
    const rear = held.mul(b.z.mul(0.5).add(0.65))
    const nose: N = forward.mul(cos(rear)).add(up.mul(sin(rear)))
    const top: N = up.mul(cos(rear)).sub(forward.mul(sin(rear)))

    const beat = wave(mix((this.flap as N).x, (this.flap as N).y, step(0.5, b.z)).add(b.z.mul(7.3)))
    // A drawing close by is a small one of small birds: to its driver it looks the same.
    const span: N = (this.span as N).mul(mix(1, (this.scale as N).mul(SPREAD), held)), own: N = positionGeometry
    const wing = right.mul(own.x.mul(span).mul(0.5))
      .add(nose.mul(own.z.mul(span).mul(mix(SLIM, BROAD, held))))
      .add(top.mul(abs(own.x).mul(beat).mul(span).mul(0.3)))

    const away = length(at.sub(cameraPosition))
    const shown = smoothstep(NEAR_FROM, NEAR_TO, away).mul(float(1).sub(smoothstep(FAR * 0.8, FAR, away)))
    mat.positionNode = at.add(wing.mul(shown))

    // A dark bird against the sky, its wingtips a shade lighter than its body.
    const feather = mix(vec3(0.05, 0.045, 0.045), vec3(0.11, 0.095, 0.085), abs(own.x))
    // The scene's fog node puts the shared air on it, as on every opaque world mesh.
    mat.colorNode = feather
    applyCurve(mat)
    return mat
  }

  /** Draw the flock for this moment of the room clock. */
  update(): void {
    const home = this.hooks.home()
    if (home.seed !== this.seed) this.reseed(home.seed)
    this.options.ground = this.hooks.ground
    this.options.target = this.hooks.target
    const previous = this.frame.subject
    const f = murmurFrame(home, this.hooks.roomTime(), this.hooks.people(), this.options, this.frame)

    // Take the subject's drawing while every bird is loose (the rest at the head of a turn).
    if (f.subject !== previous) this.drawn = null
    const shape = f.subject < 0 ? null : this.hooks.shape(f.subject)
    if (shape && shape !== this.drawn && (f.u < T_GATHER || !this.drawn)) {
      this.drawn = shape
      for (let i = 0; i < MURMUR_CAPACITY; i++) {
        const p = (i % SHAPE_POINTS) * 3
        this.vehicle.setXYZ(i, shape.points[p], shape.points[p + 1], shape.points[p + 2])
      }
      this.vehicle.needsUpdate = true
    }
    // After a change of vehicle mid turn the flock goes on holding the drawing it has, and
    // takes the new one at the next rest: a mirror a little late, and no bird jumps.
    const ready = shape !== null && this.drawn !== null

    this.slowA.value.set(f.slow[0], f.slow[1], f.slow[2], f.slow[3])
    this.slowB.value.set(f.slow[4], f.slow[5], f.slow[6], f.slow[7])
    this.flap.value.set(f.flap[0], f.flap[1])
    this.turnAt.value = f.u
    this.near.value = ready ? f.near : 0
    this.come.value = f.come
    this.arrow.value = f.arrow
    // The stations are chosen for a drawing on the right of the path; on the left it is mirrored.
    // Sides change only at the start of a turn, when every bird is loose.
    this.mirror.value.x = f.right
    this.moved.x = this.moved.z = 0
    this.hooks.shift?.(f, this.moved)
    this.centre.value.set(f.centre[0] + this.moved.x, f.centre[1], f.centre[2] + this.moved.z)
    this.anchor.value.set(f.anchor[0] + this.moved.x, f.anchor[1], f.anchor[2] + this.moved.z)
    this.velocity.value.fromArray(f.velocity)
    const m = f.attitude, a = f.arrowAttitude
    this.attitude.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8])
    this.arrowAttitude.value.set(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8])
    this.size.value = murmurDrawingLength.value / 2 * f.scale
    this.scale.value = f.scale

    const count = Math.max(0, Math.min(MURMUR_CAPACITY, Math.round(murmurBirds.value)))
    this.span.value = murmurBirdSize.value * Math.min(WIDEST, Math.max(1, (FULL_FLOCK / Math.max(1, count)) ** 0.4))
    this.mesh.geometry.instanceCount = count
    this.mesh.visible = count > 0
  }

  dispose(): void {
    unregisterAcrossWater(this.mesh)
    this.scene.remove(this.mesh)
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
