/**
 * The Cyber truck's body (issue 450), generated: a folded-steel shell of flat panels lofted
 * between a few stations along its length, a force-field canopy over a real cab, a covered
 * vault behind it, full-width light bars front and rear, and one wheel per entry of the
 * vehicle's wheel layout. No bitmap and no model file (AGENTS.md, generate it; PATTERN.md).
 *
 * Roles (skins/showroom.ts): the shell is `chrome` (brushed steel), the sills and wheel arches
 * `frame`, the belt line `accent` and the vault's cover `paint`, so a player's two colours both
 * show on a steel truck. The canopy is one closed mesh tagged `canopy`; the cab inside is `trim`.
 *
 * One level of detail for now, about 900 triangles with four wheels, which is inside the
 * pattern's LOD1 budget; authored far levels are owed before it is accepted (PATTERN.md rule 4).
 */
import * as T from 'three/webgpu'
import type { BuggySkin } from '../skins/BuggySkin'
import { applyShowroom, setRole } from '../skins/showroom'
import { vehicleDecoration } from '../skins/decoration'
import { mergeStatic } from '../skins/mergeStatic'
import type { WheelSpec } from '../MiraBuggy'
import { CYBER_SHAPE, levelRun, type CyberShape, type Station } from './shape'


/** Collects flat panels as unshared triangles, so every fold is a hard edge. */
class Panels {
  private readonly positions: number[] = []
  /** A quad a, b, c, d, wound so its normal faces outward (counter-clockwise seen from outside). */
  quad(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like, d: T.Vector3Like): void { this.tri(a, b, c); this.tri(a, c, d) }
  tri(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like): void { this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z) }
  /** An axis-aligned box from its centre and half sizes. */
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number): void {
    const p = (sx: number, sy: number, sz: number) => ({ x: cx + sx * hx, y: cy + sy * hy, z: cz + sz * hz })
    this.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1))
    this.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1))
    this.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1))
    this.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1))
    this.quad(p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1))
    this.quad(p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1))
  }
  get empty(): boolean { return this.positions.length === 0 }
  geometry(): T.BufferGeometry {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.computeVertexNormals()
    return g
  }
}
const at = (x: number, y: number, z: number) => ({ x, y, z })

/**
 * A closed prism lofted between stations: for each station a ring of points across the body
 * from the left to the right, joined to the next station's ring, with both ends and the
 * underside closed. `ring(station)` gives the left half's points from the bottom up; the right
 * half mirrors it.
 */
function loft(out: Panels, stations: readonly Station[], ring: (s: Station) => (readonly [number, number])[], floorY: (s: Station) => number): void {
  const full = (s: Station) => {
    const half = ring(s)
    // Left side bottom to top, then right side top to bottom: a loop running over the top.
    return [...half.map(([x, y]) => at(-x, y, s.z)), ...half.slice().reverse().map(([x, y]) => at(x, y, s.z))]
  }
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = full(stations[i]), b = full(stations[i + 1])
    // Station i is nearer the nose (-Z). Going over the top from left to right, the outward
    // normal needs the next station's edge taken first.
    for (let k = 0; k + 1 < a.length; k++) out.quad(a[k], b[k], b[k + 1], a[k + 1])
    // Underside, facing down.
    const fa = floorY(stations[i]), fb = floorY(stations[i + 1])
    const la = a[0], ra = a[a.length - 1], lb = b[0], rb = b[b.length - 1]
    out.quad(at(la.x, fa, la.z), at(ra.x, fa, ra.z), at(rb.x, fb, rb.z), at(lb.x, fb, lb.z))
  }
  // End caps: the nose faces -Z, the tail +Z.
  const cap = (s: Station, nose: boolean) => {
    const loop = full(s), floor = floorY(s)
    const centre = at(0, (floor + loop[Math.floor(loop.length / 2)].y) / 2, s.z)
    for (let k = 0; k + 1 < loop.length; k++) nose ? out.tri(centre, loop[k + 1], loop[k]) : out.tri(centre, loop[k], loop[k + 1])
    const l = loop[0], r = loop[loop.length - 1]
    nose ? out.tri(centre, l, r) : out.tri(centre, r, l)
  }
  cap(stations[0], true); cap(stations[stations.length - 1], false)
}

export class CyberSkin implements BuggySkin {
  readonly object = new T.Group()
  readonly ready: Promise<void>
  /** The light bars are the body's own faces. */
  readonly ownLamps = true
  private readonly steel = setRole(new T.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.34, metalness: 1, name: 'cyber-steel' }), 'chrome')
  private readonly frame = setRole(new T.MeshStandardMaterial({ color: 0x15181c, roughness: 0.8, metalness: 0.3, name: 'cyber-frame' }), 'frame')
  private readonly paint = setRole(new T.MeshStandardMaterial({ color: 0x7a1838, roughness: 0.45, metalness: 0.4, name: 'cyber-cover' }), 'paint')
  private readonly accent = setRole(new T.MeshStandardMaterial({ color: 0xe9a6e0, roughness: 0.4, metalness: 0.5, name: 'cyber-belt' }), 'accent')
  private readonly canopy = setRole(new T.MeshStandardMaterial({ color: 0x10161c, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.5, name: 'cyber-canopy' }), 'canopy')
  private readonly trim = setRole(new T.MeshStandardMaterial({ color: 0x23272d, roughness: 0.85, metalness: 0.1, name: 'cyber-cab' }), 'trim')
  private readonly head = setRole(new T.MeshStandardMaterial({ color: 0xf2f6ff, emissive: 0xe8f4ff, emissiveIntensity: 1, roughness: 0.3, name: 'cyber-head' }), 'lamp')
  private readonly tail = setRole(new T.MeshStandardMaterial({ color: 0x3a0606, emissive: 0xff1605, emissiveIntensity: 1, roughness: 0.3, name: 'cyber-tail' }), 'lamp')
  private readonly tyre = setRole(new T.MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.95, metalness: 0, name: 'cyber-tyre' }), 'tyre')
  private readonly hubcap = setRole(new T.MeshStandardMaterial({ color: 0x8d949c, roughness: 0.4, metalness: 1, name: 'cyber-hub' }), 'chrome')
  /**
   * The light bars' glow. The shared vehicle material reads these colours by reference and only
   * wires a glow for a surface whose emissive intensity is not 0 when it is built, so the
   * intensity stays 1 and the brightness lives in the colour (setLights).
   */
  readonly headGlow = this.head.emissive
  readonly tailGlow = this.tail.emissive
  /** Every material the body is authored with, each tagged with its role for the shared vehicle materials. */
  readonly sources: readonly T.MeshStandardMaterial[] = [this.steel, this.frame, this.paint, this.accent, this.canopy, this.trim, this.head, this.tail, this.tyre, this.hubcap]
  private readonly body = new T.Group()
  private readonly wheels: T.Group[] = []
  private readonly spinners: T.Group[] = []
  private readonly owned: T.BufferGeometry[] = []
  private detach?: () => void
  private lastHead: boolean | null = null
  private lastTail = -1

  constructor(private readonly layout: readonly WheelSpec[], shape: CyberShape = CYBER_SHAPE) {
    this.object.name = 'cyber'
    this.build(shape)
    this.ready = Promise.resolve()
  }

  private add(panels: Panels, material: T.Material, name: string, shadow = true): void {
    if (panels.empty) return
    const geometry = panels.geometry()
    this.owned.push(geometry)
    const mesh = new T.Mesh(geometry, material)
    mesh.name = name; mesh.castShadow = mesh.receiveShadow = shadow
    this.body.add(mesh)
  }

  private build(shape: CyberShape): void {
    const { sill, stations, cab } = shape
    const [sx, sy] = sill
    const steel = new Panels(), frame = new Panels(), cover = new Panels(), belt = new Panels(), glass = new Panels(), cabin = new Panels(), head = new Panels(), tail = new Panels()

    // The tub: sill to belt, the whole length, closed on top at the belt so the cab and the
    // canopy above it are walled off from the hull's inside (PATTERN.md rule 5).
    // The underside rises to the nose and the tail where a station lifts its sill.
    loft(steel, stations, s => [[sx, s.sill ?? sy], [s.belt[0], s.belt[1]]], s => s.sill ?? sy)
    for (let i = 0; i + 1 < stations.length; i++) {
      const a = stations[i], b = stations[i + 1]
      steel.quad(at(-a.belt[0], a.belt[1], a.z), at(a.belt[0], a.belt[1], a.z), at(b.belt[0], b.belt[1], b.z), at(-b.belt[0], b.belt[1], b.z))
    }
    // The nose wedge ahead of the screen and the vault's sloping sides behind the cab, belt to top.
    const upper = (from: number, to: number, out: Panels) => loft(out, stations.slice(from, to + 1), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
    upper(0, cab[0], steel)
    upper(cab[2], stations.length - 1, cover)
    // The canopy: one closed mesh over the cab, from the screen's base over the peak to the cab's back.
    upper(cab[0], cab[2], glass)

    // Sills: a dark band under the tub, and a belt line in the player's accent along each side.
    const z0 = stations[0].z, z1 = stations[stations.length - 1].z, mid = (z0 + z1) / 2, half = (z1 - z0) / 2
    const run = levelRun(shape)
    frame.box(0, sy - 0.07, (run.from + run.to) / 2, sx - 0.02, 0.07, (run.to - run.from) / 2 - 0.05)
    for (const side of [-1, 1]) belt.box(side * 1.205, 1.0, mid + 0.2, 0.012, 0.022, half - 0.5)

    // Wheel arches: a heavy trapezoid over each wheel, standing a little proud of the side.
    const arch = shape.wheelRadius + 0.16
    for (const wheel of this.layout) {
      const z = -shape.hub.z * wheel.axle, x = wheel.side * (shape.hub.x + 0.02)
      const o = wheel.side * 0.09, top = sy + arch + 0.22
      const p = (dz: number, y: number, dx: number) => at(x + dx, y, z + dz)
      // Outer face, then the two sloping shoulders and the top: an open hood over the tyre.
      const a = p(-arch - 0.12, sy, o), b = p(-arch * 0.55, top, o), c = p(arch * 0.55, top, o), d = p(arch + 0.12, sy, o)
      const ai = p(-arch - 0.12, sy, -o), bi = p(-arch * 0.55, top, -o), ci = p(arch * 0.55, top, -o), di = p(arch + 0.12, sy, -o)
      const flip = wheel.side < 0
      const q = (k: T.Vector3Like, l: T.Vector3Like, m: T.Vector3Like, n: T.Vector3Like) => flip ? frame.quad(n, m, l, k) : frame.quad(k, l, m, n)
      q(a, ai, bi, b); q(b, bi, ci, c); q(c, ci, di, d)
      // A narrow rim on the outer edge so the hood reads as a folded plate, not a sheet.
      q(a, b, p(-arch * 0.5, top - 0.07, o), p(-arch - 0.02, sy, o)); q(c, d, p(arch + 0.02, sy, o), p(arch * 0.5, top - 0.07, o))
    }

    // Light bars across the full width: white ahead, red behind.
    const nose = stations[0], rear = stations[stations.length - 1]
    head.box(0, nose.top[1] - 0.03, nose.z - 0.012, nose.top[0] - 0.02, 0.022, 0.014)
    tail.box(0, rear.top[1] - 0.04, rear.z + 0.012, rear.top[0] - 0.03, 0.022, 0.014)

    // The cab: floor, a dash under the screen and a seat back, facing inward, well clear of the eye.
    const front = stations[cab[0]], peak = stations[cab[1]], back = stations[cab[2]]
    const floor = Math.max(front.belt[1], back.belt[1]) + 0.012
    cabin.box(0, floor, (front.z + back.z) / 2, 1.05, 0.012, (back.z - front.z) / 2 - 0.05)
    cabin.box(0, floor + 0.11, front.z + 0.3, 0.9, 0.1, 0.16)
    cabin.box(0, floor + 0.2, back.z - 0.16, 0.72, 0.2, 0.07)
    void peak

    this.add(steel, this.steel, 'cyber-shell'); this.add(frame, this.frame, 'cyber-arches'); this.add(cover, this.paint, 'cyber-vault')
    this.add(belt, this.accent, 'cyber-belt'); this.add(cabin, this.trim, 'cyber-cab'); this.add(head, this.head, 'cyber-head', false); this.add(tail, this.tail, 'cyber-tail', false)
    mergeStatic(this.body)
    // The canopy stays its own closed mesh, with nothing merged into it.
    const canopy = new T.Mesh(glass.geometry(), this.canopy)
    this.owned.push(canopy.geometry); canopy.name = 'cyber-canopy'
    this.body.add(canopy)
    // The drawing stands on y = 0; the vehicle's origin rides above the ground.
    this.body.position.y = -shape.ground
    this.object.add(this.body)

    // Wheels: one per layout entry, a tyre and a hub that spin together inside a group that steers.
    const tyre = new T.CylinderGeometry(shape.wheelRadius, shape.wheelRadius, shape.tyreHalfWidth * 2, 20, 1).rotateZ(Math.PI / 2)
    const hub = new T.CylinderGeometry(shape.wheelRadius * 0.58, shape.wheelRadius * 0.58, shape.tyreHalfWidth * 2 + 0.02, 7, 1).rotateZ(Math.PI / 2)
    this.owned.push(tyre, hub)
    for (let i = 0; i < this.layout.length; i++) {
      const group = new T.Group(), spinner = new T.Group()
      const t = new T.Mesh(tyre, this.tyre), h = new T.Mesh(hub, this.hubcap)
      t.castShadow = h.castShadow = true
      spinner.add(t, h); group.add(spinner)
      group.name = `cyber-wheel-${i}`
      this.wheels.push(group); this.spinners.push(spinner); this.object.add(group)
    }
    // Lamps to their resting glow before the shared materials are built from them.
    this.setLights(false, false)
    this.detach = applyShowroom(this.object, vehicleDecoration)
  }

  setWheel(index: number, localPosition: T.Vector3, steerAngle: number, spinAngle: number): void {
    const wheel = this.wheels[index]
    if (!wheel) return
    wheel.position.copy(localPosition)
    wheel.rotation.y = steerAngle
    this.spinners[index].rotation.x = spinAngle
  }
  /** Radius and width as multiples of the standard wheel's (see BuggySkin.setTyreScale). */
  setTyreScale(radius: number, width: number): void {
    for (const spinner of this.spinners) spinner.scale.set(width, radius, radius)
  }
  /** A truck has no wings. */
  setWings(): void {}
  setColors(body: T.ColorRepresentation, accent: T.ColorRepresentation): void {
    this.paint.color.set(body); this.accent.color.set(accent)
  }
  setLights(braking: boolean, headlights = false): void {
    // The merged body keeps references to the emissive colours, so change those, not copied scalars.
    if (headlights !== this.lastHead) {
      this.lastHead = headlights
      this.head.emissive.set(0xe8f4ff).multiplyScalar(headlights ? 3 : 0.25)
    }
    const mode = braking ? 2 : headlights ? 1 : 0
    if (mode !== this.lastTail) {
      this.lastTail = mode
      this.tail.emissive.set(0xff1605).multiplyScalar(braking ? 1.5 : headlights ? 0.6 : 0.12)
    }
  }
  triangles(): number {
    let n = 0
    this.object.traverse(o => { if (o instanceof T.Mesh) { const g = o.geometry as T.BufferGeometry; n += (g.index ? g.index.count : g.getAttribute('position').count) / 3 } })
    return n
  }
  dispose(): void {
    this.detach?.(); this.detach = undefined
    this.object.removeFromParent()
    for (const geometry of this.owned) geometry.dispose()
    this.object.traverse(o => { if (o instanceof T.Mesh) (o.geometry as T.BufferGeometry).dispose() })
    for (const m of this.sources) m.dispose()
  }
}
