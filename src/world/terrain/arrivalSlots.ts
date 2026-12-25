/** Distance between neighbours (m): two trucks side by side, and one behind the other. */
const SPACING = 7

/** Places for a room of vehicles round an arrival, nearest first: metres right of it and behind it. */
export function slotsWithin(radius: number): { x: number; z: number }[] {
  const slots: { x: number; z: number }[] = []
  // Offset alternate rows by half a vehicle spacing, then fill outward from the centre so a small room stays together.
  const rowHeight = SPACING * Math.sqrt(3) / 2
  for (let row = -Math.floor(radius / rowHeight); row <= Math.floor(radius / rowHeight); row++) {
    for (let col = -Math.ceil(radius / SPACING); col <= Math.ceil(radius / SPACING); col++) {
      const x = (col + Math.abs(row % 2) / 2) * SPACING
      const z = row * rowHeight
      if (x * x + z * z <= radius * radius) slots.push({ x, z })
    }
  }
  return slots.sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z))
}

/** Farthest a place stands from the arrival (m): 6 m inside the pad's flat ground, so every one clears its bank. */
export const ARRIVAL_SLOT_RADIUS = 20
export const arrivalSlots = slotsWithin(ARRIVAL_SLOT_RADIUS)
