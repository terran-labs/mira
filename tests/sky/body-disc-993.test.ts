import { Vector3, Vector4 } from 'three/webgpu'
import { expect, it } from 'vitest'
import '../../shared/previewParams'
import { PLANETS } from '../../src/world/planets'
import { setBodyDisc, type BodyDisc, type SkyBody } from '../../src/world/sky/bodyDisc'
import { surfaceSky } from '../../src/world/sky/ephemeris'

const slot = (): BodyDisc => ({ disk: { value: new Vector4() }, light: { value: new Vector3() }, phase: { value: 0 }, color: { value: new Vector4() } })
const numbers = (s: BodyDisc) => [...s.disk.value.toArray(), ...s.light.value.toArray(), s.phase.value, ...s.color.value.toArray()]

/** The lines as they stood in Environment.ts before they moved to bodyDisc.ts. */
function asBefore(slot: BodyDisc, body: SkyBody): void {
  const INV_255 = 1 / 255
  const bd = body.direction, bl = body.light
  slot.disk.value.set(bd[0], bd[1], bd[2], Math.sin(body.radius))
  slot.light.value.set(bl[0], bl[1], bl[2])
  slot.phase.value = body.phase
  slot.color.value.set((body.color >> 16 & 255) * INV_255, (body.color >> 8 & 255) * INV_255, (body.color & 255) * INV_255, body.kind === 'neighbour' ? 2 : Number(body.parent))
}

// Every player's sky is filled here, with an arch in it or not: a planet out of its place, or of another size, phase or colour, would be seen by all.
it('gives every planet and moon of every world the disc it had before the lines moved', () => {
  const kinds = new Set<string | undefined>()
  for (const { id } of PLANETS) for (const time of [0, 1234.5, 1_798_000_000]) for (const hour of [0, 5.8, 12, 18.3]) for (const [latitude, longitude] of [[0, 0], [23, 1.1], [-18, -2.4]]) {
    const bodies = surfaceSky(id, time, hour, latitude, 30, [0, 0, 0], longitude)
    expect(bodies.length > 0, id).toBe(true)
    for (const body of bodies) {
      const now = slot(), was = slot()
      setBodyDisc(now, body); asBefore(was, body)
      expect(numbers(now), `${id} sees ${body.id}`).toEqual(numbers(was))
      kinds.add(body.kind)
    }
  }
  for (const kind of ['moon', 'parent', 'neighbour', 'moonlet']) expect(kinds.has(kind), kind).toBe(true)
})
