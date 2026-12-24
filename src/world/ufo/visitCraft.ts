/**
 * The craft a visit can bring, built ahead and kept (#1006).
 *
 * A craft now arrives unasked, so nothing about it may be built when it appears: the three
 * visiting craft are generated once, as soon as their code has loaded, and wait unseen in the
 * scene. Covered entry preparation draws them with everything else hidden (`precompileMeshes`),
 * which builds their materials and pipelines under the cover. A visit takes one and hands it
 * back; only a studies link asking for another finish builds its own.
 */
import type * as THREE from 'three/webgpu'
import type { System } from '../../core/Game'
import type { Craft } from './craft'
import { OPAL_SHAPES, type OpalVisitChoice } from './motion/opalVisitSwitch'
import { createVisitBeacon } from './visitBeacon'

interface Kept { craft: Craft; shape: OpalVisitChoice['shape']['id']; out: boolean }

export function createVisitCraft(scene: THREE.Object3D) {
  const kept: Kept[] = []
  let make: ((choice: OpalVisitChoice) => Craft) | undefined
  let disposed = false
  const beacon = createVisitBeacon(scene)

  void Promise.all([import('./craft'), import('./motion/forward')]).then(([{ generateCraft }, { noseForward }]) => {
    if (disposed) return
    make = choice => noseForward(generateCraft({
      classId: choice.shape.classId, form: choice.shape.form, seed: choice.shape.seed,
      scale: choice.shape.visitScale, style: choice.finish, lod: 0,
    }))
    for (const shape of OPAL_SHAPES) {
      try {
        const craft = make({ shape, finish: shape.finish })
        craft.setPresence(0, 1, 0)
        craft.object.visible = false
        scene.add(craft.object)
        kept.push({ craft, shape: shape.id, out: false })
      } catch { /* A craft that cannot be built is built, or fails, when a visit asks for it. */ }
    }
  }, () => { /* No craft code: a visit fails to build and ends without a trace. */ })

  const meshes = function* (): Iterable<THREE.Mesh> {
    yield beacon.object as unknown as THREE.Mesh
    for (const entry of kept) if (!entry.out) for (const part of entry.craft.parts) yield part.mesh
  }

  return {
    /** The craft for a visit: the kept one in its own finish when it is free, otherwise a new one. */
    take(choice: OpalVisitChoice): Craft {
      const entry = choice.finish === choice.shape.finish ? kept.find(k => k.shape === choice.shape.id && !k.out) : undefined
      if (entry) {
        entry.out = true
        entry.craft.object.visible = true
        return entry.craft
      }
      if (!make) throw new Error('UFO craft not loaded')
      return make(choice)
    },
    /** A visit is over: a kept craft waits unseen again, any other is released. */
    retire(craft: Craft): void {
      const entry = kept.find(k => k.craft === craft)
      if (!entry || disposed) { craft.object.removeFromParent(); craft.dispose(); return }
      entry.out = false
      craft.setPresence(0, 1, 0)
      craft.object.visible = false
      scene.add(craft.object)
    },
    /** The far light for the craft now visiting (motion/opalVisit.ts `far`). */
    far: beacon.show,
    precompileMeshes: meshes,
    precompileQualityMeshes: meshes,
    dispose(): void {
      disposed = true
      beacon.dispose()
      for (const entry of kept) { entry.craft.object.removeFromParent(); entry.craft.dispose() }
      kept.length = 0
    },
  } satisfies System & { take(choice: OpalVisitChoice): Craft; retire(craft: Craft): void; far: unknown }
}
