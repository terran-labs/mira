
/** Geometry and contact coordinates shared by the deck, stance and maglev. */
export const REY_BOARD_Y = -0.88
export const REY_BOARD_LENGTH = 1.74
export const REY_BOARD_WIDTH = 0.48
export const REY_BOARD_CAMBER = 0.018
export const REY_BOARD_PAD_X = 0.16
export const REY_BOARD_PAD_Z = 0.56

export function boardWidthAt(s: number, width: number): number {
  const tip = Math.max(0, (Math.abs(s) - 0.72) / 0.28)
  return width * 0.5 * (1 - 0.14 * Math.cos(s * Math.PI * 0.5)) * Math.sqrt(Math.max(0.02, 1 - tip * tip))
}

export function boardDeckHeight(s: number, across: number): number {
  const kick = Math.max(0, (Math.abs(s) - 0.68) / 0.32)
  return kick * kick * 0.11 + (1 - across * across) * REY_BOARD_CAMBER
}

export const REY_BOARD_SUPPORTS = [
  [-REY_BOARD_PAD_X, -REY_BOARD_PAD_Z],
  [ REY_BOARD_PAD_X, -REY_BOARD_PAD_Z],
  [-REY_BOARD_PAD_X,  REY_BOARD_PAD_Z],
  [ REY_BOARD_PAD_X,  REY_BOARD_PAD_Z],
] as const
