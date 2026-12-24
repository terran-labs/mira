/**
 * For a transparent mesh that only lights what is already drawn: leave the velocity of the surface
 * behind it alone. Anything whose shader places its own vertices otherwise writes "reject history"
 * (CurvedVelocity) over every pixel it covers. For a small particle that is right; for a light tens
 * of metres across it switched antialiasing off on the ground it lit (#825).
 *
 * Three blends each target of a pass by the pass's own setting (MRTNode.getBlendMode), never by the
 * material's `mrtNode`, and velocity is set to replace. So the setting is changed only while such a
 * material's pipeline is described, which three does in one synchronous call: every other pipeline
 * is built as before. The material writes zero there, and must blend so that zero leaves what is
 * behind it as it was (any `source x something + destination x 1`).
 *
 * WebGPU only. On WebGL 2 the material rejects history as it always did. `createRenderPipeline` and
 * `blendModes` are three's own internals: should a release rename either, the same happens on WebGPU,
 * with one warning in the console and a line in the Diagnostics report.
 */
import * as THREE from 'three/webgpu'
import { mrt, vec4 } from 'three/tsl'

interface PassTargets { has(name: string): boolean; blendModes: Record<string, THREE.BlendMode | undefined> }
interface Describable { material: THREE.Material; context: { mrt: PassTargets | null } }
interface PipelineUtils { createRenderPipeline(object: Describable, promises: unknown): void }
interface Backend { isWebGPUBackend?: boolean; pipelineUtils?: PipelineUtils }

const kept = new WeakSet<THREE.Material>()
const ready = new WeakSet<PipelineUtils>()
const ZERO = mrt({ velocity: vec4(0) })
const AS_MATERIAL = new THREE.BlendMode(THREE.MaterialBlending)
let missing = false

/** True once a kept material was built on WebGPU with three's hook gone, for the Diagnostics report. */
export function keepVelocityMissing(): boolean { return missing }

/** Make `utils` describe a kept material's velocity target with the material's own blend. */
export function installKeepVelocity(utils: PipelineUtils): void {
  if (ready.has(utils)) return
  ready.add(utils)
  const create = utils.createRenderPipeline
  utils.createRenderPipeline = function (object, promises) {
    const pass = object.context.mrt
    if (!pass || !kept.has(object.material) || !pass.has('velocity')) return create.call(this, object, promises)
    const before = pass.blendModes.velocity
    pass.blendModes.velocity = AS_MATERIAL
    try { return create.call(this, object, promises) } finally {
      if (before) pass.blendModes.velocity = before
      else delete pass.blendModes.velocity
    }
  }
}

export function keepVelocity(material: THREE.NodeMaterial): void {
  kept.add(material)
  const setup = material.setup.bind(material)
  // Decided as the material is built for a pass, from that pass's own targets.
  material.setup = (builder: THREE.NodeBuilder) => {
    const renderer = builder.renderer as unknown as { backend?: Backend; getMRT(): PassTargets | null }
    const { backend } = renderer, pass = renderer.getMRT()
    let keep = false
    if (backend?.isWebGPUBackend && pass?.has('velocity')) {
      const utils = backend.pipelineUtils
      if (typeof utils?.createRenderPipeline === 'function' && pass.blendModes) { installKeepVelocity(utils); keep = true }
      else if (!missing) {
        missing = true
        console.warn('keepVelocity: three no longer has the pipeline hook this needs; the ground under plasma light loses its antialiasing (#825)')
      }
    }
    material.mrtNode = keep ? ZERO : null
    return setup(builder)
  }
}
