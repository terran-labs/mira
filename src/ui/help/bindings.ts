/**
 * The keys the in-play help names, as KeyboardEvent.code values, and how each is written.
 *
 * The game binds its keys as literals where it reads them (src/core/Input.ts for the shared
 * axes, src/vehicles/Jet.ts for the jet's lift and thrust). This table is what the help says;
 * tests/ui/help-bindings.test.ts fails if a code here is no longer bound there, so a changed
 * key cannot leave the help teaching the old one. When those files read this table instead,
 * that test has nothing left to catch.
 */
export const KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  /** Buggy wings, jet hover and flight. */
  special: ['Space'],
  brake: ['ShiftLeft', 'ShiftRight'],
  fire: ['KeyL'],
  /** The jet's lift in hover and thrust in flight (Jet.ts liftKeys; JET_LIFT_KEYS 1 is E up). */
  jetUp: ['KeyE'],
  jetDown: ['KeyQ'],
  hoverStrafeLeft: ['KeyQ'],
  hoverStrafeRight: ['KeyE'],
  help: ['KeyH'],
} as const satisfies Record<string, readonly string[]>
export type KeyAction = keyof typeof KEYS

const KEY_LETTER_RE = /^Key[A-Z]$/
const DIGIT_RE = /^Digit\d$/
const SIDE_SUFFIX_RE = /(Left|Right)$/
const ARROW_LABELS: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }

/** A key code as printed on the key: KeyE is E, ShiftLeft is Shift, ArrowUp is ↑. */
export function keyLabel(code: string): string {
  if (KEY_LETTER_RE.test(code)) return code.slice(3)
  if (DIGIT_RE.test(code)) return code.slice(5)
  const arrow = ARROW_LABELS[code]
  if (arrow !== undefined) return arrow
  return code.replace(SIDE_SUFFIX_RE, '') || code
}
/** The key the help shows for an action: its first binding. */
export const keyFor = (action: KeyAction): string => keyLabel(KEYS[action][0])
