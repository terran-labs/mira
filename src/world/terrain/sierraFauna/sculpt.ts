import * as THREE from 'three/webgpu'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { useRoughEnvironment } from '../vegBlend'
import type { FaunaBatch } from './batch'

export type Paint = (p: THREE.Vector3, top: number, side: number, along: number) => THREE.Color
export type Ground = (x: number, z: number) => number
export interface Coat {
  mobile: boolean
  /** When set, every sculpted part joins this shared draw instead of becoming its own mesh. */
  batch?: FaunaBatch
  palette: ReturnType<typeof materials>
  random: () => number
}
interface LoftOptions {
  rings?: number
  steps?: number
  coat?: number
  grain?: number
  axis?: [number, number, number]
  direction?: number
}

export function scenery<T extends THREE.Material>(material: T, mobile: boolean): T {
  if (mobile) material.userData.leanFog = 'fx'
  applyCurve(material)
  return material
}

const V = THREE.Vector3
const tau = Math.PI * 2
export const sides = [-1, 1]
export const mix = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, THREE.MathUtils.clamp(t, 0, 1))
export const smooth = (x: number, a: number, b: number) => THREE.MathUtils.smoothstep(x, a, b)
export const color = (value: THREE.ColorRepresentation) => new THREE.Color(value)

export function randomStream(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

// Hair follows each loft's longitudinal coordinate. Mipmaps average out individual
// hairs at a distance, leaving the larger-scale coat pattern in the vertex colours.
export function materials(mobile: boolean) {
  const random = randomStream(38472)
  const size = 256
  const data = new Uint8Array(size * size * 4)
  const rows = new Float32Array(size * size)
  for (let i = 0; i < 19000; i++) {
    const x = random() * size
    const y = random() * size
    const sweep = random() * 3 - 1.5
    const length = 6 + Math.floor(random() * 33)
    const value = (random() - .5) * 118
    for (let j = 0; j < length; j++) {
      const row = Math.floor(y + sweep * j / length) & 255
      rows[row * size + ((x + j) & 255)] += value * Math.sin(Math.PI * j / length)
    }
  }
  for (let i = 0; i < rows.length; i++) {
    // Larger clumps survive mip filtering on the flank. Cooler guard hairs
    // break up the warm undercoat at portrait distance.
    const x = (i%size)*tau/size, y = Math.floor(i/size)*tau/size
    const tufts = Math.sin(6*x+14*y+Math.sin(7*y)*2)*Math.cos(3*x-7*y)
    const grey = Math.min(249, Math.max(45, Math.round(173 + rows[i] + 43*tufts + 23 * (random() - .5))))
    data[4*i] = grey
    data[4*i+1] = Math.min(255,grey*1.015)
    data[4*i+2] = Math.min(255,grey*1.055)
    data[4*i+3] = 255
  }
  const map = new THREE.DataTexture(data, size, size)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const fur = scenery(new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: .9, map,
    bumpMap: mobile ? null : map, bumpScale: .00043,
  }), mobile)
  useRoughEnvironment(fur)
  const polished = scenery(new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: .23 }), mobile)
  return { fur, polished, dispose() { map.dispose(); fur.dispose(); polished.dispose() } }
}

function section(a: number[], b: number[], c: number[], d: number[], t: number) {
  const point = []
  for (let k = 0; k < 5; k++) {
    const m = (c[k] - a[k]) / 2
    const n = (d[k] - b[k]) / 2
    const v = c[k] - b[k]
    point.push(b[k] + t * (m + t * (3*v - 2*m - n + t * (m + n - 2*v))))
  }
  return point
}

// A batch is one rigid part. Each loft uses a moving elliptical section with
// parallel transport, so a shoulder can flow into a foreleg without twisting.
export class Sculpt {
  readonly random: () => number
  readonly mobile: boolean
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly gain: number
  // Three versions of every part are sculpted side by side: the full one for close up, one
  // without tufts and with fewer rings for the middle distance, and a plain one of a few
  // rings for when the animal is too far off to tell the difference.
  private readonly builds = [new Build(), new Build(), new Build()]
  private b = this.builds[0]
  private readonly batch?: FaunaBatch
  private readonly glossy: boolean

  constructor(ctx: Coat, private readonly parent: THREE.Group, private readonly name: string, glossy = false) {
    this.random = ctx.random
    this.mobile = ctx.mobile
    this.material = glossy ? ctx.palette.polished : ctx.palette.fur
    this.gain = glossy ? 1 : 1.34
    this.batch = ctx.batch
    this.glossy = glossy
  }

  private vertex(p: THREE.Vector3, shade: THREE.Color, u: number, v: number) {
    this.b.positions.push(p.x, p.y, p.z)
    this.b.colors.push(shade.r * this.gain, shade.g * this.gain, shade.b * this.gain)
    this.b.uv.push(u, v)
  }

  // Section entries are [x, y, z, height radius, width radius]. Local +X is forward.
  loft(points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions = {}) {
    this.loftAt(0, points, paint, options)
    if (this.batch) { this.loftAt(1, points, paint, options); this.loftAt(2, points, paint, options) }
    this.b = this.builds[0]
  }

  private loftAt(level: number, points: number[][], paint: THREE.ColorRepresentation | Paint, { rings = 12, steps = 2, coat: fur = 0, grain = 1, axis, direction = -1 }: LoftOptions) {
    const mid = level === 1, far = level === 2
    this.b = this.builds[level]
    // From a distance whiskers, lashes and toes are below a pixel: leave them out.
    const widest = Math.max(...points.map(p => Math.max(p[3], p[4] ?? p[3])))
    if ((far && widest < .011) || (mid && widest < .0035)) return
    const count = far ? Math.max(4, Math.round(rings * .34)) : mid ? Math.max(5, Math.round(rings * .6))
      : this.mobile ? Math.max(5, Math.round(rings * .7)) : rings
    const subdivisions = far ? 1 : mid ? Math.max(1, Math.floor(steps * .5)) : this.mobile ? Math.max(1, Math.floor(steps * .68)) : steps
    const coat = level ? 0 : fur
    let profile = points.map(([x,y,z,h,w=h]) => [x,y,z,h,w])
    if (far && profile.length > 5) profile = profile.filter((_, i) => i % 2 === 0 || i === profile.length - 1)
    const rows = []
    for (let j = 0; j < profile.length - 1; j++) {
      const a = profile[j-1] ?? profile[j]
      const b = profile[j], c = profile[j+1], d = profile[j+2] ?? c
      for (let k = 0; k < subdivisions; k++) rows.push(section(a,b,c,d,k / subdivisions))
    }
    const lastSection = profile.at(-1)
    if (!lastSection || !rows.length) throw new Error('A wildlife loft needs at least two sections')
    rows.push(lastSection)
    const centers = rows.map(row => new V().fromArray(row))
    const shadeAt: Paint = typeof paint === 'function' ? paint : solid(paint)
    const first = this.b.positions.length / 3
    let previousRing = first
    let side = axis ? new V(...axis) : new V(0,0,1)
    let travel = 0
    const loopSize = Math.max(.025, ...rows.map(row => (row[3] + row[4]) * Math.PI))
    const wraps = Math.max(1, Math.round(loopSize * grain * 4))
    for (let i = 0; i < rows.length; i++) {
      const center = centers[i]
      const prev = centers[i-1] ?? center, next = centers[i+1] ?? center
      const tangent = next.clone().sub(prev).normalize()
      if (Math.abs(side.dot(tangent)) > .995) side.set(0,1,0)
      const up = new V().crossVectors(side, tangent).normalize()
      side = new V().crossVectors(tangent, up).normalize()
      travel += center.distanceTo(prev)
      const rh = Math.max(.00005, rows[i][3]), rw = Math.max(.00005, rows[i][4])
      const start = this.b.positions.length / 3
      this.b.seams.push([start,start+count])
      for (let k = 0; k <= count; k++) {
        const angle = tau * k / count
        const top = Math.cos(angle), flank = Math.sin(angle)
        const p = center.clone().addScaledVector(up, rh * top).addScaledVector(side, rw * flank)
        const shade = shadeAt(p, top, flank, i / (rows.length-1))
        const u = travel * grain * 3, v = k * wraps / count
        this.vertex(p, shade, u, v)
        if (i && k) {
          const end = start + k
          const base = previousRing + k - 1
          this.b.indices.push(base,base+1,end, base,end,end-1)
        }
      }
      previousRing = start
      if (coat && i && i < rows.length - 1) {
        const amount = (this.mobile ? .12 : 1) * count * 2.6
        for (let k = 0; k < amount; k++) {
          const t = this.random() * tau
          const top = Math.cos(t), flank = Math.sin(t)
          const n = up.clone().multiplyScalar(top / rh).addScaledVector(side, flank / rw).normalize()
          const across = new V().crossVectors(n, tangent).normalize()
          const length = coat * (.35 + this.random() * .9)
          const w = length * (.065 + .09 * this.random())
          const p = center.clone().addScaledVector(up, top * rh).addScaledVector(side, flank * rw)
          p.addScaledVector(tangent, (this.random() - .5) * Math.min(length, next.distanceTo(prev) * .55))
          const shade = (shadeAt(p, top, flank, i / (rows.length-1))).clone()
          shade.multiplyScalar(.54 + this.random() * 1.08)
          const idx = this.b.positions.length / 3
          this.b.fringe.push([idx,n])
          const tip = p.clone().addScaledVector(n, length * .38).addScaledVector(tangent, direction * length)
          tip.y -= length * .24
          p.addScaledVector(n, -.14 * length)
          this.vertex(p.clone().addScaledVector(across, -w), shade, .2, .3)
          this.vertex(p.clone().addScaledVector(across, w), shade, .2, .3)
          this.vertex(tip, shade, .28, .3)
          // Back-facing tufts are naturally culled by the solid coat material.
          if (direction > 0) this.b.indices.push(idx, idx+2, idx+1)
          else this.b.indices.push(idx, idx+1, idx+2)
        }
      }
    }
    const last = this.b.positions.length / 3 - count - 1
    for (let i = 1; i < count - 1; i++) {
      this.b.indices.push(first, first+i+1, first+i, last, last+i, last+i+1)
    }
  }

  oval(at: number[], radii: number[], shade: THREE.ColorRepresentation, tilt = 0, detail = 10) {
    const [x,y,z] = at, [length,h,w] = radii
    const rows = []
    const slices = Math.max(4, Math.round(detail * (this.mobile ? .45 : .65)))
    for (let i = 0; i <= slices; i++) {
      const a = Math.PI * i / slices
      const dx = -Math.cos(a) * length
      rows.push([x+dx*Math.cos(tilt), y+dx*Math.sin(tilt), z, h*Math.sin(a), w*Math.sin(a)])
    }
    this.loft(rows, shade, { steps:1, rings:detail })
  }

  tube(points: number[][], shade: THREE.ColorRepresentation | Paint, rings = 7, steps = 2) {
    this.loft(points, shade, { rings, steps })
  }

  private geometry(build: Build): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(build.positions, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(build.colors, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(build.uv, 2))
    geometry.setIndex(build.indices)
    geometry.computeVertexNormals()
    const normals = geometry.attributes.normal
    const a = new V(), b = new V()
    for (const [left,right] of build.seams) {
      a.fromBufferAttribute(normals, left).add(b.fromBufferAttribute(normals, right)).normalize()
      normals.setXYZ(left,a.x,a.y,a.z)
      normals.setXYZ(right,a.x,a.y,a.z)
    }
    for (const [idx,n] of build.fringe) {
      for (let k = idx; k < idx+3; k++) normals.setXYZ(k,n.x,n.y,n.z)
    }
    return geometry
  }

  /**
   * Close the part. With a batch it becomes one entry in the shared draw and what comes back
   * is the node that carries it: move, turn, scale or hide that node as you would the mesh.
   */
  finish(animated = false): THREE.Object3D {
    if (this.batch) {
      const anchor = new THREE.Object3D()
      anchor.name = this.name
      this.parent.add(anchor)
      this.batch.add(anchor, this.glossy, this.builds.map(build => build.indices.length ? this.geometry(build) : undefined))
      return anchor
    }
    const mesh = new THREE.Mesh(this.geometry(this.builds[0]), this.material)
    mesh.name = this.name
    mesh.castShadow = mesh.receiveShadow = !this.mobile
    if (!animated) freezeMatrix(mesh)
    this.parent.add(mesh)
    return mesh
  }
}

class Build {
  readonly positions: number[] = []
  readonly colors: number[] = []
  readonly uv: number[] = []
  readonly indices: number[] = []
  readonly seams: [number, number][] = []
  readonly fringe: [number, THREE.Vector3][] = []
}

function solid(value: THREE.ColorRepresentation): Paint {
  const tint = color(value)
  return () => tint
}

export function joint(parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0) {
  const group = new THREE.Group()
  group.name = name
  group.position.set(x,y,z)
  parent.add(group)
  return group
}
