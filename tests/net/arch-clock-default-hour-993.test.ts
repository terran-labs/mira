/**
 * The hour in a private world where nobody ever set one (#993), as the room server alone sees it: it does not know the
 * setting, and a page leaves it out of what it sends. Nothing of the page is imported here, for that would declare it.
 */
import { expect, it } from 'vitest'
import { type Peer, Room, snapshotArchClock } from '../../server/room'
import { params } from '../../shared/params'
import { PROTOCOL_VERSION } from '../../shared/protocol'
import { RECIPE_IDS } from '../../shared/recipes'

it('tells the hour every page has there', () => {
  expect(params.get('sun.timeOfDay')).toBe(undefined)
  const room = new Room('den__01', { now: () => 1_767_312_345_000 }), peer: Peer = { send() {}, close() {} }
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, sparseWorld: true, name: 'Driver', params: { 'world.arch': true, 'terrain.look': RECIPE_IDS.indexOf('ares') } }))
  expect(room.archClock('ares')).toEqual([16.5, 0, -720])
  expect(snapshotArchClock(room.snapshot(), 'ares', true, 1_767_312_345_000)).toEqual([16.5, 0, -720])
})
