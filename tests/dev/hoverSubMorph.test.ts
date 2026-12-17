import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { visibleBounds } from '../../src/dev/vehicleLab/logic'
import { HoverSubRig, SUB_SCHEMES } from '../../src/dev/vehicleLab/hoverSub/rig'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING, LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'

/**
 * The vehicle lab's hover to submarine study (issue #373, second pass). The owner, 6 December
 * 2026: start from the body of the current hovercraft and add Spirula's accents to the
 * underwater mode; above water only the rear fin may change. These hold that: at the surface
 * every variation is the live hovercraft, vertex for vertex, plus at most a fin root; every
 * pose from hover to submarine is finite and moves smoothly; and a morph there and back ends
 * where it began.
 */
describe('hover to submarine study', () => {
  const rig = new HoverSubRig()
  const schemes = SUB_SCHEMES.map((s, i) => [s.id, i] as const)
  const mechanical = schemes.filter(([, scheme]) => SUB_SCHEMES[scheme].venturi)
  const original = schemes.filter(([, scheme]) => !SUB_SCHEMES[scheme].venturi)
  const shown = (o: THREE.Object3D, root: THREE.Object3D) => { for (let p: THREE.Object3D | null = o; p && p !== root.parent; p = p.parent) if (!p.visible) return false; return true }
  /** Every vertex of the meshes on show under `root`, in the craft's frame, to the tenth of a millimetre. */
  const vertices = (root: THREE.Object3D): Set<string> => {
    root.updateMatrixWorld(true)
    const out = new Set<string>(), p = new THREE.Vector3()
    root.traverse(o => {
      if (!(o instanceof THREE.Mesh) || !shown(o, root)) return
      const position = o.geometry.getAttribute('position')
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld)
        out.add(`${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)},${Math.round(p.z * 1e4)}`)
      }
    })
    return out
  }
  /** Each mesh on show with its vertices in the craft's frame, for measuring how far a step moves them. */
  const cloud = (): Map<THREE.Mesh, Float32Array> => {
    rig.object.updateMatrixWorld(true)
    const out = new Map<THREE.Mesh, Float32Array>(), p = new THREE.Vector3()
    rig.object.traverse(o => {
      if (!(o instanceof THREE.Mesh) || !shown(o, rig.object)) return
      const position = o.geometry.getAttribute('position'), flat = new Float32Array(position.count * 3)
      for (let i = 0; i < position.count; i++) { p.fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld); flat[i * 3] = p.x; flat[i * 3 + 1] = p.y; flat[i * 3 + 2] = p.z }
      out.set(o, flat)
    })
    return out
  }

  /**
   * A light group cut by planes across the lip (constant z, every 5 mm): at each, the centre and half
   * width of the outline where its tubes cross the plane, or nothing where it is dark there. Read from the
   * triangles, so it holds for any tube layout, its segment ends and both mirrored sides.
   */
  const lightProfile = (group: THREE.Object3D) => {
    group.updateMatrixWorld(true)
    const tris: THREE.Vector3[][] = []
    group.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      const position = o.geometry.getAttribute('position'), index = o.geometry.getIndex()
      const at = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld)
      const count = index ? index.count : position.count
      for (let t = 0; t < count; t += 3) tris.push([0, 1, 2].map(k => at(index ? index.getX(t + k) : t + k)))
    })
    const zs = tris.flat().map(v => v.z)
    const from = Math.min(...zs), to = Math.max(...zs)
    const cuts: { z: number; centre?: THREE.Vector3; half: number; outline: THREE.Vector3[] }[] = []
    for (let z = from + .0025; z < to; z += .005) {
      const hits: THREE.Vector3[] = []
      for (const tri of tris) for (let e = 0; e < 3; e++) {
        const a = tri[e], b = tri[(e + 1) % 3]
        if ((a.z - z) * (b.z - z) < 0) hits.push(a.clone().lerp(b, (z - a.z) / (b.z - a.z)))
      }
      if (!hits.length) { cuts.push({ z, half: 0, outline: [] }); continue }
      const centre = hits.reduce((sum, v) => sum.add(v), new THREE.Vector3()).divideScalar(hits.length)
      cuts.push({ z, centre, half: Math.max(...hits.map(v => v.distanceTo(centre))), outline: hits })
    }
    // Lit runs along the lip: consecutive cuts that cross a tube.
    const runs: { from: number; to: number; cuts: typeof cuts }[] = []
    for (const cut of cuts) {
      const last = runs.at(-1)
      if (!cut.centre) continue
      if (last && last.cuts.at(-1)!.z >= cut.z - .0051) { last.to = cut.z; last.cuts.push(cut) } else runs.push({ from: cut.z, to: cut.z, cuts: [cut] })
    }
    return { cuts, runs, tris: tris.length }
  }

  it('preserves the original scheme links and gives every study a distinct shape', () => {
    expect(SUB_SCHEMES.map(s => s.id)).toEqual(['mantle', 'dive', 'veil', 'lantern',
      'lantern-shroud', 'lantern-venturi', 'lantern-keel', 'venturi-wrap', 'venturi-intake', 'venturi-trim'])
    for (const s of SUB_SCHEMES) { expect(s.paint).toBe(LOWWING.paint); expect(s.accent).toBe(LOWWING.accent) }
    const signature = (s: typeof SUB_SCHEMES[number]) => JSON.stringify([s.fins.map(f => [f.kind, f.z0, f.z1]), s.lines, s.tail, s.drive, s.bowplanes, s.lantern, s.venturi])
    expect(new Set(SUB_SCHEMES.map(signature)).size).toBe(SUB_SCHEMES.length)
  })

  it.each(original)('%s at the surface is the live hovercraft, vertex for vertex', (id, scheme) => {
    const live = new HoverBody(LOWWING_SPEC, 0, false, false)
    const real = vertices(live.object)
    rig.pose(scheme, 0, 0)
    const study = vertices(rig.body.object)
    expect(real.size).toBeGreaterThan(5000)
    // Nothing of the hovercraft is missing or moved, and its body shows nothing the game's does not.
    let missing = 0, extra = 0
    for (const v of real) if (!study.has(v)) missing++
    for (const v of study) if (!real.has(v)) extra++
    expect(missing, `${id}: vertices of the live hull missing at the surface`).toBe(0)
    expect(extra, `${id}: vertices at the surface that the live hull does not have`).toBe(0)
    live.dispose()
  })

  it.each(original)('%s adds nothing above water but the fin roots the owner allowed', (id, scheme) => {
    rig.pose(scheme, 0, 0)
    const allowed = rig.allowedAtSurface()
    expect(rig.surfaceParts(), id).toEqual(allowed)
    // Only a variation with its own tail has anything to show, and it is a fin root and its capped stage.
    expect(allowed).toEqual(SUB_SCHEMES[scheme].tail === 'torpedo' || SUB_SCHEMES[scheme].lantern ? [] : ['tail-fin-root', 'tail-fin-stage'])
    // As a submarine it shows its fins.
    rig.pose(scheme, 1, 0)
    expect(rig.surfaceParts().some(name => name.endsWith('-fin'))).toBe(true)
  })

  it.each(mechanical)('%s keeps the shoulder fins and uses rigid, reversible mechanical parts', (_id, scheme) => {
    const standard = schemes.find(([name]) => name === 'lantern-venturi')![1]
    const part = (name: string) => rig.object.getObjectByName(name)!
    rig.setHelm(0)
    rig.pose(standard, 1, 2)
    const shoulder = [...vertices(part('mantle-fin'))]
    const stockNacelles = rig.body.object.children.filter(child => child.name === 'torpedo-thruster')
    const nativeReach = stockNacelles.map(child => child.position.z)

    rig.pose(scheme, 0)
    const stripe = part('lantern-wing-stripe')
    const rear = part('rear-fender-root-R')
    const slider = part('rear-fender-stage-R')
    const stabilizer = part('venturi-stabilizer-stage')
    const plane = part('stern-plane-pivot-R')
    const tip = part('stern-tip-pivot-R')
    const at = (object: THREE.Object3D) => object.getWorldPosition(new THREE.Vector3()).toArray()
    const fixed = [at(stripe), at(rear)]
    const stowed = [at(slider), at(stabilizer)]
    const tail = [plane.quaternion.clone(), tip.quaternion.clone()]
    const buffers = [rear, slider, stabilizer, plane, tip]
      .flatMap(object => object.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh))
      .map(mesh => mesh.geometry.getAttribute('position'))
    const versions = buffers.map(buffer => (buffer as THREE.BufferAttribute).version)
    // Bug caught (#373): the front inlays sampled a blister mesh that HoverBody's static merge had
    // folded away, so all three studies built empty front light groups. Every front and rear
    // exterior light on both sides is real, shown geometry in the active study.
    for (const suffix of ['R', 'L']) {
      for (const name of [`front-fender-light-${suffix}`, `rear-fender-root-${suffix}`]) {
        const inlays: THREE.Mesh[] = []
        part(name).traverse(o => { if (o instanceof THREE.Mesh && /inlay/i.test(o.name)) inlays.push(o) })
        expect(inlays.length, name).toBeGreaterThan(0)
        for (const inlay of inlays) {
          expect(shown(inlay, rig.object), name).toBe(true)
          expect(inlay.geometry.getAttribute('position').count, name).toBeGreaterThan(0)
        }
      }
    }
    // The front inlays lie on the visible outer fender lip (#373): from an ordinary side view and from
    // above and outboard nothing of the craft hides them, every sampled point sits within a few
    // millimetres of the hull (no floating ribbon), and they do not move as the craft deploys.
    const frontInlays = (suffix: string) => { const found: THREE.Mesh[] = []; part(`front-fender-light-${suffix}`).traverse(o => { if (o instanceof THREE.Mesh) found.push(o) }); return found }
    const seen = (suffix: string) => {
      rig.object.updateMatrixWorld(true)
      const sign = suffix === 'R' ? 1 : -1, ray = new THREE.Raycaster(), p = new THREE.Vector3()
      const blockers: THREE.Mesh[] = []
      rig.object.traverse(o => { if (o instanceof THREE.Mesh && shown(o, rig.object) && !/inlay/i.test(o.name)) blockers.push(o) })
      const views = { side: new THREE.Vector3(sign, .14, 0), above: new THREE.Vector3(sign * .6, .8, 0) }
      const clear = { side: 0, above: 0 }; let total = 0, gap = 0, worst = ''
      for (const inlay of frontInlays(suffix)) {
        const position = inlay.geometry.getAttribute('position')
        for (let i = 0; i < position.count; i += 9) {
          total++; p.fromBufferAttribute(position, i).applyMatrix4(inlay.matrixWorld)
          for (const [view, d] of Object.entries(views)) { ray.set(p.clone().addScaledVector(d.clone().normalize(), .03), d.clone().normalize()); ray.far = 6; if (!ray.intersectObjects(blockers, false).length) clear[view as 'side' | 'above']++ }
        }
      }
      // No floating light: every lit cut of the front group (the first and last of each run and every
      // fourth between) lies within a few centimetres of the hull, looking all round the cut from its
      // centre and its outline. Measured from the tube's own cross section, since the lip is a knife edge
      // that a ray from one vertex of a thicker tube can pass by.
      const profile = lightProfile(part(`front-fender-light-${suffix}`))
      let checked = 0
      for (const run of profile.runs) {
        const picks = run.cuts.filter((_, i) => i % 4 === 0 || i === run.cuts.length - 1)
        for (const cut of picks) {
          checked++
          // From the centre all round and tilted fore and aft (where the lip curves round the nose the hull
          // lies ahead, not across), and from each point of the outline all round: the merged shell has seams at the lip
          // that a single ray can slip through, but a light off the fender is far from the hull at every point.
          const nearest = (from: THREE.Vector3, tilts: number[]) => {
            let near = Infinity
            for (let k = 0; k < 16; k++) for (const tilt of tilts) {
              const angle = k / 16 * Math.PI * 2
              ray.set(from, new THREE.Vector3(Math.cos(angle), Math.sin(angle), tilt).normalize()); ray.far = 1
              near = Math.min(near, ray.intersectObjects(blockers, false)[0]?.distance ?? Infinity)
            }
            return near
          }
          let near = nearest(cut.centre!, [0, .5, -.5])
          // The outline only where the centre found no hull close by (a seam), to keep the check quick.
          if (near > .03) for (const from of cut.outline) near = Math.min(near, nearest(from, [0]))
          if (near > gap) { gap = near; worst = `${cut.centre!.toArray().map(v => v.toFixed(3))}` }
        }
      }
      // Nothing to check would pass silently: the front light must have tubes and lit cuts on this side.
      expect(profile.tris, `front ${suffix} has geometry`).toBeGreaterThan(0)
      expect(checked, `front ${suffix} lit cuts checked`).toBeGreaterThan(10)
      return { side: clear.side / total, above: clear.above / total, gap, worst }
    }
    const frontAt = (suffix: string) => { rig.object.updateMatrixWorld(true); return new THREE.Box3().setFromObject(part(`front-fender-light-${suffix}`)) }
    for (const suffix of ['R', 'L']) {
      const view = seen(suffix)
      expect(view.side, `front ${suffix} from the side ${JSON.stringify(view)}`).toBeGreaterThan(.9)
      // Trim's second line runs on the fender's top face, partly under the shoulder fins from above.
      expect(view.above, `front ${suffix} from above and outboard ${JSON.stringify(view)}`).toBeGreaterThan(.85)
      expect(view.gap, `front ${suffix} lies on the hull ${JSON.stringify(view)}`).toBeLessThan(.03)
    }
    const restingFront = [frontAt('R'), frontAt('L')]
    // The two front inlays mirror each other across the centreline.
    rig.object.updateMatrixWorld(true)
    const span = (name: string) => new THREE.Box3().setFromObject(part(name))
    const [right, left] = [span('front-fender-light-R'), span('front-fender-light-L')]
    expect(right.min.x).toBeGreaterThan(0)
    expect(left.max.x).toBeCloseTo(-right.min.x, 4)
    expect(left.min.z).toBeCloseTo(right.min.z, 4)
    expect(rig.surfaceParts()).toEqual(rig.allowedAtSurface())
    expect(part('wing-R').visible).toBe(false)
    expect(part('wing-L').visible).toBe(false)
    expect(part('canopy-brow')).toBeUndefined()
    expect(part('tail-propulsor')).toBeUndefined()

    rig.pose(scheme, 1, 2)
    expect([...vertices(part('mantle-fin'))]).toEqual(shoulder)
    for (const [i, suffix] of ['R', 'L'].entries()) {
      expect(frontAt(suffix).equals(restingFront[i]), `front ${suffix} stays on the static lip`).toBe(true)
      const deployed = seen(suffix)
      expect(deployed.side, `front ${suffix} deployed, from the side ${JSON.stringify(deployed)}`).toBeGreaterThan(.9)
    }
    expect([at(stripe), at(rear)]).toEqual(fixed)
    expect(at(slider)[0]).toBeGreaterThan(stowed[0][0])
    expect(at(stabilizer)[1]).toBeGreaterThan(stowed[1][1])
    expect(plane.quaternion.equals(tail[0])).toBe(false)
    expect(tip.quaternion.equals(tail[1])).toBe(false)
    expect(buffers.map(buffer => (buffer as THREE.BufferAttribute).version)).toEqual(versions)
    expect(stockNacelles).toHaveLength(2)
    for (const [i, nacelle] of stockNacelles.entries()) {
      expect(nacelle.visible).toBe(true)
      expect(nacelle.position.z).toBeGreaterThan(nativeReach[i])
    }
    const trim = tip.quaternion.clone()
    rig.setHelm(1)
    rig.pose(scheme, 1, 2)
    if (SUB_SCHEMES[scheme].venturi!.tipTrim > 0) expect(tip.quaternion.equals(trim)).toBe(false)
    else expect(tip.quaternion.equals(trim)).toBe(true)

    rig.setHelm(0)
    rig.pose(scheme, 0)
    expect([at(stripe), at(rear)]).toEqual(fixed)
    expect([at(slider), at(stabilizer)]).toEqual(stowed)
    expect(plane.quaternion.equals(tail[0])).toBe(true)
    expect(tip.quaternion.equals(tail[1])).toBe(true)
    rig.pose(standard, 0)
    expect(part('wing-R').visible).toBe(true)
    expect(part('wing-L').visible).toBe(true)
  })

  it.each(schemes.filter(([, scheme]) => SUB_SCHEMES[scheme].lantern))(
    '%s keeps one rotor and its swept tips extend outward throughout entry', (id, scheme) => {
      rig.setHelm(0)
      rig.pose(scheme, 0)
      const right = rig.body.object.getObjectByName('wing-R')!
      const stand = rig.body.object.getObjectByName('lantern-wing-stand')!
      expect(stand).toBeDefined()
      const rest = new THREE.Box3().setFromObject(right, true)
      let tip = rest.max.x
      for (const fraction of [.30, .40, .50, .60, .70, .80, .90, 1]) {
        rig.pose(scheme, fraction)
        const live = new THREE.Box3().setFromObject(right, true)
        expect(live.max.x, `${id} outward reach at ${fraction}`).toBeGreaterThanOrEqual(tip - .0001)
        tip = live.max.x
        const support = new THREE.Box3().setFromObject(stand, true)
        expect(support.min.z).toBeGreaterThan(live.min.z)
      }
      const tail = rig.object.getObjectByName('tail-propulsor')!
      const rotors = tail.children.filter(child => child.name === 'propulsor-rotor')
      expect(rotors).toHaveLength(1)
      expect(tail.position.z).toBeGreaterThan(2.66)
      expect(tip).toBeGreaterThan(rest.max.x)
      expect(new THREE.Box3().setFromObject(right, true).max.z).toBeGreaterThan(rest.max.z)
      expect(SUB_SCHEMES[scheme].fins[0].width).toBeLessThan(SUB_SCHEMES[3].fins[0].width)
      const before = rotors[0].rotation.z
      rig.spin(.1, .5)
      expect(rotors[0].rotation.z).not.toBe(before)
    },
  )

  it.each(schemes)('%s stays finite and moves smoothly from hover to submarine', (id, scheme) => {
    let last: Map<THREE.Mesh, Float32Array> | null = null
    let widest = 0
    for (let i = 0; i <= 100; i++) {
      rig.setHeight(.3 + .4 * i / 100)
      // Time and the helm are held still, so what moves between steps is the morph alone.
      rig.setHelm(.5)
      rig.pose(scheme, i / 100, 2)
      rig.spin(0, .5)
      expect(rig.matrices().every(Number.isFinite), `${id} at ${i} %`).toBe(true)
      const box = visibleBounds(rig.object).clone()
      expect([...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite), `${id} bounds at ${i} %`).toBe(true)
      const now = cloud()
      for (const [mesh, flat] of now) {
        for (let k = 0; k < flat.length; k++) if (!Number.isFinite(flat[k])) throw new Error(`${id} at ${i} %: ${mesh.parent?.name} has a vertex that is not finite`)
        const before = last?.get(mesh)
        if (!before || before.length !== flat.length) continue
        for (let k = 0; k < flat.length; k += 3) {
          const d = Math.hypot(flat[k] - before[k], flat[k + 1] - before[k + 1], flat[k + 2] - before[k + 2])
          if (d > widest) widest = d
        }
      }
      last = now
    }
    // One percent of the morph never moves any point of the craft more than a hand's width.
    expect(widest, `${id}: the furthest any vertex moves in one percent of the morph, metres`).toBeLessThan(.09)
    expect(widest).toBeGreaterThan(0)
  })

  it.each(schemes)('%s returns to its hover shape after a full morph', (_id, scheme) => {
    rig.setHeight(.3); rig.setHelm(0)
    rig.pose(scheme, 0, 3)
    const rest = rig.matrices(), hull = vertices(rig.body.object)
    rig.pose(scheme, 1, 7)
    expect(rig.matrices()).not.toEqual(rest)
    rig.pose(scheme, 0, 3)
    expect(rig.matrices()).toEqual(rest)
    expect(vertices(rig.body.object)).toEqual(hull)
  })

  // Bug caught (#373, our own comparison could not tell the three front lights apart at the fitted view):
  // the front inlays read as one thin line however they were drawn. On the front lip, on both sides, Wrap
  // is one unbroken light, Intake repeats short dashes with physical gaps between them, and Trim is two
  // long bars with one physical break, each bar longer than the break and than any Intake dash.
  it('gives the three front fender lights distinct patterns on the same lip', () => {
    const part = (name: string) => rig.object.getObjectByName(name)!
    const byLighting = (lighting: string) => mechanical.find(([, scheme]) => SUB_SCHEMES[scheme].venturi?.lighting === lighting)![1]
    rig.setHelm(0)
    const lit = new Map<string, { runs: number[]; gaps: number[]; width: number }>()
    for (const lighting of ['ribbon', 'segments', 'twin']) {
      rig.pose(byLighting(lighting), 0)
      for (const suffix of ['R', 'L']) {
        const { runs } = lightProfile(part(`front-fender-light-${suffix}`))
        expect(runs.length, `${lighting} ${suffix} has light`).toBeGreaterThan(0)
        const lengths = runs.map(run => run.to - run.from), gaps = runs.slice(1).map((run, i) => run.from - runs[i].to)
        // A physical gap is wider than the light itself (twice its widest half cross section).
        const width = 2 * Math.max(...runs.flatMap(run => run.cuts.map(cut => cut.half)))
        if (suffix === 'R') lit.set(lighting, { runs: lengths, gaps, width })
        if (lighting === 'ribbon') expect(runs.length, `${lighting} ${suffix} unbroken`).toBe(1)
        if (lighting === 'segments') {
          expect(runs.length, `${lighting} ${suffix} repeats`).toBeGreaterThanOrEqual(3)
          for (const gap of gaps) expect(gap, `${lighting} ${suffix} gap`).toBeGreaterThan(width)
        }
        if (lighting === 'twin') {
          expect(runs.length, `${lighting} ${suffix} two bars`).toBe(2)
          expect(gaps[0], `${lighting} ${suffix} break`).toBeGreaterThan(width)
          for (const length of lengths) expect(length, `${lighting} ${suffix} bar`).toBeGreaterThan(gaps[0])
        }
      }
    }
    const longestDash = Math.max(...lit.get('segments')!.runs)
    for (const bar of lit.get('twin')!.runs) expect(bar, 'a Trim bar is longer than any Intake dash').toBeGreaterThan(longestDash)
    expect(lit.get('ribbon')!.runs[0], 'Wrap is longer than a Trim bar').toBeGreaterThan(Math.max(...lit.get('twin')!.runs))
  })
})
