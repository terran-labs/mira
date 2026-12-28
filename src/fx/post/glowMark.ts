/**
 * Marks on the frame that keep the sky seen through an opening out of the glow (#993).
 *
 * The post chain's glow takes no light from open sky: facing a low sun, all of it bloomed into a
 * white-out (PostChain.ts). It knows the sky by its depth. A sky shown on a sheet, in the world arch
 * or through a portal, has the depth of the sheet or of the wall behind it, and all of it glowed.
 *
 * So the alpha of the scene pass's own picture says how much of a pixel may glow. Whatever is solid
 * leaves 1 there. An opening writes `glowShare` of its pixel's open sky instead, over what is there:
 * blending the usual way can only raise it. The glow reads it on the frames an opening says it is
 * shown, and on every other frame is exactly what it is without all this.
 *
 * Reading it is a second read of the frame at each of the glow's taps, and a player with no opening in
 * their world pays for none of it: the read is in the glow's shader only once an opening stands there
 * (`opens`, `marksWanted`). The chain is then built anew, in the covered preparation the opening's own
 * materials wait for: say it when the opening is made, before that. Once in, the read stays for the
 * session, behind one test of a number, so that taking the opening away builds nothing in play.
 *
 * `glowMarked` is 0 wherever no glow is drawn to read the marks. The opening then leaves 1 like
 * everything else: with no post chain that alpha is the canvas's own.
 *
 * Mark open sky alone. Far lamps and lava glow once the driver is among them, and must before. A sheet
 * that is see-through or writes no depth draws its mark as a second mesh straight after itself, on the
 * same side of the water: colour Zero, One and alpha Zero, SrcAlpha, so that it only scales what is there.
 *
 * What it cannot do: a sheet that writes no depth, with this world's own open sky behind it, has the
 * depth of that sky. Nothing on it glows, far lamps included, whatever its mark says.
 */
import { clamp, float, uniform } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** 1 while this frame's glow reads the marks. Set by the post chain alone, before the scene is drawn. */
export const glowMarked: N = uniform(0)

const standing = new Set<object>(), shown = new Set<object>()

/** Say that an opening that writes marks is made, or is gone. */
export function opens(opening: object, now: boolean): void {
  if (now) standing.add(opening)
  else { standing.delete(opening); shown.delete(opening) }
}

/** For the post chain: whether an opening stands anywhere, so that the glow's shader has to read the marks. */
export const marksWanted = (): boolean => standing.size > 0

/** Say whether an opening that writes marks is shown this frame. Before the frame is drawn. */
export function showsSky(opening: object, now: boolean): void {
  if (now) shown.add(opening)
  else shown.delete(opening)
}

/** For the post chain: whether this frame's glow is to read the marks. `glowing`: it draws one. */
export function markGlow(glowing: boolean): void { glowMarked.value = glowing && shown.size > 0 ? 1 : 0 }

/** The alpha to write for a pixel of an opening, `sky` of which is open sky (0 to 1). */
export const glowShare = (sky: N): N => float(1).sub(clamp(sky, 0, 1).mul(glowMarked))
