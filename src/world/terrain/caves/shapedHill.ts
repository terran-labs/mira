import type { TerrainPass } from '../generate'

/**
 * What a player shapes near a cave, for the hill the cave remembers (#542).
 *
 * Every cavern keeps a copy of the ground it was cut into, a square a good way wider than the cave, and opening its mouth
 * puts that square back (realHoles.ts). A player's hills, hollows, ponds and roads in it were gone with that: a brush did
 * nothing within 130 m of a cave, and across the square's edge it left a wall. So the copy is given what they changed.
 * Under the cave itself nothing is: that ground is held (heldGround.ts).
 */
export function shapedHillPasses(): { remember: TerrainPass; carry: TerrainPass } {
  let before: Float32Array | null = null
  return {
    remember: { name: 'cave-hills', run: data => { before = data.caverns?.length ? data.heights.slice() : null } },
    carry: {
      name: 'cave-hills-shaped', run: data => {
        if (!before) return
        const { heights, resolution: n } = data
        for (const c of data.caverns ?? []) {
          const g = c.ground
          let shaped: Float32Array | undefined
          for (let iz = 0; iz < g.nz; iz++) for (let ix = 0; ix < g.nx; ix++) {
            const at = (g.iz0 + iz) * n + g.ix0 + ix, by = heights[at] - before[at]
            if (by) (shaped ??= g.heights.slice())[iz * g.nx + ix] += by
          }
          if (shaped) c.ground = { ...g, heights: shaped }
        }
        before = null
      },
    },
  }
}
