/**
 * What a family keeps is freed once, whoever finishes first (#1504).
 *
 * A stroke makes the next village a piece at a time, and a player who comes near meanwhile has the standing one finished in play. Both
 * keep their shapes under the same names. The bug this catches: the one put away by the other is never freed, or is freed while it is worn.
 */
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { holding, keepsake, Keepsakes, keepsakeSteps } from '../../src/world/creatures/keepsakes'

const cast = () => {
  const freed: string[] = [], keep = new Keepsakes()
  let inPlay!: ReturnType<typeof holding>
  keep.make('yetis', () => { inPlay = holding() })
  const thing = (name: string) => ({ name, dispose() { freed.push(name) } })
  const posts = (name: string, ground: string) => keepsakeSteps('posts', function* () { yield; return thing(name) }, ground)
  return { freed, keep, thing, inPlay, ahead: keep.aheadSteps('yetis', function* () { yield* posts('next', 'new ground') }), worn: posts('worn', 'old ground') }
}

for (const order of ['in play while the next is half made', 'ahead while the standing one is half made']) it(`frees every shape once: finished ${order}`, () => {
  const { freed, keep, thing, inPlay, ahead, worn } = cast()
  if (order.startsWith('in play')) {
    ahead.next()
    inPlay(() => drain(worn))
    drain(ahead)
  } else {
    inPlay(() => worn.next())
    drain(ahead)
    inPlay(() => drain(worn))
  }
  expect(freed, 'what stands is still worn, and the next one waits').toEqual([])
  expect(keep.make('yetis', () => keepsake('posts', () => thing('made in one go'), 'new ground')).name).toBe('next')
  expect(freed).toEqual(['worn'])
  keep.dispose()
  expect(freed).toEqual(['worn', 'next'])
})
