import { describe, expect, it } from 'vitest'
import { horizonSky, horizonToward } from '../../src/world/sky/horizonSky'

// #644: a cavern's rock takes the sky its mouth looks at. A mouth facing the sun must get the
// sun-side horizon, one facing away the far side's, and one across the side colour.
describe('the horizon a direction looks at', () => {
  it('is the sun side, the far side or the side, by the direction', () => {
    horizonSky.toward = [1, 0.5, 0.2]; horizonSky.away = [0.1, 0.2, 0.6]; horizonSky.side = [0.4, 0.4, 0.4]
    horizonSky.sunX = 1; horizonSky.sunZ = 0
    const out: [number, number, number] = [0, 0, 0]
    const near = (got: number[], want: number[]) => { for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(want[i], 6) }
    near([...horizonToward(1, 0, out)], [1, 0.5, 0.2])
    near([...horizonToward(-3, 0, out)], [0.1, 0.2, 0.6])
    const side = horizonToward(0, 1, out)
    for (let i = 0; i < 3; i++) expect(side[i]).toBeCloseTo(horizonSky.side[i], 6)
  })
})
