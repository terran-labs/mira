/**
 * Build mode on a phone (#542): the drive stick flies the build camera and the vehicle stays
 * parked. What must stay true:
 *  - while building, stick input reaches the camera and gives the vehicle no drive at all;
 *  - a throttle the player had latched does not keep the vehicle going while they build;
 *  - closing hands the stick back to the vehicle, and the camera stops.
 */
import { expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { TouchControls, routeStick } from '../../src/ui/TouchControls'

function controls(input: Input): TouchControls {
  // No page here: the words of the stick's hint (syncHandedness) are not what these hold.
  return Object.assign(Object.create(TouchControls.prototype), { input, steerTarget: null, syncHandedness() {} }) as TouchControls
}

it('gives the vehicle no drive from the stick while building, and gives it back on close', () => {
  const input = new Input(new EventTarget() as Window)
  const touch = controls(input)
  const moves: [number, number][] = []
  touch.steerElsewhere((x, y) => moves.push([x, y]))
  for (let t = 0; t < 30; t++) routeStick(input, (touch as unknown as { steerTarget: (x: number, y: number) => void }).steerTarget, 0.7, -0.9, t * 16)
  const s = input.poll()
  expect(s.x).toBe(0)
  expect(s.y).toBe(0)
  expect(moves.at(-1)![0]).toBeGreaterThan(0)
  expect(moves.at(-1)![1]).toBeGreaterThan(0)

  touch.steerElsewhere(null)
  // The camera was told to stop when the stick was taken back.
  expect(moves.at(-1)).toEqual([0, 0])
  routeStick(input, null, 0.7, -0.9, 1000)
  const back = input.poll()
  expect(back.x).toBeGreaterThan(0)
  expect(back.y).toBeGreaterThan(0)
})

it('lets go of a held drive when building starts', () => {
  const input = new Input(new EventTarget() as Window)
  const touch = controls(input)
  routeStick(input, null, 0, -1, 0)
  expect(input.poll().y).toBeGreaterThan(0)
  touch.steerElsewhere(() => {})
  for (let i = 0; i < 5; i++) expect(input.poll().y).toBe(0)
})
