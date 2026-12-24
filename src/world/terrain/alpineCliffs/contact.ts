import * as THREE from 'three/webgpu'
import { Fn, attribute, float, storage, vec2, vec4 } from 'three/tsl'
import { cachedShade, sampleCavity } from '../cavity'
import { wideSkyRound } from '../../weather/skyReach'
import type { GroundNode } from '../material'
import type { HeightSampler } from '../sampler'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import { MAX_PIECES } from './bands'
import { CONTACT_STRIDE } from './buttress'

/** Bake the terrain under the unmorphed shell. A coarse vertex shares its
 * fine sample. Store height, not blend weight, so a tall triangle crossing
 * the ground still reaches full terrain shading exactly at the cut. */
export function bakeContacts(sampler: HeightSampler, sites: TerrainOutcropping[], shell: THREE.BufferGeometry,
  target: Float32Array, variantShell?: THREE.BufferGeometry): void {
  const { data } = sampler
  const field = cachedShade(data)
  const ao = { ...field, cavity: field.ao }
  const d = data.cell
  const wallPos = shell.getAttribute('position')
  // A knob (#1033) has the wall's vertex order and its own positions.
  const knobPos = variantShell?.getAttribute('position') ?? wallPos
  const h = (x: number, z: number) => sampler.heightAt(x, z)
  for (let i = 0; i < sites.length; i++) {
    const it = sites[i]
    const c = Math.cos(it.yaw), s = Math.sin(it.yaw)
    const start = i * CONTACT_STRIDE
    const pos = it.variant ? knobPos : wallPos
    // WebGL has no storage buffers. Keep a local tangent plane as a fallback.
    const gx = (h(it.x + d, it.z) - h(it.x - d, it.z)) / (2 * d)
    const gz = (h(it.x, it.z + d) - h(it.x, it.z - d)) / (2 * d)
    it.ground = new THREE.Vector4(start, gx, gz, h(it.x, it.z) - gx * it.x - gz * it.z)
    for (let j = 0; j < pos.count; j++) {
      const u = pos.getX(j) * it.sx, v = pos.getZ(j) * it.sz
      const x = it.x + c * u + s * v, z = it.z - s * u + c * v
      const k = (start + j) * 4
      target[k] = h(x, z)
      target[k + 1] = (h(x + d, z) - h(x - d, z)) / (2 * d)
      target[k + 2] = (h(x, z + d) - h(x, z - d)) / (2 * d)
      target[k + 3] = sampleCavity(ao, data.size, d, x, z)
    }
  }
}

/** Fine enough that no step shows, coarse enough that a 32 bit float keeps the shade beside it to 1 in 4000. */
const SHARE_STEPS = 1023
/**
 * The shade, and above it in whole steps of 2 how much of the wider sky is gone. With none gone it is the plain shade, so
 * a table with no shares in it reads the same through either of granite.ts's shaders.
 */
export const packFoot = (shade: number, share: number): number => shade + 2 * Math.round((1 - share) * SHARE_STEPS)

/**
 * Only the baked shade of `bakeContacts`, when that alone has changed (weather/skyReach.ts): no height is worked out
 * again. Baked to one side, a piece a step; the returned commit puts it into `target`. With `faces` each point also
 * carries the share of the wider sky it keeps itself, at its own height.
 */
export function* bakeContactShade(sampler: HeightSampler, sites: readonly TerrainOutcropping[], shell: THREE.BufferGeometry, target: Float32Array, variantShell?: THREE.BufferGeometry, faces = false): Generator<void, () => void> {
  const { data } = sampler, field = cachedShade(data), ao = { ...field, cavity: field.ao }, knobShell = variantShell ?? shell
  const wallPos = shell.getAttribute('position'), knobPos = knobShell.getAttribute('position'), wallRock = shell.getAttribute('cliffCavity'), knobRock = knobShell.getAttribute('cliffCavity')
  const shade = new Float32Array(sites.length * CONTACT_STRIDE), box = new THREE.Box3(), at = Array.from({ length: Math.max(wallPos.count, knobPos.count) }, () => new THREE.Vector3())
  for (let i = 0; i < sites.length; i++) {
    const it = sites[i], c = Math.cos(it.yaw), s = Math.sin(it.yaw), start = i * CONTACT_STRIDE, pos = it.variant ? knobPos : wallPos, rock = it.variant ? knobRock : wallRock
    box.makeEmpty()
    for (let j = 0; j < pos.count; j++) {
      const u = pos.getX(j) * it.sx, v = pos.getZ(j) * it.sz
      box.expandByPoint(at[j].set(it.x + c * u + s * v, it.y + pos.getY(j) * it.sy + rock.getY(j) * (it.dipCorrection ?? 0), it.z - s * u + c * v))
    }
    const sky = faces ? wideSkyRound(data, box) : null
    for (let j = 0; j < pos.count; j++) {
      const { x, y, z } = at[j], own = sampleCavity(ao, data.size, data.cell, x, z)
      shade[start + j] = sky ? packFoot(own, sky(x, y, z)) : own
    }
    yield
  }
  return () => { for (let k = 0; k < shade.length; k++) target[k * 4 + 3] = shade[k] }
}

/** Runs a sliced bake to its end in one go. */
function atOnce<T>(job: Generator<void, T>): T {
  for (;;) { const step = job.next(); if (step.done) return step.value }
}

/** One read per vertex, independent of camera culling, tile copies and instance order. */
export function contactTable(p: GroundNode) {
  const buffer = new THREE.StorageBufferAttribute(MAX_PIECES * CONTACT_STRIDE, 4)
  const table = storage(buffer, 'vec4', buffer.count).toReadOnly()
  const sample = Fn((_: unknown[], builder: GroundNode) => {
    const ground = attribute('cliffGround', 'vec4')
    if (builder.isAvailable('storageBuffer')) {
      return table.element(ground.x.add(attribute('cliffCavity', 'vec3').z).toUint())
    }
    return vec4(p.xz.dot(ground.yz).add(ground.w), ground.yz, float(1))
  })().toVarying('vCliffGround')
  /** The shade (x) and the wider sky's share (y), taken apart at the vertex: one number holding both cannot be interpolated. */
  const lit = (): GroundNode => Fn((_: unknown[], builder: GroundNode) => {
    // No table on WebGL, so no shade on its cliffs either way.
    if (!builder.isAvailable('storageBuffer')) return vec2(1, 1)
    const both = table.element(attribute('cliffGround', 'vec4').x.add(attribute('cliffCavity', 'vec3').z).toUint()).w.toVar()
    const gone = both.mul(0.5).floor().toVar()
    return vec2(both.sub(gone.mul(2)), float(1).sub(gone.div(SHARE_STEPS)))
  })().toVarying('vCliffLit')
  /** Whether the shader in force can take the shares apart. Never write them for one that cannot: it would read them as light. */
  let faces = false
  const array = buffer.array as Float32Array
  return {
    sample, lit,
    setFaces(on: boolean) { faces = on },
    bake(sampler: HeightSampler, sites: TerrainOutcropping[], shell: THREE.BufferGeometry, variantShell?: THREE.BufferGeometry) {
      bakeContacts(sampler, sites, shell, array, variantShell)
      if (faces) atOnce(bakeContactShade(sampler, sites, shell, array, variantShell, true))()
      buffer.needsUpdate = true
    },
    *bakeShade(sampler: HeightSampler, sites: readonly TerrainOutcropping[], shell: THREE.BufferGeometry, variantShell?: THREE.BufferGeometry): Generator<void, () => void> {
      const put = yield* bakeContactShade(sampler, sites, shell, array, variantShell, faces)
      return () => { put(); buffer.needsUpdate = true }
    },
  }
}
