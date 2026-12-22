/**
 * Plasma Thunder's charge and where it is aimed, as one small integer on the wire.
 *
 * The owner, 4 December 2026 (#294): other players should read which way a charging player is
 * aiming from the charge's own shape. The state record (protocol.ts, STATE_BYTES) is a fixed
 * 68 bytes that every older client checks exactly, so the aim rides a control message instead,
 * sent a few times a second and only while charging:
 *
 *   -1                 no charge (let go, fizzled, cancelled)
 *   0 .. 2^23 - 1      charge in 6 bits, yaw in 9 bits, pitch in 8 bits
 *
 * Yaw turns about +Y from the world's -Z (a vehicle's forward) toward +X; pitch is up from the
 * horizon. Both resolve to about 0.7 degrees, finer than anyone can read from a funnel of light.
 * The charge is only a starting point: a receiver runs it on from there at the room's own charge
 * time, so the six bits do not show as steps.
 */

export const CHARGE_OFF = -1
const CHARGE_STEPS = 63
const YAW_STEPS = 512
const PITCH_STEPS = 255
/** The largest packed value. */
export const CHARGE_AIM_MAX = (CHARGE_STEPS << 17) | ((YAW_STEPS - 1) << 8) | PITCH_STEPS

export type AimVector = readonly [number, number, number]

/** The yaw and pitch bits alone: equal for two aims a receiver could not tell apart. */
export function aimBits(packed: number): number {
  return packed < 0 ? -1 : packed & 0x1ffff
}

const INV_TAU = 1 / (Math.PI * 2)
const INV_PI = 1 / Math.PI
const TAU_OVER_YAW = (Math.PI * 2) / YAW_STEPS
const INV_PITCH_STEPS = 1 / PITCH_STEPS
const INV_CHARGE_STEPS = 1 / CHARGE_STEPS

/** Pack a charge (0 to 1) and a direction (any length; straight ahead if it has none). */
export function packChargeAim(charge: number, d: AimVector): number {
  const c = Math.round(Math.max(0, Math.min(1, Number.isFinite(charge) ? charge : 0)) * CHARGE_STEPS)
  let x = d[0], y = d[1], z = d[2]
  const length = Math.sqrt(x * x + y * y + z * z)
  if (!(length > 1e-6) || !Number.isFinite(length)) { x = 0; y = 0; z = -1 } else { const inv = 1 / length; x *= inv; y *= inv; z *= inv }
  const turn = Math.atan2(x, -z) * INV_TAU
  const yaw = Math.round((turn - Math.floor(turn)) * YAW_STEPS) % YAW_STEPS
  const pitch = Math.round((Math.asin(Math.max(-1, Math.min(1, y))) * INV_PI + 0.5) * PITCH_STEPS)
  return (c << 17) | (yaw << 8) | pitch
}

/** Unpack to a charge (0 to 1) and a unit direction; null for no charge or a value out of range. */
export function unpackChargeAim(packed: number): { charge: number; d: [number, number, number] } | null {
  if (!Number.isInteger(packed) || packed < 0 || packed > CHARGE_AIM_MAX) return null
  const yaw = ((packed >> 8) & 0x1ff) * TAU_OVER_YAW
  const pitch = ((packed & 0xff) * INV_PITCH_STEPS - 0.5) * Math.PI
  const flat = Math.cos(pitch)
  return { charge: (packed >> 17) * INV_CHARGE_STEPS, d: [Math.sin(yaw) * flat, Math.sin(pitch), -Math.cos(yaw) * flat] }
}

/** A well formed value off the wire (CHARGE_OFF or a packed aim), or null. */
export function cleanChargeAim(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= CHARGE_OFF && raw <= CHARGE_AIM_MAX ? raw : null
}

/**
 * When a charger speaks. It says so at once when a charge starts and when it ends, again
 * whenever the aim has turned far enough to show (no more often than `interval`), and every
 * `keepAlive` seconds besides, so a receiver that missed the end stops drawing on its own
 * (CHARGE_SILENCE). Nothing is sent while there is no charge.
 */
export class ChargeAimReporter {
  private sent = CHARGE_OFF
  private sentAt = -Infinity

  constructor(private readonly interval = 0.15, private readonly keepAlive = 0.75) {}

  /** The value to send now, or null for nothing. `charge` below 0 means no charge. */
  step(now: number, charge: number, d: AimVector): number | null {
    if (!Number.isFinite(now)) return null
    if (!Number.isFinite(charge) || charge < 0) {
      if (this.sent === CHARGE_OFF) return null
      this.sent = CHARGE_OFF
      this.sentAt = now
      return CHARGE_OFF
    }
    const since = now - this.sentAt
    const started = this.sent === CHARGE_OFF
    if (!started && since < this.interval && since < this.keepAlive) return null
    const packed = packChargeAim(charge, d)
    const turned = aimBits(packed) !== aimBits(this.sent) && since >= this.interval
    if (!started && !turned && since < this.keepAlive) return null
    this.sent = packed
    this.sentAt = now
    return packed
  }

  /** Forget what was sent, with nothing to send: the connection or the world changed. */
  reset(): void {
    this.sent = CHARGE_OFF
    this.sentAt = -Infinity
  }
}

/** Seconds without a word from a charger before a receiver stops drawing its charge. */
export const CHARGE_SILENCE = 2
