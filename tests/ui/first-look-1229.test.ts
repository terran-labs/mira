// Issue #1229. Bug caught: on an upright phone "Now playing" stood across the face of the animal a link had brought the
// visitor to, for as long as a first look lasts.
import { describe, expect, it } from 'vitest'
import { LINK_HOLD_MOVE, linkCameraHold } from '../../src/core/linkCamera'
import { FIRST_LOOK, FirstLook } from '../../src/ui/firstLook'

/** A visit with the real hold of a link's picture on a camera that does nothing. */
function visit(link = true) {
  const shown: string[] = [], look = new FirstLook<string>(text => shown.push(text))
  const camera = { armHeld: true, holdArm() {}, holdLine() {}, releaseArm() {} }, hold = linkCameraHold(camera)
  if (link) { hold.take({ heading: 0 }, 0); look.stands = () => hold.held }
  /** The vehicle is at the start and `moved` metres from it for a while. */
  const spend = (seconds: number, seen = true, moved = 0) => { for (let t = 0; t < seconds; t += .1) { hold.step(.1, 1, moved, 0); look.update(.1, seen) } }
  return { shown, look, spend, camera }
}

describe('the first look at whoever a link leads to (#1229)', () => {
  it('has no notice across it until the visitor drives off, and nothing waits after that', () => {
    const { shown, look, spend } = visit()
    look.tell('Now playing')
    spend(FIRST_LOOK / 2)
    expect(shown).toEqual([])
    spend(1, true, LINK_HOLD_MOVE + 1)
    expect(shown).toEqual(['Now playing'])
    look.tell('Robin left', 4)
    expect(shown).toEqual(['Now playing', 'Robin left'])
  })

  // Bug caught: a phone shows only the newest notice, so "Robin joined" from long ago hid the title for all but half a second.
  it('is followed by the title on top, and by no line about the room that is old by then', () => {
    const { shown, look, spend } = visit()
    look.tell('Now playing'); look.tell('Robin joined', 4); spend(5)
    look.tell('Kim joined', 4); look.tell('Kim left', 4); spend(1)
    spend(1, true, LINK_HOLD_MOVE + 1)
    expect(shown).toEqual(['Kim joined', 'Kim left', 'Now playing'])
  })

  it('ends when the visitor looks round', () => {
    const { shown, look, spend, camera } = visit()
    look.tell('Now playing'); spend(1)
    camera.armHeld = false; spend(.2)
    expect(shown).toEqual(['Now playing'])
  })

  it('ends by itself for a visitor who touches nothing, and the time behind the cover does not count', () => {
    const { shown, look, spend } = visit()
    look.tell('Now playing')
    spend(FIRST_LOOK * 2, false)
    expect(shown).toEqual([])
    spend(FIRST_LOOK + 1)
    expect(shown).toEqual(['Now playing'])
  })

  it('is no part of an ordinary visit', () => {
    const { shown, look } = visit(false)
    look.tell('Now playing')
    expect(shown).toEqual(['Now playing'])
  })
})
