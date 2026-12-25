/**
 * World arch (#993): the arch's place among the game's systems, empty until a world needs one.
 *
 * The ring, its stone and the view through it are a file of their own, which a player with `world.arch`
 * off never downloads. It is asked for as soon as the setting is known to be on: at the start of a visit
 * beside everything else that loads, or later when a host turns it on or a room is entered that has it.
 *
 * The arch is made in three places, so that nothing of it is built in view:
 * - at the start, where main.ts waits for it before it goes on;
 * - under the cover of an entry, before anything of the new world is drawn (`beforeEntry`);
 * - in play, where it asks for its veil itself. A file that came too late for an entry is held for this.
 *
 * What is made then is decided then, by the setting and the ground as they are. It is made once: from there
 * on it follows both by itself, as WorldArch.ts says, and stands empty in a world without one.
 *
 * If the file does not arrive the player enters all the same and there is no ring. Its clearing stays, for
 * every player in a room must have the same trees and rocks to drive into, and its mark on the map with it.
 * Each entry asks again, but a browser may remember a file that failed until the page is loaded again.
 */
import type * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import type { System } from '../../core/Game'
import { withDeadline } from '../../core/renderOptions'
// Stays out of the arch's file: the graphics level sets three of these at the start and passes over any not registered yet, so a phone would get the live view for its painted one.
import './farViewParams'
import { worldArch } from './params'
import type { WorldArch } from './WorldArch'

/** The longest a cover or the start waits for the file, milliseconds. */
const ARCH_FILE_WAIT_MS = 10_000

type ArchFile = typeof import('./WorldArch')

export class ArchSlot implements System {
  /** The arch, once one was needed. */
  arch: WorldArch | null = null
  /** How it is made: from main.ts, when what it stands in is there. */
  make: ((file: ArchFile) => WorldArch) | null = null
  private file: ArchFile | null = null
  private coming: Promise<void> | null = null
  private readonly unsubscribe: () => void

  /** `load`: ask for the file. `playing`: the world is on show and the player has control of it. */
  constructor(private readonly load: () => Promise<ArchFile>, private readonly playing: () => boolean) {
    this.unsubscribe = params.onChange(id => { if (id === worldArch.def.id) this.ask() })
    this.ask()
  }

  private ask(): void {
    if (!worldArch.value || this.file || this.coming) return
    this.coming = this.load().then(
      file => { this.file = file },
      error => { console.warn('World arch: its file did not arrive. There is no ring until an entry brings it or the page is loaded again.', error) },
    ).finally(() => { this.coming = null })
  }

  private stand(): void {
    const { file, make } = this
    if (!file || !make || !worldArch.value) return
    // Once, whatever comes of it: from here on the arch follows the setting by itself.
    this.make = null
    try { this.arch = make(file) } catch (error) {
      // An entry waits on this: a ring that cannot be made is a world without one, never a player kept out.
      // Whatever it had already put into the world stays there.
      console.warn('World arch: it could not be made. There is no ring until the page is loaded again.', error)
    }
  }

  /** An entry begins: a file that did not arrive is asked for again, beside the room and the ground. */
  prefetchEntryFleet(): void { this.ask() }

  async beforeEntry(): Promise<void> {
    if (this.coming) await withDeadline(this.coming, ARCH_FILE_WAIT_MS)
    this.stand()
  }

  update(dt: number): void {
    if (!this.arch && this.playing()) this.stand()
    this.arch?.update(dt)
  }

  fixedUpdate(): void { this.arch?.fixedUpdate() }
  prepareWorldDraw(): void { this.arch?.prepareWorldDraw() }
  *precompileMeshes(): Iterable<THREE.Mesh> { if (this.arch) yield* this.arch.precompileMeshes() }
  *precompileQualityMeshes(): Iterable<THREE.Mesh> { if (this.arch) yield* this.arch.precompileQualityMeshes() }
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> { await this.arch?.warmCpuDuringBatch(yieldFrame) }

  dispose(): void {
    this.unsubscribe()
    this.make = null
    this.arch?.dispose()
  }
}
