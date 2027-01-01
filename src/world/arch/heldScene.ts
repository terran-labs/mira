/**
 * World arch (#993): what the game draws of its world while the far view covers the screen.
 *
 * At a crossing the new world's settings are in force a moment before its ground is, and its
 * scenery follows later still. Drawing the world meanwhile builds shaders for things that never
 * exist: Alpine's rocks beside a lava sea, the old forest in the new light. In drive six (24
 * December 2026, Alpine to Fire) the slowest pipeline of the whole hold, 2.4 s, was asked for
 * before the ground was swapped, and a third of those asked for were the scenery of the world being
 * left. None of it can be seen, so none of it is drawn: nothing until the new ground is in, then
 * the ground alone (its shader is the longest to build), then everything once all of it is built.
 *
 * What has a light in it is always drawn. The lights are part of every lit shader, and one less
 * would build them all again.
 *
 * Things are hidden for the length of one draw and no longer, so no system ever finds its own
 * object switched off.
 */
import type * as THREE from 'three/webgpu'

/** `none`: the far ground is not in yet. `ground`: it is, its scenery is not. `all`: the far world is built. */
export type HeldStage = 'none' | 'ground' | 'all'

/** The ground's own groups (terrain/mesh.ts, clipmap.ts, rtin/RtinTerrain.ts). */
const GROUND: readonly string[] = ['terrain', 'terrain-clipmap', 'terrain-rtin']

function holdsLight(object: THREE.Object3D): boolean {
  if ((object as THREE.Light).isLight === true) return true
  for (const child of object.children) if (holdsLight(child)) return true
  return false
}

export class HeldScene {
  private readonly hidden: THREE.Object3D[] = []

  /** `keep` names what is on screen during a hold: the far view, the driver's vehicle and the sky. */
  constructor(private readonly scene: THREE.Object3D, private readonly keep: (object: THREE.Object3D) => boolean) {}

  /** Straight before a draw. `restore` must follow it. */
  hide(stage: HeldStage): void {
    this.restore()
    if (stage === 'all') return
    for (const object of this.scene.children) {
      if (!object.visible || this.keep(object) || (stage === 'ground' && GROUND.includes(object.name)) || holdsLight(object)) continue
      object.visible = false
      this.hidden.push(object)
    }
  }

  /** Straight after the draw. */
  restore(): void {
    for (const object of this.hidden) object.visible = true
    this.hidden.length = 0
  }
}
