import type { CoveredWarm, System } from './Game'
import type { CoveredPipelines } from './coveredPipelines'
import type { Mesh, Object3D } from 'three/webgpu'
import { applyCurveMaterials, curveParam } from '../world/curve'

/** A caster override or a post quad cannot confirm the selected vehicle paint. */
export function tracksLobbyLook(root?: Object3D, parts: readonly Object3D[] = []) {
  return (object: object, material?: object): boolean => {
    if (!material) return false
    const mesh = object as Object3D & { material?: object | object[] }
    const assigned = mesh.material
    if (assigned !== material && !(Array.isArray(assigned) && assigned.includes(material))) return false
    for (let node: Object3D | null = mesh; node; node = node.parent) {
      if (node === root || parts.includes(node)) return true
    }
    return false
  }
}

/** Include both real water halves, even when the current camera hides the far one. */
function visitLook(root: Object3D | undefined, parts: readonly Object3D[], visit: (node: Object3D) => void): void {
  const seen = new Set<Object3D>()
  const round = curveParam.value > 0
  const walk = (node: Object3D, waterHalf = false) => {
    if ((!node.visible && !waterHalf) || seen.has(node)) return
    seen.add(node)
    // These temporarily attached materials can be absent from the world's normal
    // curve walk. Apply the same hook before fingerprinting or submitting the look.
    const material = (node as Mesh).material
    if (round && material) applyCurveMaterials(material)
    visit(node)
    // Ride copies inherit the plume's water flags. Only the real half may override visibility.
    for (const child of node.children) {
      walk(child, node.userData.splitAcrossWater && child.userData.splitAcrossWater && !child.userData.arrivalGhost)
    }
  }
  if (root) walk(root)
  for (const part of parts) walk(part)
}

/** Preserve light and scene identity while submitting only the selected vehicle or equipment. */
export function drawLobbyLook(scene: Object3D, root: Object3D | undefined, parts: readonly Object3D[], draw: () => void): void {
  const keep = new Set<Object3D>()
  const unculled: Object3D[] = []
  const waterHalves: Object3D[] = []
  const include = (object: Object3D) => {
    keep.add(object)
    if (object.frustumCulled) { unculled.push(object); object.frustumCulled = false }
    // The real far-side plume can first become visible after swapping to a craft
    // near water, even if its body was prepared on a dry planet or above the sea.
    if (!object.visible) { waterHalves.push(object); object.visible = true }
  }
  const masked: Object3D[] = [], masks: number[] = []
  try {
    visitLook(root, parts, include)
    scene.traverseVisible(object => {
      if (!('material' in object) || keep.has(object) || !object.layers.mask) return
      masked.push(object); masks.push(object.layers.mask)
      object.layers.disableAll()
    })
    draw()
  } finally {
    for (let i = 0; i < masked.length; ++i) masked[i].layers.mask = masks[i]
    for (const object of unculled) object.frustumCulled = true
    for (const half of waterHalves) half.visible = false
  }
}

function poseMeshes(root?: Object3D, parts: readonly Object3D[] = []): Mesh[] {
  const meshes: Mesh[] = []
  visitLook(root, parts, node => {
    if ('material' in node && node.layers.mask) meshes.push(node as Mesh)
  })
  return meshes
}

function meshLook(mesh: Mesh): string {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return [mesh.id, mesh.geometry.id, mesh.castShadow, mesh.receiveShadow,
    ...materials.map(material => material.id + '.' + material.version)].join('/')
}

type IdleMeshes = Map<string, { layout: string; next: number; submitted: boolean }[]>

/** Three builds the node graph synchronously, before asking the driver for a pipeline.
 * Replay the owner's temporary pose for each mesh so the galaxy can paint and handle
 * a tap between cold meshes. No pose or layer override survives a yield. */
async function discoverIdleMeshes(prepare: (warm: CoveredWarm) => Promise<void>, confirmed: Set<string>,
  yieldFrame: CoveredWarm['yieldFrame'], wait: NonNullable<CoveredWarm['wait']>, batch: CoveredPipelines,
  draw: CoveredWarm['draw'], requested: Set<string>): Promise<IdleMeshes> {
  const discovered: IdleMeshes = new Map(), done = new Set<string>()
  let more: boolean
  do {
    const ordinals = new Map<string, number>(), remaining = new Set<string>()
    let usedTurn = false
    // A previously submitted pose can be retained even if a tap cancels the next
    // slice. Only the entire synchronous set of subposes can earn that receipt.
    const finishSubmitted = () => {
      for (const [key, count] of ordinals) {
        const poses = discovered.get(key)
        if (!remaining.has(key) && poses?.length === count && poses.every(p => p.submitted)) confirmed.add(key)
      }
    }
    await prepare({
      prepared: key => confirmed.has(key) || done.has(key), wait,
      yieldFrame: async label => { finishSubmitted(); await yieldFrame(label); usedTurn = false },
      draw(kind, root, key, parts) {
        if (!key || done.has(key)) return
        requested.add(key)
        const pose = ordinals.get(key) ?? 0
        ordinals.set(key, pose + 1)
        const meshes = poseMeshes(root, parts)
        const layout = meshes.map(meshLook).join(';')
        let poses = discovered.get(key)
        if (!poses) discovered.set(key, poses = [])
        const slice = poses[pose] ??= { layout, next: 0, submitted: meshes.length > 0 }
        if (slice.layout !== layout) {
          discovered.delete(key)
          done.add(key)
          return
        }
        if (slice.next < meshes.length && !usedTurn) {
          usedTurn = true
          const others = meshes.filter(other => other !== meshes[slice.next])
          const masks = others.map(other => other.layers.mask)
          try {
            for (const other of others) other.layers.disableAll()
            const submitted = batch.run(true, () => draw(kind, root, key, parts), tracksLobbyLook(root, parts))
            if (!submitted) slice.submitted = false
            slice.next++
          } finally {
            for (let i = 0; i < others.length; i++) others[i].layers.mask = masks[i]
          }
        }
        if (slice.next < meshes.length) remaining.add(key)
      },
    })
    finishSubmitted()
    for (const [key, count] of ordinals) {
      if (count !== discovered.get(key)?.length) { discovered.delete(key); remaining.delete(key) }
      if (!remaining.has(key)) done.add(key)
    }
    more = remaining.size > 0
    if (more) await yieldFrame('Preparing vehicle surfaces')
  } while (more)
  return discovered
}

/** A pose can expose multiple real variants in one slice (for example a hovercraft's submerged fittings). */
export async function warmVehicleLooks(prepare: (warm: CoveredWarm) => Promise<void>, confirmed: Set<string>,
  yieldFrame: (label: string, discover: boolean) => Promise<void>, wait: NonNullable<CoveredWarm['wait']>, batch: CoveredPipelines | null,
  draw: CoveredWarm['draw'], beforeConfirmation?: () => Promise<void> | null | undefined, sliceIdle = false): Promise<boolean> {
  const requested = new Set<string>()
  let idleMeshes: IdleMeshes | undefined
  const sweep = async (discover: boolean) => {
    const outcomes = new Map<string, boolean>()
    const ordinals = new Map<string, number>()
    const finishPose = () => {
      for (const [key, submitted] of outcomes) {
        if (submitted && (!idleMeshes || ordinals.get(key) === idleMeshes.get(key)?.length)) confirmed.add(key)
        else if (discover) requested.add(key)
      }
      outcomes.clear()
    }
    await prepare({
      prepared: key => confirmed.has(key) || (!!batch && !discover && !requested.has(key)),
      yieldFrame: label => { finishPose(); return yieldFrame(label, discover) }, wait,
      draw(kind, root, key, parts) {
        if (idleMeshes && key) {
          const pose = ordinals.get(key) ?? 0
          ordinals.set(key, pose + 1)
          // A replaced material or model must get its own cold discovery before a
          // whole-pose idle confirmation. Covered entry will prepare it if needed.
          const layout = poseMeshes(root, parts).map(meshLook).join(';')
          if (!layout || idleMeshes.get(key)?.[pose]?.layout !== layout) {
            outcomes.set(key, false)
            return
          }
        }
        const submit = () => draw(kind, root, key, parts)
        if (!batch) { submit(); return }
        const submitted = batch.run(discover, submit, key ? tracksLobbyLook(root, parts) : undefined)
        if (key) outcomes.set(key, outcomes.get(key) !== false && submitted)
      },
    })
    finishPose()
  }
  if (sliceIdle && batch) {
    idleMeshes = await discoverIdleMeshes(prepare, confirmed, label => yieldFrame(label, true), wait, batch, draw, requested)
  } else await sweep(!!batch)
  if (!batch) return true
  if (!await wait(batch.ready())) return false
  const world = beforeConfirmation?.()
  if (world) await wait(world)
  if (requested.size) await sweep(false)
  return [...requested].every(key => confirmed.has(key))
}

/** Confirmed real looks belong to the scene pass that owns their render objects. */
export class LobbyWarm {
  private readonly contexts = new WeakMap<object, { settings: string; looks: Set<string> }>()
  private stop?: AbortController
  pending?: Promise<void>
  complete = false
  finished = false

  looks(context: object, settings: string): Set<string> {
    let stored = this.contexts.get(context)
    if (stored?.settings !== settings) {
      stored = { settings, looks: new Set() }
      this.contexts.set(context, stored)
      this.finished = false
      this.complete = false
    }
    return stored.looks
  }

  cancel(): void { this.stop?.abort() }

  start(systems: System[], confirmed: Set<string>, idle: () => boolean,
    batchFor: () => CoveredPipelines | null, draw: CoveredWarm['draw'], beforeConfirmation?: () => Promise<void> | null | undefined): void {
    if (this.pending || this.finished || !idle()) return
    const stop = this.stop = new AbortController()
    const signal = stop.signal
    const check = () => {
      if (!idle()) stop.abort()
      signal.throwIfAborted()
    }
    const cancelled = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    const wait = <T>(work: Promise<T>) => Promise.race([work, cancelled])
    // A new animation frame gives the galaxy and its input a turn even on a fast driver.
    const yieldFrame = async () => {
      check()
      await wait(new Promise<void>(resolve => {
        let rafId: number | undefined
        let idleId: number | undefined
        const finish = () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = () => {
          if (rafId !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
          if (idleId !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId)
          rafId = undefined
          idleId = undefined
        }
        signal.addEventListener('abort', onAbort, { once: true })
        rafId = requestAnimationFrame(() => {
          rafId = undefined
          if (!signal.aborted && typeof requestIdleCallback === 'function') {
            idleId = requestIdleCallback(() => { idleId = undefined; finish() }, { timeout: 100 })
          } else finish()
        })
      }))
      check()
    }
    const run = async () => {
      await yieldFrame()
      let allSubmitted = true
      for (const system of systems) {
        if (!system.warmCovered) continue
        const batch = batchFor()
        // Without parallel driver compilation, a cold program link would block lobby input.
        if (!batch) { this.finished = true; return }
        const submitted = await warmVehicleLooks(warm => system.warmCovered!({ ...warm, lobby: true }), confirmed, yieldFrame, wait, batch, (...args) => {
          check()
          draw(...args)
        }, beforeConfirmation, true)
        if (!submitted) allSubmitted = false
      }
      check()
      this.complete = allSubmitted
      this.finished = true
    }
    this.pending = run().catch(error => {
      if (!signal.aborted) {
        // Covered entry will retry. Do not spin a failing renderer in the idle lobby.
        this.finished = true
        console.warn('Lobby vehicle preparation failed', error)
      }
    }).finally(() => { this.stop = undefined; this.pending = undefined })
  }
}
