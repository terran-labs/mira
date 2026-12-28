/**
 * The first look a link to an animal gives (`?meet=`, #1229). It opens on their face, and on an upright phone a notice stands
 * right across it. So what nobody asked for waits while that picture stands: the music's title, who joined, who left. It comes
 * when the visitor takes over (core/linkCamera.ts), or after `FIRST_LOOK` seconds of looking. What answers the player's own
 * press (camera, headlights) does not come through here and never waits.
 *
 * A phone shows only the newest notice. So the title, which is as good late as early, comes last, and a line about the room
 * that has gone stale by then does not come at all: in an ordinary visit it would have left the screen too.
 */
export const FIRST_LOOK = 12

export class FirstLook<Notice> {
  /** Whether a link's picture stands. Set by main.ts on a visit that opened such a link; absent, nothing ever waits. */
  stands?: () => boolean
  private waiting: { notice: Notice; fresh: number }[] = []
  private looked = 0

  constructor(private readonly show: (notice: Notice) => void) {}

  private get over(): boolean { return this.looked >= FIRST_LOOK || this.stands?.() !== true }

  /** `fresh`: for how many seconds this is worth telling. Left out, it always is. */
  tell(notice: Notice, fresh = Number.MAX_VALUE): void {
    this.waiting.push({ notice, fresh })
    if (this.over) this.tellAll()
  }

  /** Each frame. `seen`: nothing covers the picture, so this time is spent looking. */
  update(dt: number, seen: boolean): void {
    if (seen && !this.over) this.looked += dt
    if (!this.waiting.length) return
    for (const one of this.waiting) one.fresh -= dt
    if (this.over) this.tellAll()
  }

  private tellAll(): void {
    const due = this.waiting.filter(one => one.fresh > 0).sort((a, b) => a.fresh - b.fresh)
    this.waiting = []
    for (const { notice } of due) this.show(notice)
  }
}
