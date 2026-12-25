/**
 * Work that follows a setting, done once after a drag and not at every value on the way (#1089).
 *
 * A world setting changes every frame while somebody drags its slider, for everybody in the room.
 * Whatever is searched or planned from it is out of date again one frame later.
 */

/** Seconds a value must have stood still. The deep-sea animals wait as long (AbyssalFauna). */
export const DRAG_WAIT = 0.4

export class DragWait {
  private key: string | null = null
  private until = 0

  /** Whether `key` last changed less than DRAG_WAIT ago. The first key ever given counts as still. Ask every frame. */
  moving(key: string, seconds = performance.now() / 1000): boolean {
    if (key !== this.key) {
      if (this.key !== null) this.until = seconds + DRAG_WAIT
      this.key = key
    }
    return seconds < this.until
  }
}
