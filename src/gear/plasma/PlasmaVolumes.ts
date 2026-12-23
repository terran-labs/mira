/**
 * The gear's plasma as volumes (issue 825). One instanced draw holds every bolt in flight, every
 * bloom at a muzzle and every burst where a shot lands, so nothing is a cylinder, a sphere or a
 * card. Each instance is a segment with a radius; the quad only bounds it. The fragment follows its
 * own view ray to the nearest point of the segment and lights that:
 *
 *   bolt    a hot thread down the middle of a torn sheath, thinning to loose wisps at the tail;
 *   burst   a ball of gas read at three depths along the ray, that breaks up as it cools.
 *
 * Seen end on, a bolt is a small round glow, as a real one would be, with no lid and no hole. It is
 * laid over the frame as light with cover (premultiplied), so its colour holds over snow.
 *
 * Soft against the world where the frame's depth may be read (fx/softDepth.ts), and everywhere by
 * the height of the ground under it, which each instance carries. No texture is read but that depth.
 * Times are the caller's, so a paused game holds still.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraFar, cameraNear, cameraPosition, cross, dot, float, inverseSqrt, max, mix, normalize,
  perspectiveDepthToViewZ, positionGeometry, positionView, positionWorld, smoothstep, uniform, varying, vec3, vec4,
} from 'three/tsl'
import type { Game } from '../../core/Game'
import { midPassCopyAllowed, midPassCopyNode } from '../../core/midPassCopy'
import { createSoftDepthTexture, softParticlesActiveNode } from '../../fx/softDepth'
import { fastFractal3 } from '../../vehicles/effects/fastFractal'
import { fastNoise3 } from '../../core/shaderF16'
import { applyFireBlend } from '../../vehicles/effects/sprites'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { warmGear } from '../warm'
import { plasmaBody, plasmaGlow, plasmaWisps } from './params'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** Volumes drawn at once: every shot in flight (96, Lasers.ts), and the blooms and bursts round them. */
export const PLASMA_CAPACITY = 160
/** Floats an instance: tail and radius, head and kind, colour and strength, then seed, time, wear and floor. */
const STRIDE = 16
/** No ground under it: the floor is out of reach. */
export const NO_FLOOR = -1e5
/** The quad reaches this many radii out: past it both looks are under a thousandth. */
const PAD = 1.15

export interface PlasmaVolume {
  /** Tail and head of a bolt; the same point twice, or nearly, for a burst. World, unbent. */
  a: THREE.Vector3
  b: THREE.Vector3
  radius: number
  /** 0 a bolt, 1 a burst. */
  kind: 0 | 1
  /** Linear, bright: the gear's own colour. */
  color: THREE.Color
  /** Brightness, before the shared glow setting. */
  strength: number
  seed: number
  /** Seconds this plasma has been alive: its churn. */
  time: number
  /** 0 whole, 1 gone: how far it has broken up. */
  wear: number
  /** Height of the ground under it (NO_FLOOR for none), which it fades into. */
  floor: number
}

export class PlasmaVolumes {
  readonly mesh: THREE.Mesh
  readonly beyond: THREE.Mesh
  private readonly geometry: THREE.InstancedBufferGeometry
  private readonly records: THREE.InstancedInterleavedBuffer
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly detachHalf: () => void
  private readonly unwarm: () => void
  private count = 0

  constructor(private readonly game: Game) {
    const plane = new THREE.PlaneGeometry(2, 2)
    this.geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    this.geometry.deleteAttribute('normal')
    this.geometry.deleteAttribute('uv')
    this.records = new THREE.InstancedInterleavedBuffer(new Float32Array(PLASMA_CAPACITY * STRIDE), STRIDE).setUsage(THREE.StreamDrawUsage)
    const names = ['plasmaTail', 'plasmaHead', 'plasmaTint', 'plasmaLife']
    for (let i = 0; i < names.length; i++) this.geometry.setAttribute(names[i], new THREE.InterleavedBufferAttribute(this.records, 4, i * 4))
    this.geometry.instanceCount = 0
    this.material = plasmaMaterial()
    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.name = 'gear plasma'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 4
    this.mesh.visible = false
    this.beyond = new THREE.Mesh(this.geometry, this.material)
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 4, undefined, { read: out => this.heights(out) })
    game.scene.add(this.mesh)
    this.unwarm = warmGear(game, [], undefined, () => [this.mesh])
  }

  /** Start this frame's list. */
  begin(): void { this.count = 0 }

  add(v: PlasmaVolume): void {
    if (this.count >= PLASMA_CAPACITY || !(v.strength > 0) || !(v.radius > 0) || !(v.wear < 1)) return
    const o = this.count * STRIDE, d = this.records.array as Float32Array
    d[o] = v.a.x; d[o + 1] = v.a.y; d[o + 2] = v.a.z; d[o + 3] = v.radius
    d[o + 4] = v.b.x; d[o + 5] = v.b.y; d[o + 6] = v.b.z; d[o + 7] = v.kind
    d[o + 8] = v.color.r; d[o + 9] = v.color.g; d[o + 10] = v.color.b; d[o + 11] = v.strength
    d[o + 12] = v.seed; d[o + 13] = v.time; d[o + 14] = Math.max(0, v.wear); d[o + 15] = v.floor
    // One bad number would spread through the bloom to the whole picture.
    for (let i = o; i < o + STRIDE; i++) if (!Number.isFinite(d[i])) return
    this.count++
  }

  /** Hand the list to the GPU. */
  end(): void {
    const live = this.count > 0
    this.mesh.visible = live
    this.geometry.instanceCount = this.count
    if (!live) return
    this.records.clearUpdateRanges()
    this.records.addUpdateRange(0, this.count * STRIDE)
    this.records.needsUpdate = true
  }

  get drawn(): number { return this.count }

  private heights(out: { min: number; max: number; empty: boolean }): boolean {
    out.empty = this.count === 0
    out.min = Infinity; out.max = -Infinity
    const d = this.records.array as Float32Array
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE, r = d[o + 3]
      out.min = Math.min(out.min, d[o + 1] - r, d[o + 5] - r)
      out.max = Math.max(out.max, d[o + 1] + r, d[o + 5] + r)
    }
    return true
  }

  dispose(): void {
    this.unwarm()
    this.detachHalf()
    this.game.scene.remove(this.mesh)
    this.geometry.dispose()
    this.material.dispose()
  }
}

/** `tint` on its way to white heat by `k`. Red and amber get there through orange and yellow, as hot things do, not through pink. */
export function whiteHot(tint: N, k: number): N {
  const peak = max(max(tint.x, tint.y), tint.z).toVar()
  const red = tint.x.sub(max(tint.y, tint.z)).div(max(peak, 1e-4)).clamp(0, 1)
  return mix(tint, mix(vec3(1), vec3(1, 0.74, 0.36), red).mul(peak), k)
}

/**
 * A quad that bounds a segment with a radius from any side. Each end is a disc facing the camera;
 * the quad runs from the far edge of one to the far edge of the other, along the segment as it lies
 * on screen. End on, the nearer disc hides the farther, so the farther is widened to cover it.
 */
export function boundSegment(tail: N, head: N, radius: N): THREE.Node<'vec3'> {
  return Fn(() => {
    const isHead = positionGeometry.y.greaterThan(0).toVar()
    const here = isHead.select(head, tail).toVar(), there = isHead.select(tail, head).toVar()
    const toHere = here.sub(cameraPosition).toVar(), toThere = there.sub(cameraPosition).toVar()
    const dHere = max(toHere.length(), 0.05).toVar(), dThere = max(toThere.length(), 0.05).toVar()
    const view = toHere.div(dHere).toVar()
    const axis = head.sub(tail).toVar()
    const flat = axis.sub(view.mul(dot(axis, view))).toVar()
    const flatLen2 = dot(flat, flat).toVar()
    // Any direction across the view will do when the segment points straight at the camera.
    const spare = cross(view, vec3(0.13, 0.97, 0.21))
    const up = normalize(flatLen2.greaterThan(1e-6).select(flat, spare)).toVar()
    const side = cross(up, view).toVar()
    const endOn = float(1).sub(smoothstep(0.02, 0.35, flatLen2.div(max(dot(axis, axis), 1e-6)))).toVar()
    const reach = radius.mul(PAD).mul(mix(float(1), max(float(1), dHere.div(dThere)), endOn)).toVar()
    return here.add(side.mul(positionGeometry.x.mul(reach))).add(up.mul(positionGeometry.y.mul(reach)))
  })()
}

/** The distance along a fragment's view ray to the solid world behind it, metres (far away where depth may not be read). */
export function sceneAlongRay(depthTex: N, toFragment: N): THREE.Node<'float'> {
  if (!depthTex) return float(1e6)
  return Fn(() => {
    const out = float(1e6).toVar()
    If(midPassCopyNode.greaterThan(0.5).and(softParticlesActiveNode().greaterThan(0.5)), () => {
      const z = perspectiveDepthToViewZ(depthTex.x, cameraNear, cameraFar) as N
      out.assign(z.div(positionView.z.min(-1e-3)).mul(toFragment.length()))
    })
    return out
  })()
}

function plasmaMaterial(): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ name: 'gear plasma', transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true })
  applyFireBlend(m)
  m.fog = false
  const tailR: N = attribute('plasmaTail', 'vec4'), headK: N = attribute('plasmaHead', 'vec4')
  m.positionNode = boundSegment(tailR.xyz, headK.xyz, tailR.w)
  const vTail: N = varying(tailR), vHead: N = varying(headK), vTint: N = varying(attribute('plasmaTint', 'vec4')), vLife: N = varying(attribute('plasmaLife', 'vec4'))
  const glow = uniform(1).onRenderUpdate(() => plasmaGlow.value), wisps = uniform(0.6).onRenderUpdate(() => plasmaWisps.value), body = uniform(0.5).onRenderUpdate(() => plasmaBody.value)
  const depthTex = midPassCopyAllowed() ? createSoftDepthTexture() : undefined

  const look: N = Fn(() => {
    const out = vec4(0).toVar()
    const R = vTail.w.toVar(), tail = vTail.xyz.toVar(), seed = vLife.x, time = vLife.y, wear = vLife.z
    const toFragment = positionWorld.sub(cameraPosition).toVar()
    const ray = normalize(toFragment).toVar()
    const ba = vHead.xyz.sub(tail).toVar()
    const e = max(dot(ba, ba), 1e-6).toVar()
    const r = cameraPosition.sub(tail).toVar()
    const b = dot(ray, ba).toVar(), c = dot(ray, r).toVar(), f = dot(ba, r).toVar()
    // Nearest approach of this ray to the segment: u along it (0 tail, 1 head), t along the ray.
    const u = f.sub(b.mul(c)).div(max(e.sub(b.mul(b)), e.mul(1e-4))).clamp(0, 1).toVar()
    const t = max(u.mul(b).sub(c), 0).toVar()
    const near = cameraPosition.add(ray.mul(t)).toVar()
    const off = near.sub(tail.add(ba.mul(u))).toVar()
    const d = off.length().div(R).toVar()
    If(d.lessThan(1), () => {
      const strength = vTint.w.mul(glow).toVar()
      // Two parts of light: `hot` is nearly white, `gas` the gear's own colour. `cover` hides.
      const hot = float(0).toVar(), gas = float(0).toVar(), cover = float(0).toVar()
      const rim = float(1).sub(d.mul(d)).toVar()
      If(vHead.w.lessThan(0.5), () => {
        const len = e.sqrt().toVar()
        const along = u.mul(len).toVar()
        // The sheath is full just behind the head and thins toward the tail.
        const shape = u.pow(0.55).mul(float(1).sub(smoothstep(0.94, 1, u).mul(0.35))).toVar()
        const q = d.div(max(shape, 0.08)).toVar()
        // Gas streaming back off the head, slower than the bolt, twisting as it goes.
        const flow = vec3(off.div(R).mul(1.7).add(vec3(seed.mul(17), seed.mul(7), 0))).add(ba.div(len).mul(along.div(R).mul(0.33).add(time.mul(9)))).toVar()
        const n = fastFractal3(flow, 2, 2.3, 0.55).toVar()
        const strands = float(1).sub(n.abs().mul(2.4)).clamp(0, 1).toVar()
        const torn = mix(float(1), strands.mul(1.5).add(n.mul(0.6)), wisps).max(0).toVar()
        // The tail comes apart first: what is left there is only its brightest strands.
        const loose = float(1).sub(u).mul(1.15).sub(0.2).clamp(0, 1).mul(wisps.mul(0.8).add(0.2)).toVar()
        const kept = smoothstep(loose.mul(0.8), loose.mul(0.8).add(0.5), strands.add(rim.mul(0.35)).add(float(1).sub(loose).mul(0.4))).toVar()
        // Looking down its length there is more of it to see through, up to a point.
        const sin2 = float(1).sub(b.mul(b).div(e)).clamp(0, 1)
        const deep = inverseSqrt(sin2.mul(0.75).add(0.25)).toVar()
        const thread = q.mul(q).mul(-13).exp().mul(smoothstep(0.12, 0.7, u)).toVar()
        const sheath = q.mul(q).mul(-2.6).exp().mul(rim).toVar()
        hot.assign(thread.mul(n.mul(0.35).add(1)).mul(deep).mul(1.5))
        gas.assign(sheath.mul(torn).mul(kept).mul(deep).mul(mix(float(0.35), float(1), u)))
        cover.assign(thread.add(gas.mul(0.8)))
      }).Else(() => {
        // A ball of gas, read where the ray enters it, at its middle and where it leaves.
        const half = rim.max(0).sqrt().toVar()
        const churn = vec3(seed.mul(31), time.mul(1.4).negate(), seed.mul(13)).toVar()
        const swell = float(1.55).sub(wear.mul(0.35)).toVar()
        const at = off.div(R).toVar()
        const read = (k: number, octaves: number): N => {
          const p = at.add(ray.mul(half.mul(k))).toVar()
          const inside = float(1).sub(dot(p, p)).max(0).toVar()
          const g = (octaves > 1 ? fastFractal3(p.mul(swell).add(churn), octaves, 2.2, 0.55) : fastNoise3(p.mul(swell).add(churn))).toVar()
          // Holes open from the outside in as it wears.
          const edge = wear.mul(1.25).sub(0.18)
          const gasAt = smoothstep(edge, edge.add(0.5), inside.mul(0.8).add(g.mul(wisps.mul(0.95).add(0.1)))).mul(inside)
          // The bright threads run where a finer noise, dragged about by the first, crosses zero.
          const fine = fastNoise3(p.mul(swell.mul(1.9)).sub(churn).add(g.mul(0.9)))
          const vein = float(1).sub(fine.abs().mul(2.4)).clamp(0, 1).toVar()
          return gasAt.mul(vein.mul(vein).mul(wisps.mul(2.6)).add(0.42))
        }
        const front = read(-0.62, 1).toVar(), middle = read(0, 2).toVar(), back = read(0.62, 1).toVar()
        const gasSum = front.mul(0.8).add(middle).add(back.mul(0.6)).mul(0.42).mul(half).toVar()
        const cool = float(1).sub(wear).toVar()
        const heat = d.mul(d).mul(-9).exp().mul(cool.mul(cool).mul(cool)).toVar()
        hot.assign(heat.mul(middle.mul(0.7).add(0.3)).mul(1.3))
        gas.assign(gasSum.mul(cool.mul(cool.mul(0.75).add(0.25))))
        cover.assign(gasSum.mul(cool).add(heat))
      })
      // Sinking softly into the ground, the bodywork, the water's far side.
      const depthSoft = smoothstep(0, 1, sceneAlongRay(depthTex, toFragment).sub(t).div(R.mul(0.9).add(0.08)).add(0.25))
      const floorSoft = smoothstep(-0.2, 0.55, near.y.sub(vLife.w).div(R))
      const lens = smoothstep(0.15, 0.9, t)
      const seen = depthSoft.mul(floorSoft).mul(lens).mul(waterHalfWeight(near, 'auto')).toVar()
      const tint = vTint.xyz.toVar()
      // Hot plasma is pale but never pure white: over half of it stays the gear's colour.
      const pale = whiteHot(tint, 0.42)
      const light: N = pale.mul(hot).add(tint.mul(gas)).mul(strength).mul(seen).mul(hotExposureNode())
      out.assign(vec4(light, cover.mul(body).mul(strength.min(1)).mul(seen).clamp(0, 0.92)))
    })
    return out
  })().toVar()
  m.colorNode = look.xyz
  m.opacityNode = look.w
  return m
}

