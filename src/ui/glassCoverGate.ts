/**
 * Whether a change to a post setting in play may raise the "Applying glass" cover to prepare the
 * glass graph it selects.
 *
 * Only a change the player made may. The Auto governor writes post settings too (it fades post
 * effects, then lowers post.taauScale a step at a time), and on a Pixel 11 Pro at Cinematic one
 * such step raised the cover over a moving vehicle for about 20 s (24 December 2026). A governor
 * step never covers the game: if the graph it lands on has no glass prepared, the post chain
 * draws it without the glass shader and the interface keeps its CSS glass.
 *
 * A preset writes several parameters in one turn, so changes are gathered and judged once in a
 * microtask, before the next draw.
 */
export interface GlassCoverGate {
  /** A post.* parameter changed. `byGovernorInPlay` is QualityController.governorStepInPlay at that moment. */
  postChanged(byGovernorInPlay: boolean): void
}

export function createGlassCoverGate(host: {
  /** The game is in play with the glass shader driving the interface, and no entry or drop is under way. */
  eligible(): boolean
  /** The graph the live post settings select already carries glass. */
  prepared(): boolean
  /** Raise the cover and prepare the glass graph behind it. */
  cover(): void
}, defer: (run: () => void) => void = queueMicrotask): GlassCoverGate {
  let queued = false, playerChanged = false
  return {
    postChanged(byGovernorInPlay) {
      if (!byGovernorInPlay) playerChanged = true
      if (queued) return
      queued = true
      defer(() => {
        const byPlayer = playerChanged
        queued = false; playerChanged = false
        if (byPlayer && host.eligible() && !host.prepared()) host.cover()
      })
    },
  }
}
