import type { CoveredWarm, System } from './Game'
import type { CoveredPipelines } from './coveredPipelines'
import type { Object3D } from 'three/webgpu'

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
    if (object.userData.splitAcrossWater) for (const child of object.children) {
      if (child.userData.splitAcrossWater && !child.visible) {
        waterHalves.push(child)
        child.visible = true
      }
    }
  }
  const masked: Object3D[] = [], masks: number[] = []
  try {
    root?.traverseVisible(include)
    for (const part of parts) part.traverseVisible(include)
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

/** A pose can expose multiple real variants in one slice (for example a hovercraft's submerged fittings). */
export async function warmVehicleLooks(prepare: (warm: CoveredWarm) => Promise<void>, confirmed: Set<string>,
  yieldFrame: (label: string, discover: boolean) => Promise<void>, wait: NonNullable<CoveredWarm['wait']>, batch: CoveredPipelines | null,
  draw: CoveredWarm['draw'], beforeConfirmation?: () => Promise<void> | null | undefined): Promise<boolean> {
  const requested = new Set<string>()
  const sweep = async (discover: boolean) => {
    const outcomes = new Map<string, boolean>()
    const finishPose = () => {
      for (const [key, submitted] of outcomes) {
        if (submitted) confirmed.add(key)
        else if (discover) requested.add(key)
      }
      outcomes.clear()
    }
    await prepare({
      prepared: key => confirmed.has(key) || (!!batch && !discover && !requested.has(key)),
      yieldFrame: label => { finishPose(); return yieldFrame(label, discover) }, wait,
      draw(kind, root, key, parts) {
        const submit = () => draw(kind, root, key, parts)
        if (!batch) { submit(); return }
        const submitted = batch.run(discover, submit, key ? tracksLobbyLook(root, parts) : undefined)
        if (key) outcomes.set(key, outcomes.get(key) !== false && submitted)
      },
    })
    finishPose()
  }
  await sweep(!!batch)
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
      await wait(new Promise<void>(resolve => requestAnimationFrame(() => {
        if (!signal.aborted && typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 100 })
        else resolve()
      })))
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
        const submitted = await warmVehicleLooks(warm => system.warmCovered!(warm), confirmed, yieldFrame, wait, batch, (...args) => {
          check()
          draw(...args)
        }, beforeConfirmation)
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
