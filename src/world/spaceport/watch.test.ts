import { expect, it } from 'vitest'
import { flightAt, hopperAt } from './schedule'
import { canonical, portSite } from './site'
import { buildWatch } from './watch'
import { PIN } from './flight'

it('puts the pins on the arms at a late join and crosses the short way to town', () => {
  const town = { x: -588, y: 9, z: -736 }
  const site = portSite({ x: -656, y: 16, z: 564 }, 0, 2048, town, 129)
  const watch = buildWatch(site, 'middle', () => 0)
  for (const t of [302, 75, 1199, 4, 10]) {
    const flights = [flightAt(t, 0), flightAt(t, 1)]
    watch.fly(flights, .5)
    watch.cross(hopperAt(t, site))
    if (t === 75) {
      expect(watch.hopper.position.z).toBe(748)
      expect(canonical(site, watch.hopper.position)).toEqual(town)
    }
    const { ship, arms } = watch.rigs[0]
    if (t === 4 || t === 10) expect(arms[1].position.y).toBeCloseTo(ship.position.y + PIN)
    expect(ship.position.y).toBe(flights[0].y)
  }
})
