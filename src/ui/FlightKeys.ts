/**
 * The jet's flight keys in the HUD's left column (hud-column.css), on a desktop: what Q, E and
 * the arrows do in the jet's present mode (issue 74, the owner on v26.11.3004: "I'm not seeing
 * any indication text on screen of how to fly, Q, E, etc."). Help shows only what applies to
 * the vehicle being driven (issue 27): these rows exist only in the jet.
 *
 * Four rows in both modes, with the same keys; only the words change between hover and flight,
 * so nothing moves when Space switches. They sit below the accessories and Chat at a fixed place
 * (room for the Flip row), so their arrival moves nothing else, and unlike the switch rows they
 * stay while the cursor is captured: flying is when they are needed. Touch has its own thumb
 * buttons and shows none.
 *
 * The bindings are the jet's own: E and Q are lift in hover and thrust in flight (Jet.liftKeys,
 * JET_LIFT_KEYS), W and S the stick's pitch (Input.poll), A and D roll or turn, Shift the brake.
 *
 * `update()` runs every frame and touches the DOM only when the vehicle or its mode changes.
 */
import { keycapHtml } from './keycap'

interface FlightKey { keys: readonly string[]; hover: string; flight: string }

/** E up and Q down, as Jet.ts JET_LIFT_KEYS (1) sets them; not imported, to keep the jet out of the HUD's bundle. */
const UP = 'E', DOWN = 'Q'

/** The rows, in order. Pull back (S) is nose up in flight (Input.poll: y is W minus S). */
export const FLIGHT_KEYS: readonly FlightKey[] = [
  { keys: [UP, DOWN], hover: 'Up / down', flight: 'Thrust / idle' },
  { keys: ['W', 'S'], hover: 'Forward / back', flight: 'Dive / pull up' },
  { keys: ['A', 'D'], hover: 'Turn', flight: 'Bank' },
  { keys: ['Shift'], hover: 'Brake', flight: 'Brake' },
]

/** What the rows read from the driven vehicle. */
export interface FlightKeysVehicle { readonly kind: string; readonly zorbed?: boolean }

export class FlightKeys {
  readonly element = document.createElement('ul')
  private readonly names: HTMLElement[] = []
  private shown = false
  private mode: 'hover' | 'flight' | '' = ''

  constructor(parent: HTMLElement) {
    this.element.className = 'hud-flight-keys'
    this.element.setAttribute('aria-label', 'Jet controls')
    this.element.hidden = true
    for (const row of FLIGHT_KEYS) {
      const li = document.createElement('li')
      li.innerHTML = `<span class="fk-keys">${row.keys.map(keycapHtml).join('')}</span><span class="fk-name"></span>`
      this.names.push(li.lastElementChild as HTMLElement)
      this.element.append(li)
    }
    parent.append(this.element)
  }

  /** `flight`: the jet's forward flight mode (input `special`), as opposed to hover. */
  update(vehicle: FlightKeysVehicle | null, flight: boolean): void {
    const shown = vehicle?.kind === 'jet' && !vehicle.zorbed
    if (shown !== this.shown) { this.shown = shown; this.element.hidden = !shown }
    if (!shown) return
    const mode = flight ? 'flight' : 'hover'
    if (mode === this.mode) return
    this.mode = mode
    FLIGHT_KEYS.forEach((row, i) => { this.names[i].textContent = row[mode] })
  }

  dispose(): void { this.element.remove() }
}
