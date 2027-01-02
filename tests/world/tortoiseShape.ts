/** A basalt tortoise of size 1 seen from above, as discs: how far before its middle, and how wide. Its shell and feet, then the neck stretched out. */
export const TORTOISE_DISCS = [[-.2, .66], [.2, .66], [.62, .4], [.95, .24], [1.27, .16]] as const

/** The same where one stands. `body` is its pose, or any place with a way it faces. */
export const tortoiseDiscs = (body: { x: number; z: number; hx: number; hz: number }, scale: number) =>
  TORTOISE_DISCS.map(([on, r]) => ({ x: body.x + on * scale * body.hx, z: body.z + on * scale * body.hz, r: r * scale }))
