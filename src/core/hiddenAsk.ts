import type * as THREE from 'three/webgpu'
import type { System } from './Game'
import { HiddenMeshes } from './hiddenMeshes'
import { longFrames } from './longFrames'

type Draw = (this: unknown, drawn: { object: object }, ...rest: unknown[]) => void
type RenderObject = (this: unknown, object: THREE.Object3D, scene: unknown, camera: unknown, geometry: unknown, material: THREE.Material,
  group: { start?: number } | null, lights: unknown, clipping: unknown, pass: unknown) => void
/** The two places in three every object of every pass goes through, a shadow's too: made ready, and then drawn. */
interface AskedRenderer {
  renderObject: RenderObject
  _currentRenderContext?: { id: number } | null
  backend: { draw: Draw }
}

/**
 * For a world that is come to without an entry's cover, behind a picture that fills the screen (#993): what the
 * systems keep hidden is asked for over the draws that follow, a few objects in each, and none of it is drawn. So
 * nothing shows over the picture, casts a shadow or costs the graphics card a pixel; its shaders are asked for as any
 * other's are.
 *
 * An entry prepares all of this in one draw behind its cover. Here the picture on the screen must keep moving, so a
 * draw is given a time: it goes on to the next system, and to the next object, only while some of that is left. What
 * cannot be divided is one system's preparation, after which that draw asks for nothing more, and one object.
 *
 * It covers what an entry's own draws cover: `precompileLongestMeshes` first and by themselves, for their shaders take
 * longest, then `prepareCoveredDraw` and `precompileMeshes`. What an entry does besides is not asked here:
 * `precompileFirstMeshes`, `warmCovered`, `warmCpuDuringBatch`. Nor is what a system does not have yet when its turn
 * comes, as Fire's plants while their module is still loading.
 */
export class HiddenAsk {
  /** Draws that asked for something, and the longest time one of them took for it, ms. For the tools. */
  draws = 0
  longest = 0
  private readonly left: System[]
  /** What the systems whose turn it is have named, and which of it has been asked for: an object in each of its passes. */
  private turn: THREE.Object3D[] = []
  private readonly met = new Set<string>()

  constructor(systems: readonly System[], private readonly scene: THREE.Object3D, private readonly renderer: unknown) {
    const named = systems.filter(system => system.prepareCoveredDraw || system.precompileMeshes)
    // An entry's order. The water goes first: it puts out the far half of all that hangs from something hidden, and the
    // owners of those are shown after.
    this.left = [...named.filter(system => system.discoverCoveredHelpers), ...named.filter(system => !system.discoverCoveredHelpers)]
    for (const system of systems) this.take(() => system.precompileLongestMeshes?.())
  }

  /**
   * Straight before a draw and in its task, once every system has said its last word on it: a system that hides what is
   * idle would hide it from this too. Returns what is on show for that draw alone, or null once all has been asked for.
   */
  beforeDraw(budgetMs: number): Pick<HiddenMeshes, 'has'> | null {
    const start = longFrames.start()
    const prepares = !this.turn.length && this.left.length > 0
    if (prepares) {
      do this.prepare(this.left.shift()!)
      while (this.left.length && performance.now() - start < budgetMs)
    } else if (!this.turn.length) return null
    const shown = new HiddenMeshes(this.scene)
    shown.show(this.turn, true)
    let spent = performance.now() - start, asked = 0, more = false
    longFrames.end('game.askHidden', start)

    const { met } = this, renderer = this.renderer as AskedRenderer, { backend, renderObject } = renderer, draw = backend.draw
    renderer.renderObject = (object, scene, camera, geometry, material, group, lights, clipping, pass) => {
      const go = () => renderObject.call(renderer, object, scene, camera, geometry, material, group, lights, clipping, pass)
      if (!shown.has(object)) { go(); return }
      const key = `${object.id} ${material.id} ${renderer._currentRenderContext?.id} ${group?.start} ${pass}`
      if (met.has(key)) return
      // Time is up: the next draw goes on from here. One at least, unless a system was prepared for this one.
      if (spent >= budgetMs && (prepares || asked > 0)) { more = true; return }
      met.add(key)
      asked++
      const from = performance.now()
      try { go() } finally { spent += performance.now() - from }
    }
    backend.draw = function (drawn, ...rest) { if (!shown.has(drawn.object)) draw.call(this, drawn, ...rest) }
    // The draw is made in this same task, so this runs right behind it.
    queueMicrotask(() => {
      renderer.renderObject = renderObject
      backend.draw = draw
      shown.restore()
      this.draws++
      this.longest = Math.max(this.longest, spent)
      if (more) return
      this.turn = []
      met.clear()
    })
    return shown
  }

  /** One system's turn, in an entry's own order: what it prepares for a covered draw it then sets right for this one. */
  private prepare(system: System): void {
    this.take(() => {
      if (system.prepareCoveredDraw) { system.prepareCoveredDraw(); system.prepareWorldDraw?.() }
      return system.precompileMeshes?.()
    })
  }

  private take(named: () => Iterable<THREE.Object3D> | undefined): void {
    try {
      for (const mesh of named() ?? []) this.turn.push(mesh)
    } catch (error) {
      // It is built when it is first seen, as it would have been without this. The crossing goes on.
      console.warn('World preparation behind the picture failed', error)
    }
  }
}
