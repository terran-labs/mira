import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { cr, loft } from '../../../vehicles/jetgen/shapes'
import type { Hull } from './hull'
import type { HoverSubMaterials } from './materials'
import { foil, ovalRing, stage, sweep } from './parts'

const V = THREE.Vector3
const DEG = Math.PI / 180

export interface VenturiMechanics {
  lighting: 'ribbon' | 'segments' | 'twin'
  fenderFlare: number
  slide: number
  nacelleTravel: number
  shroudTravel: number
  hingeRadius: number
  sweep: number
  tip: number
  tipTrim: number
  stabilizerTravel: number
  stabilizerChord: number
}

export function venturiNacelleZ(fold: number, design: VenturiMechanics): number {
  const slide = stage(fold, .35, .8)
  return 2 - 1.05 * (1 - slide) + slide * design.nacelleTravel
    + stage(fold, .57, .96) * design.shroudTravel
}

// The outer edge curls forward around the shoulder. Keep the wide leading flare stiff
// while the narrower leaf slides between the two skins at the rear.
const FENDER: number[][] = [
  [-.68, 1.38, .32, .035],
  [-.43, 1.40, .35, .18],
  [.04, 1.32, .355, .21],
  [.63, 1.30, .36, .23],
  [1.23, 1.31, .32, .17],
  [1.64, 1.28, .275, .028],
]
const GUIDE_START = .18

function attach(parent: THREE.Object3D, name: string, geometry: THREE.BufferGeometry, material: THREE.Material): void {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.castShadow = mesh.receiveShadow = !material.transparent
  parent.add(mesh)
}

function group(parent: THREE.Object3D, name: string): THREE.Group {
  const object = new THREE.Group()
  object.name = name
  parent.add(object)
  return object
}

function link(a: THREE.Vector3, b: THREE.Vector3, radius: number): THREE.BufferGeometry {
  const axis = b.clone().sub(a)
  return new THREE.CylinderGeometry(radius, radius, axis.length(), 10)
    .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), axis.normalize()))
    .translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
}

function fenderSkin(rows: number[][], vertical: number, width: number, depth: number) {
  return loft(Array.from({ length: 17 }, (_, i) => {
    const [z, x, y, span] = cr(rows, i / 16)
    return ovalRing(z, span * width, depth, 2.6, 12, x, y + vertical)
  }))
}

/**
 * Sections along the front deck, from where the lip leaves the nose's curve to where the rear fender's
 * leading flare begins (FENDER[0]). It started at -1.52, so the front half of the lip, the part the
 * fitted view sees, had no light and only its rear end showed beside the fender plate (#373). Ahead of
 * about -1.70 the outermost point in the band climbs onto the nose and leaves the lip.
 */
const LIP = { z0: -1.86, z1: -.76, steps: 27, y0: .07, y1: .22, follow: .015 }

/**
 * Sample the visible outer lip of the stock front fender: on each section the outermost point of the
 * body's static shell within the lip's height band. The lip is on the body itself (HoverBody merges
 * its static leaves into one mesh), so it never moves with deployment, unlike the lift blister under it
 * that an earlier path followed and the deck hid (#373). Moving parts (bowplanes, lifts, fins) are
 * ignored, so a deployed bowplane cannot pull the line off the hull.
 */
export function fenderLip(body: THREE.Object3D): THREE.Vector3[] {
  body.updateMatrixWorld(true)
  const toBody = body.matrixWorld.clone().invert()
  const frame = new THREE.Group()
  for (const child of body.children) {
    if (!(child instanceof THREE.Mesh) || !child.visible) continue
    const materials = Array.isArray(child.material) ? child.material : [child.material]
    if (materials.some(material => material.transparent)) continue
    const copy = new THREE.Mesh(child.geometry, child.material)
    copy.matrixAutoUpdate = false
    copy.matrix.multiplyMatrices(toBody, child.matrixWorld)
    frame.add(copy)
  }
  frame.updateMatrixWorld(true)
  const ray = new THREE.Raycaster()
  const direction = new V(-1, 0, 0)
  // From the rear fender forward, each section's outermost point within a narrow band about the last
  // one's height: the lip is followed round the nose's curve instead of jumping onto the deck above it,
  // and the line ends where the lip does.
  const points: THREE.Vector3[] = []
  let height: number | undefined
  for (let i = LIP.steps; i >= 0; i--) {
    const z = THREE.MathUtils.lerp(LIP.z0, LIP.z1, i / LIP.steps)
    const [low, high] = height === undefined ? [LIP.y0, LIP.y1] : [height - LIP.follow, height + LIP.follow]
    let outer: THREE.Vector3 | undefined
    for (let y = low; y <= high + 1e-6; y += .004) {
      ray.set(new V(2, y, z), direction)
      const hit = ray.intersectObjects(frame.children, false)[0]?.point
      if (hit && (!outer || hit.x > outer.x)) outer = hit
    }
    if (!outer) break
    height = outer.y
    points.unshift(outer)
  }
  // The lip is a knife edge sampled in 4 mm steps: ease the section-to-section jitter, then sit the
  // line just proud of the surface.
  return points.map((point, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)]
    return new V((a.x + 2 * point.x + b.x) / 4 + .005, (a.y + 2 * point.y + b.y) / 4 + .002, point.z)
  })
}

/** A horizontal foil, with the span in +X and the chord trailing toward +Z. */
const plane = (rows: number[][]) => foil(rows.map(([span, y, z, chord, thickness]) =>
  [-y, span, z, chord, thickness]), 9, 12).rotateZ(-Math.PI / 2)

interface Side {
  slide: THREE.Group
  hinge: THREE.Group
  tip: THREE.Group
  sign: number
}

export class VenturiDress {
  readonly surface: THREE.Group[] = []
  private readonly sides: Side[] = []
  private readonly stabilizer: THREE.Group
  private readonly lights: ReturnType<HoverSubMaterials['glow']>[]

  constructor(root: THREE.Group, body: THREE.Object3D, hull: Hull, materials: HoverSubMaterials, private readonly design: VenturiMechanics, index: number) {
    const stripe = body.getObjectByName('lantern-wing-stripe')!
    const stripeBounds = new THREE.Box3()
    stripe.traverse(child => {
      if (!(child instanceof THREE.Mesh)) return
      child.geometry.computeBoundingBox()
      stripeBounds.union(child.geometry.boundingBox!)
    })
    const stripeTop = stripeBounds.max
    const hingeY = stripeTop.y + .005
    const hingeZ = stripeTop.z - .20
    const glow = materials.glow(0xffcb83, { to: 0x73e1f2, seed: index, strength: 1.7 })
    const innerGlow = design.lighting === 'twin'
      ? materials.glow(0xb682ff, { to: 0x53e4f5, seed: index, strength: 1.35 })
      : glow
    // The front lip stays amber through the whole morph (#373): the shared glow grades toward cyan along
    // the craft, and the deployed lip moves into that grade. Same strength and rhythm, its own handle.
    const frontGlow = materials.glow(0xffcb83, { seed: index, strength: 1.7 })
    this.lights = innerGlow === glow ? [glow, frontGlow] : [glow, innerGlow, frontGlow]
    const lip = fenderLip(body)
    const fender = FENDER.map(([z, x, y, span]) =>
      [z, x, y, span + design.fenderFlare * Math.max(0, 1 - Math.abs(z + .36) / .60)])

    // The front treatments read at the fitted view (#373); the rear keeps its own spacing and widths. On
    // the front lip Trim is two long bars with one dark break, on the same lip: the fender face inside the
    // lip is open for only 2 to 3 cm before the deck overhangs it, too narrow for a parallel pair.
    // Front: a taller section (about 3.2 cm across the lip) so the light reads on the dark lip at the fitted
    // view; Intake lit for two sections and dark for three; Trim's break spans six sections.
    const FRONT = { every: 5, lit: 3, segment: .016, ribbon: .016, ribbonEnds: .6, second: .006, bars: true, gap: 3, glow: frontGlow }
    const REAR = { every: 5, lit: 4, segment: .009, ribbon: .012, ribbonEnds: .55, second: .006, bars: false, gap: 0, glow }
    const lines = (parent: THREE.Group, path: THREE.Vector3[], secondPath?: THREE.Vector3[], look = REAR) => {
      if (path.length < 3) return
      const normals = path.map(() => new V(1, .6, 0))
      if (design.lighting === 'segments') {
        const segments: THREE.BufferGeometry[] = []
        // Front: two lit sections (about 8 cm) and three dark (about 12 cm), so each dash stands apart
        // at the fitted view; equal lit and dark spans still closed up into a line there.
        for (let i = 0; i < path.length - 2; i += look.every) {
          const band = path.slice(i, i + look.lit)
          segments.push(sweep(band, () => look.segment, {
            around: 6, squash: .55, normals: normals.slice(0, band.length),
          }))
        }
        attach(parent, 'Fender inlay segments', mergeGeometries(segments), look.glow.material)
        for (const geometry of segments) geometry.dispose()
        return
      }
      const ribbon = (run: THREE.Vector3[]) => sweep(run, u => look.ribbon * (look.ribbonEnds + (1 - look.ribbonEnds) * Math.sin(Math.PI * u)), {
        around: 6, squash: .55, normals: normals.slice(0, run.length),
      })
      if (design.lighting === 'twin' && look.bars) {
        // Two bars end to end from both ends of the lip, split by a dark break of 2 * gap sections (about
        // 24 cm) at the middle; each bar stays longer than the break.
        const middle = Math.floor(path.length / 2)
        const bars = [path.slice(0, middle - look.gap + 1), path.slice(middle + look.gap)].map(ribbon)
        attach(parent, 'Fender inlay bars', mergeGeometries(bars), look.glow.material)
        for (const geometry of bars) geometry.dispose()
        return
      }
      attach(parent, 'Fender inlay', ribbon(path), look.glow.material)
      if (design.lighting === 'twin') {
        const lower = secondPath && secondPath.length >= 3 ? secondPath : path.map(point => point.clone().add(new V(-.006, -.024, 0)))
        attach(parent, 'Lower fender inlay', sweep(lower, () => look.second, {
          around: 6, squash: .55, normals,
        }), innerGlow.material)
      }
    }

    for (const sign of [1, -1]) {
      const suffix = sign > 0 ? 'R' : 'L'
      const side = group(root, `venturi-side-${suffix}`)
      side.scale.x = sign

      const front = group(side, `front-fender-light-${suffix}`)
      lines(front, lip, undefined, FRONT)
      const aft = group(side, `rear-fender-root-${suffix}`)
      attach(aft, 'Upper fender shell', fenderSkin(fender, .055, 1, .028), materials.paint)
      attach(aft, 'Lower fender shell', fenderSkin(fender, -.052, .91, .021), materials.paint)
      // Two hollow-shell supports seat against the hull, leaving the outer slot open.
      for (const z of [.42, 1.07]) {
        const [w, , , y] = hull.at(z)
        attach(aft, 'Sleeve bearing', link(new V(w - .095, y + .015, z), new V(1.24, .35, z), .035), materials.frame)
      }
      const aftLine = Array.from({ length: 26 }, (_, i) => {
        const [z, x, y, width] = cr(fender, i / 25)
        return new V(x + width + .004, y + .057, z)
      })
      lines(aft, aftLine)

      const sliding = group(side, `rear-fender-stage-${suffix}`)
      attach(sliding, 'Sliding foil', fenderSkin(fender, 0, .76, .018), materials.titanium)
      for (const [z, y] of [[.42, .355], [1.07, .33]]) {
        // The rams are parallel to the slot travel. Their roots remain in the bearings.
        attach(sliding, 'Fender slider', link(new V(1.19 - design.slide, y, z - .045),
          new V(1.35, y, z), .015), materials.titanium)
      }
      const pivot = group(side, `stern-plane-pivot-${suffix}`)
      pivot.position.set(.186, hingeY, hingeZ)
      attach(pivot, 'Stern plane', plane([[.03, 0, -.17, .45, .13], [.33, .008, -.13, .50, .14],
        [.65, -.015, -.055, .405, .145], [.88, -.056, .05, .30, .15]]), materials.paint)
      const socket = group(side, `stern-plane-socket-${suffix}`)
      socket.position.copy(pivot.position)
      const collar = new THREE.CylinderGeometry(design.hingeRadius, design.hingeRadius, .104, 24)
      collar.translate(0, -.037, 0)
      attach(socket, 'Fixed circular bearing', collar, materials.titanium)
      const tip = group(pivot, `stern-tip-pivot-${suffix}`)
      tip.position.set(.867, -.052, .12)
      attach(tip, 'Downswept tip', plane([[0, 0, -.066, .24, .16], [.19, -.038, .025, .22, .15],
        [.34, -.092, .17, .12, .12]]), materials.accent)
      attach(tip, 'Tip hinge pin', link(new V(0, 0, -.056), new V(0, 0, .22), .022), materials.titanium)

      this.surface.push(front, aft, sliding, pivot, socket, tip)
      this.sides.push({ slide: sliding, hinge: pivot, tip, sign })
    }

    const base = group(root, 'venturi-stabilizer-root')
    base.position.set(0, hull.heightAt(0, .82) - .028, .55)
    const chord = design.stabilizerChord
    // Two rigid cheeks form a genuine pocket for the rising blade.
    for (const sign of [1, -1]) {
      attach(base, 'Stabilizer cheek', foil([[sign * .052, 0, 0, chord, .10],
        [sign * .052, .16, .10, chord - .15, .085], [sign * .043, .28, .17, chord - .27, .075]], 9, 12), materials.paint)
    }
    attach(base, 'Stabilizer heel', link(new V(-.055, .09, chord - .15), new V(.055, .09, chord - .15), .038), materials.titanium)
    this.stabilizer = group(base, 'venturi-stabilizer-stage')
    attach(this.stabilizer, 'Rising stabilizer blade', foil([[0, -.24, .125, chord - .31, .066],
      [0, .19, .16, chord - .34, .065], [0, .30, .27, chord - .46, .068]], 10, 12), materials.paint)
    this.surface.push(base, this.stabilizer)

    this.pose(0, 0)
  }

  pose(fold: number, helm: number): void {
    const slide = stage(fold, GUIDE_START, .84)
    const yaw = stage(fold, .30, .88)
    const wet = stage(fold, .55, 1)
    for (const side of this.sides) {
      side.slide.position.set(this.design.slide * slide, 0, .045 * slide)
      side.hinge.rotation.y = -this.design.sweep * yaw * DEG
      const trim = this.design.tipTrim * helm * side.sign * wet
      side.tip.rotation.z = -(this.design.tip * yaw + trim) * DEG
    }
    this.stabilizer.position.set(0, this.design.stabilizerTravel * wet, .08 * wet)
    for (const light of this.lights) light.level.value = .3 + .7 * wet
  }
}
