import * as THREE from 'three/webgpu'
import { Fn, attribute, float, storage, vec4 } from 'three/tsl'
import { drain, type SliceStep } from '../../../core/sliced'
import { cachedCavitySteps, cachedShade, sampleCavity } from '../cavity'
import type { GroundNode } from '../material'
import type { HeightSampler } from '../sampler'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import { MAX_PIECES } from './bands'
import { CONTACT_STRIDE } from './buttress'

/** Sites baked in one step of a brush stroke: a phone does about one a millisecond. */
const REBAKE_STEP = 8

/** Bake the terrain under the unmorphed shell. A coarse vertex shares its
 * fine sample. Store height, not blend weight, so a tall triangle crossing
 * the ground still reaches full terrain shading exactly at the cut. The first
 * site is written at `target`'s place `first`, and the rest follow it. */
export function bakeContacts(sampler: HeightSampler, sites: TerrainOutcropping[], shell: THREE.BufferGeometry,
  target: Float32Array, variantShell?: THREE.BufferGeometry, first = 0): void {
  drain(contactSteps(sampler, sites, shell, target, variantShell, first))
}

function* contactSteps(sampler: HeightSampler, sites: TerrainOutcropping[], shell: THREE.BufferGeometry,
  target: Float32Array, variantShell?: THREE.BufferGeometry, first = 0): Generator<SliceStep, void> {
  const { data } = sampler
  yield* cachedCavitySteps(data)
  yield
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
    const start = (first + i) * CONTACT_STRIDE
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
    if ((i & 15) === 15) yield
  }
}

/**
 * Only the baked shade of `bakeContacts`, when that alone has changed (weather/skyReach.ts): no height is worked out
 * again. Baked to one side, a piece a step; the returned commit puts it into `target`, each at the place that is its own
 * there: after a brush stroke the pieces no longer lie in the table in the order they are listed.
 */
export function* bakeContactShade(sampler: HeightSampler, sites: readonly TerrainOutcropping[], shell: THREE.BufferGeometry, target: Float32Array, variantShell?: THREE.BufferGeometry): Generator<void, () => void> {
  const { data } = sampler, field = cachedShade(data), ao = { ...field, cavity: field.ao }
  const wallPos = shell.getAttribute('position'), knobPos = variantShell?.getAttribute('position') ?? wallPos
  const shade = new Float32Array(sites.length * CONTACT_STRIDE)
  for (let i = 0; i < sites.length; i++) {
    const it = sites[i], c = Math.cos(it.yaw), s = Math.sin(it.yaw), start = i * CONTACT_STRIDE, pos = it.variant ? knobPos : wallPos
    for (let j = 0; j < pos.count; j++) {
      const u = pos.getX(j) * it.sx, v = pos.getZ(j) * it.sz
      shade[start + j] = sampleCavity(ao, data.size, data.cell, it.x + c * u + s * v, it.z - s * u + c * v)
    }
    yield
  }
  return () => {
    for (let i = 0; i < sites.length; i++) {
      const from = i * CONTACT_STRIDE, to = sites[i].ground?.x ?? from
      for (let j = 0; j < CONTACT_STRIDE; j++) target[(to + j) * 4 + 3] = shade[from + j]
    }
  }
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
  return {
    sample,
    *bake(sampler: HeightSampler, sites: TerrainOutcropping[], shell: THREE.BufferGeometry, variantShell?: THREE.BufferGeometry): Generator<SliceStep, void> {
      yield* contactSteps(sampler, sites, shell, buffer.array as Float32Array, variantShell)
      // Named as a range: a stroke before the cliffs next draw adds its own, and both are owed.
      buffer.addUpdateRange(0, buffer.array.length)
      buffer.needsUpdate = true
    },
    /**
     * After a brush stroke (#542): a site that has its ground keeps it, and its place in the table. The
     * others are baked a few a step to one side, then all written at once, so a stroke that overtakes this
     * one finds the table as it was.
     */
    *rebake(sampler: HeightSampler, sites: TerrainOutcropping[], shell: THREE.BufferGeometry, variantShell?: THREE.BufferGeometry): Generator<undefined> {
      const owed = sites.filter(it => !it.ground), row = CONTACT_STRIDE * 4
      const baked = new Float32Array(owed.length * row)
      for (let i = 0; i < owed.length; i++) {
        if (i && i % REBAKE_STEP === 0) yield
        bakeContacts(sampler, [owed[i]], shell, baked, variantShell, i)
      }
      const taken = new Set(sites.filter(it => !owed.includes(it)).map(it => it.ground!.x / CONTACT_STRIDE))
      let place = 0
      for (let i = 0; i < owed.length; i++) {
        while (taken.has(place)) place++
        buffer.array.set(baked.subarray(i * row, (i + 1) * row), place * row)
        buffer.addUpdateRange(place * row, row)
        owed[i].ground!.x = place++ * CONTACT_STRIDE
      }
      if (owed.length) buffer.needsUpdate = true
    },
    *bakeShade(sampler: HeightSampler, sites: readonly TerrainOutcropping[], shell: THREE.BufferGeometry, variantShell?: THREE.BufferGeometry): Generator<void, () => void> {
      const put = yield* bakeContactShade(sampler, sites, shell, buffer.array as Float32Array, variantShell)
      return () => {
        put()
        buffer.addUpdateRange(0, buffer.array.length)
        buffer.needsUpdate = true
      }
    },
  }
}
