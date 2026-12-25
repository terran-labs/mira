import type { CreatureGrid, CreatureMember, CreatureWorld, GroupSpec } from './plan'

interface Bank {
  x: number; z: number; hx: number; hz: number
}

export interface DrinkingPlace extends Bank {
  /** Start of the last straight walk down the bank, still on the ordinary walkability grid. */
  approach: number
}

/** Work in metres along the fall line. The wet edge usually lies between grid centres. */
function bankAt(world: CreatureWorld, x: number, z: number, cell: number): Bank | undefined {
  const { ground, water } = world
  const dx = ground(x - cell, z) - ground(x + cell, z)
  const dz = ground(x, z - cell) - ground(x, z + cell)
  const length = Math.sqrt(dx * dx + dz * dz)
  if (!(length > 0)) return
  const hx = dx / length, hz = dz / length
  let dry = 0, wet = 2 * cell
  if (ground(x + hx * wet, z + hz * wet) >= water) return
  for (let i = 0; i < 9; i++) {
    const d = (wet + dry) / 2
    if (ground(x + hx * d, z + hz * d) < water) wet = d
    else dry = d
  }
  return { x: x + hx * dry, z: z + hz * dry, hx, hz }
}

function stand(world: CreatureWorld, spec: GroupSpec, bank: Bank, member: CreatureMember, stop: number,
  reach: number, lead: boolean): DrinkingPlace | undefined {
  const { ground, water } = world
  const { species, scale } = member.spec
  const { hx, hz } = bank
  const step = member.legs[stop].path.ahead
  // Leave the toe on the bank even on the side where the last step lands ahead.
  const front = Math.max(...species.legs.map((leg, i) => leg.footX + (step?.foot === i ? step.by : 0)))
  const x = bank.x - hx * (front + .05) * scale, z = bank.z - hz * (front + .05) * scale
  const at = (along: number, side = 0) => ground(x + (along * hx - side * hz) * scale, z + (along * hz + side * hx) * scale) - water
  const depth = -at(reach)
  if (!(depth >= (lead ? .052 : .01) && depth <= .398)) return
  const high = at(0)
  if (!(high > 0 && high < .225 * scale)) return
  for (const [i, leg] of species.legs.entries()) {
    const forward = leg.footX + (step?.foot === i ? step.by : 0)
    const h = at(forward, leg.footZ)
    if (!(h > 0) || Math.abs(high - h) > spec.maxSlope * scale * Math.sqrt(forward ** 2 + leg.footZ ** 2)) return
  }
  // The whole turn back inland must fit, including the hind hooves as they swing towards the water.
  const radius = species.radius * scale
  if (world.clear && !world.clear(x, z, radius + .25)) return
  for (const side of [-.16, .16]) if (!(at(.43, side) > 0)) return
  const approach = 1.5 + radius
  let last = high
  for (let i = 1; i <= 8; i++) {
    const d = i * approach / 8, ax = x - d * hx, az = z - d * hz
    const h = ground(ax, az) - water
    if (!(h > 0) || Math.abs(h - last) > spec.maxSlope * approach / 8 || (world.clear && !world.clear(ax, az, radius))) return
    last = h
  }
  return { x, z, hx, hz, approach }
}

/**
 * Search outwards from the old stop. An entire family needs a strip of shore, not just
 * one good point. Each animal faces down its own bank, with neighbours along the contour.
 */
export function* drinkingPlaces(world: CreatureWorld, spec: GroupSpec, g: CreatureGrid,
  members: CreatureMember[], arriving: number): Generator<DrinkingPlace[]> {
  const reach = spec.shallows
  if (!reach) return
  const old = members[0].legs[arriving].path
  const ox = old.x[old.n - 1], oz = old.z[old.n - 1]
  const banks: Bank[] = []
  for (let k = 0; k < g.shore.length; k++) {
    if (g.shore[k] !== g.cell) continue
    const x = g.corner[0] + (k % g.n + .5) * g.cell, z = g.corner[1] + (Math.floor(k / g.n) + .5) * g.cell
    if ((x - ox) ** 2 + (z - oz) ** 2 > spec.reach ** 2) continue
    const bank = bankAt(world, x, z, g.cell)
    if (bank) banks.push(bank)
  }
  const distance = (p: Bank) => (p.x - ox) ** 2 + (p.z - oz) ** 2
  banks.sort((a, b) => distance(a) - distance(b))
  const options = members.map((m, i) => banks.flatMap(bank => stand(world, spec, bank, m, arriving, reach, i === 0) ?? []))
  const radii = members.map(m => m.spec.species.radius * m.spec.scale)
  const gap = .2
  const width = radii.reduce((sum, r) => sum + 2*r, 0) + gap*(members.length - 1)
  const tried: DrinkingPlace[] = [], nearby: DrinkingPlace[][] = []
  for (const lead of options[0]) {
    const row = [lead]
    for (let i = 1; i < members.length; i++) {
      let best: DrinkingPlace | undefined, score = Infinity
      for (const p of options[i]) {
        const dx = p.x - lead.x, dz = p.z - lead.z
        const side = dz * lead.hx - dx * lead.hz, back = dx * lead.hx + dz * lead.hz
        if (Math.abs(side) > 4 || Math.abs(back) > .75 || p.hx * lead.hx + p.hz * lead.hz < .8) continue
        if (row.some((q, j) => Math.abs((p.z - q.z) * lead.hx - (p.x - q.x) * lead.hz) < radii[i] + radii[j] + gap)) continue
        const value = side * side + back * back
        if (value < score) { score = value; best = p }
      }
      if (!best) break
      row.push(best)
    }
    if (row.length !== members.length) continue
    // One blocked approach can spend every walk trial on the same few
    // metres of shore. Try another family-width first, keeping the closer
    // rows in reserve for a lake with only a narrow strip of usable bank.
    if (tried.some(p => (lead.x - p.x) ** 2 + (lead.z - p.z) ** 2 < width * width)) {
      nearby.push(row)
      continue
    }
    tried.push(lead)
    yield row
  }
  yield* nearby
}
