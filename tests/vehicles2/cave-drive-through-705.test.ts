/**
 * Every wheeled vehicle drives in through every kind of cave mouth, at both ends of a through-cave,
 * at Moon, Mars and Earth gravity, and keeps moving (#705, #720).
 *
 * The bug this catches: a mouth a vehicle cannot drive into, such as one perched metres above a
 * steep approach (#720: 40 of 146 mouths on 14 worlds once blocked some vehicle).
 *
 * This holds one cave of each kind. Every mouth on all 14 swept worlds is the report
 * `npx tsx tools/cave-drive-report.ts`: it took most of this file's 210 seconds, a seventh of the
 * whole suite, to repeat the same fault on more worlds (#933). Run the report after a change to
 * cave placement, aprons or approaches.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics } from '../../src/core/physics'
import { GRAVITIES, faultsFor, kindOf, mouths, seaOnly } from './caveDriveScenarios'

beforeAll(initPhysics)

describe('every wheeled vehicle drives in through every kind of cave mouth (#705, #720)', () => {
  const all = mouths()
  it('the worlds hold the mouth kinds', () => {
    for (const k of ['cavern', 'through-tunnel', 'volcano-chamber', 'lava-tube', 'spring-outlet', 'submarine cave', 'coastal grotto', 'burrow']) {
      expect(all.some(m => kindOf(m.cave) === k), k).toBe(true)
    }
  })
  for (const g of GRAVITIES) {
    it(`at ${g} m/s²`, () => {
      // Sea caves and grottos exist only on ocean worlds, at Earth gravity, and full of water;
      // driven dry they are held at the gravity they are found in.
      const faults = faultsFor(all.filter(m => g === 9.81 || !seaOnly(m.cave)), g)
      expect(faults, faults.join('\n')).toEqual([])
    }, 300_000)
  }
})
