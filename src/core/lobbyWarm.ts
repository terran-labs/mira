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
  const include = (object: Object3D) => {
    keep.add(object)
    if (object.frustumCulled) { unculled.push(object); object.frustumCulled = false }
  }
  root?.traverseVisible(include)
  for (const part of parts) part.traverseVisible(include)
  const masked: Object3D[] = [], masks: number[] = []
  try {
    scene.traverseVisible(object => {
      if (!('material' in object) || keep.has(object) || !object.layers.mask) return
      masked.push(object); masks.push(object.layers.mask)
      object.layers.disableAll()
    })
    draw()
  } finally {
    for (let i = 0; i < masked.length; ++i) masked[i].layers.mask = masks[i]
    for (const object of unculled) object.frustumCulled = true
  }
}

/** Confirmed real looks belong to the scene pass that owns their render objects. */
export class LobbyWarm {
  private readonly contexts = new WeakMap<object, { settings: string; looks: Set<string> }>()
  private stop?: AbortController
  pending?: Promise<void>
  complete = false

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
    batchFor: () => CoveredPipelines | null, draw: CoveredWarm['draw']): void {
    if (this.pending || this.complete || !idle()) return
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
      for (const system of systems) {
        if (!system.warmCovered) continue
        const batch = batchFor()
        // Without parallel driver compilation, a cold program link would block lobby input.
        if (!batch) { this.complete = true; return }
        const requested = new Set<string>()
        const sweep = (discover: boolean) => system.warmCovered!({
          yieldFrame, wait,
          prepared: key => confirmed.has(key) || (!discover && !requested.has(key)),
          draw(kind, root, key, parts) {
            check()
            const submitted = batch.run(discover, () => draw(kind, root, key, parts), key ? tracksLobbyLook(root, parts) : undefined)
            if (key && submitted) confirmed.add(key)
            else if (key && discover) requested.add(key)
          },
        })
        await sweep(true)
        check()
        if (!await wait(batch.ready())) continue
        check()
        if (requested.size && batch.needsConfirmation) await sweep(false)
      }
      check()
      this.complete = true
    }
    this.pending = run().catch(error => {
      if (!signal.aborted) {
        // Covered entry will retry. Do not spin a failing renderer in the idle lobby.
        this.complete = true
        console.warn('Lobby vehicle preparation failed', error)
      }
    }).finally(() => { this.stop = undefined; this.pending = undefined })
  }
}
