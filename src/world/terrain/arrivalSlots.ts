/** Places for a room of vehicles round an arrival, nearest first: metres right of it and behind it. */
const SPACING = 7
/** Farthest a place stands from the arrival (m): 6 m inside the pad's flat ground, so every one clears its bank. */
const ARRIVAL_SLOT_RADIUS = 20
export const arrivalSlots: { x: number; z: number }[] = []
// Offset alternate rows by half a vehicle spacing, then fill outward from the centre so a small room stays together.
const rowHeight = SPACING * Math.sqrt(3) / 2
for (let row = -Math.floor(ARRIVAL_SLOT_RADIUS / rowHeight); row <= Math.floor(ARRIVAL_SLOT_RADIUS / rowHeight); row++) {
  for (let col = -Math.ceil(ARRIVAL_SLOT_RADIUS / SPACING); col <= Math.ceil(ARRIVAL_SLOT_RADIUS / SPACING); col++) {
    const x = (col + Math.abs(row % 2) / 2) * SPACING
    const z = row * rowHeight
    if (x * x + z * z <= ARRIVAL_SLOT_RADIUS * ARRIVAL_SLOT_RADIUS) arrivalSlots.push({ x, z })
  }
}
arrivalSlots.sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z))
