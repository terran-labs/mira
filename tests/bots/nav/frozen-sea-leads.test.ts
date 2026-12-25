/**
 * Bots on a frozen sea with open leads (#892, #1019).
 *
 * Bugs these catch: a wheeled bot that never plans a route across a frozen sea (the planner read
 * the sea's rest level over the ice as open water); a route straight through a lead that opened
 * after the planner had cached its cells; and a bot afloat in the middle of a wide lead or floe
 * basin given no route at all, so it never drives out.
 *
 * The terrain mirrors ProceduralTerrain's contract on a frozen sea: `heightAt` is the ice top (the
 * sea level on solid ice, below it in a lead), `liquidLevelAt` is the sea level everywhere,
 * `liquidKindAt` is 'water' only in a lead, and each lead plan bumps `seaLeadRevision`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../../shared/params'
import { createNavigator } from '../../../src/bots/nav'
import { ExplorationMap } from '../../../src/bots/nav/explore'
import { seaLevel } from '../../../src/world/seaLevel'
import '../../../src/world/water/params'
import { GROUND, synthetic } from './fixtures'

/** One open lead, 120 m across and 240 m long, in the middle of a 512 m frozen sea. */
const inLead = (x: number, z: number) => Math.abs(x) < 60 && Math.abs(z) < 120

function frozenSea(open: { lead: boolean }) {
  const sea = seaLevel()
  const lead = (x: number, z: number) => open.lead && inLead(x, z)
  let revision = open.lead ? 1 : 0
  const t = synthetic(512, (x, z) => lead(x, z) ? sea - 5 : sea, { wrapSize: 512 })
  Object.assign(t, {
    liquidLevelAt: () => sea,
    liquidHeightAt: (x: number, z: number) => lead(x, z) ? sea : -Infinity,
    liquidKindAt: (x: number, z: number) => lead(x, z) ? 'water' : null,
    seaLeadRevision: () => revision,
  })
  return { t, openLead() { open.lead = true; revision++ }, closeLead() { open.lead = false; revision++ } }
}

/** Every point along the route, every 2 m, is out of the lead. */
function staysOnIce(points: readonly { x: number; z: number }[]): void {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2)
    for (let k = 0; k <= n; k++) {
      const x = a.x + (b.x - a.x) * k / n, z = a.z + (b.z - a.z) * k / n
      expect(inLead(x, z), `route at ${x.toFixed(1)}, ${z.toFixed(1)}`).toBe(false)
    }
  }
}

describe('bots on a frozen sea', () => {
  let was: unknown
  beforeEach(() => { was = params.get('world.seaFrozen')?.value; params.set('world.seaFrozen', true) })
  afterEach(() => { params.set('world.seaFrozen', was as boolean) })

  it('plans across the ice and round an open lead', () => {
    const { t } = frozenSea({ lead: true })
    const nav = createNavigator(t)
    const route = nav.route({ x: -150, z: 0 }, { x: 150, z: 0 }, GROUND)
    expect(route?.reached).toBe(true)
    staysOnIce(route!.points)
    nav.dispose()
  })

  it('goes round a lead that opened after the planner first looked', () => {
    const { t, openLead } = frozenSea({ lead: false })
    const nav = createNavigator(t)
    expect(nav.route({ x: -150, z: 0 }, { x: 150, z: 0 }, GROUND)?.reached).toBe(true)
    openLead()
    const route = nav.route({ x: -150, z: 0 }, { x: 150, z: 0 }, GROUND)
    expect(route?.reached).toBe(true)
    staysOnIce(route!.points)
    nav.dispose()
  })

  it('stops counting a cell as ground to explore while a lead is open over it', () => {
    const { t, openLead, closeLead } = frozenSea({ lead: false })
    const map = new ExplorationMap(t, { points: [] })
    // Two cell centres seen: one the lead opens over, one it never reaches.
    map.visit(32, 32); map.visit(224, 224)
    expect(map.visitedFraction()).toBeGreaterThan(0)
    const share = map.visitedFraction() / 2
    openLead()
    // The seen cell under the lead is no longer ground, and neither are its neighbours in the water.
    expect(map.visitedFraction()).toBeGreaterThan(share)
    expect(map.visitedFraction()).toBeLessThan(2 * share)
    closeLead()
    expect(map.visitedFraction()).toBeCloseTo(2 * share, 9)
  })

  it('gives a bot afloat in the middle of a wide lead a way out onto the ice', () => {
    const { t } = frozenSea({ lead: true })
    const nav = createNavigator(t)
    const route = nav.route({ x: 0, z: 0 }, { x: 150, z: 0 }, GROUND)
    expect(route).not.toBeNull()
    const first = route!.points[0]
    expect(inLead(first.x, first.z) && !(first.x === 0 && first.z === 0)).toBe(false)
    expect(route!.points.some(p => !inLead(p.x, p.z))).toBe(true)
    nav.dispose()
  })
})
