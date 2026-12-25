/**
 * World arch (#993): what letting a driver on adds to the steps nobody drives in.
 *
 *   npx tsx tools/dev/world-arch/drive-on-time.ts [recipe:seed ...]
 *
 * RING-TIME: cutting the ring's stone for over the picture (ringOver.ts), one line for each look and
 * detail level. `first` is what the game pays, which cuts each once; `median` is of five more, with the
 * code warm. All three levels are cut in the step that builds the arch: under the entry's cover, and
 * at a crossing in the step the new ground comes in, with the vehicle held.
 *
 * MOUTH-TIME: stopping every cave mouth of a world (unseenSolids.ts), which is in that same step, beside
 * what the ground's own colliders cost there. Without arguments: every world an arch leads to, on its
 * public seed. The last line names the world with the most mouths and the dearest one.
 *
 * Nothing here is part of the game. It generates whole worlds: run it where heavy work belongs.
 */
import { registerHooks } from 'node:module'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../../src/core/physics'
import { archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import type { ArchLook } from '../../../src/world/arch/contract'
import { archDestinations } from '../../../src/world/arch/params'
import { overDeck } from '../../../src/world/arch/ringOver'
import { UnseenSolids } from '../../../src/world/arch/unseenSolids'
import { realHoleState } from '../../../src/world/terrain/caves/realHoles'
import { createTerrainColliders } from '../../../src/world/terrain/collider'
import { generateTerrain } from '../../../src/world/terrain/generate'

// The arch's glyphs are read out of the lobby's marks (archGlyphs.ts), which bring a stylesheet along.
registerHooks({ load: (url, context, next) => (/\.css(\?|$)/.test(url) ? { format: 'module', source: 'export {}', shortCircuit: true } : next(url, context)) })
const { buildArchShape } = await import('../../../src/world/arch/archShapes')

const ROUNDS = 5
const timed = (make: () => void): number => {
  const start = performance.now()
  make()
  return performance.now() - start
}
const median = (times: number[]): number => times.sort((a, b) => a - b)[times.length >> 1]

for (const look of [2, 0, 1] as ArchLook[]) {
  const shape = buildArchShape(look, { look: 2, designation: 'VELMORA-0417', wet: false, groundDrop: 3.5, ground: () => -3.5 })
  let total = 0
  for (const [level, { index, ...points }] of shape.lods.entries()) {
    const stone = new THREE.BufferGeometry()
    for (const [name, array] of Object.entries(points)) stone.setAttribute(name, new THREE.BufferAttribute(array, array.length / (points.position.length / 3)))
    stone.setIndex(new THREE.BufferAttribute(index, 1))
    let over = stone
    const first = timed(() => { over = overDeck(stone) }), again = median(Array.from({ length: ROUNDS }, () => timed(() => { overDeck(stone) })))
    const bytes = Object.values(over.attributes).reduce((sum, { array }) => sum + array.byteLength, over.index!.array.byteLength)
    total += first
    console.log(`RING-TIME look=${look} level=${level} triangles=${index.length / 3} kept=${over.index!.count / 3} upload=${(bytes / 1024).toFixed(0)}KiB first=${first.toFixed(1)}ms median=${again.toFixed(1)}ms`)
  }
  console.log(`RING-TIME look=${look} all three levels first=${total.toFixed(1)}ms`)
}

await initPhysics()
const asked = process.argv.slice(2).map(text => { const [recipe, seed] = text.split(':'); return { recipe, seed: Number(seed) } })
const lines: { name: string; mouths: number; ms: number }[] = []
for (const destination of asked.length > 0 ? asked : archDestinations(null)) {
  const name = `${destination.recipe}:${destination.seed}`
  const data = asPlayed(generateTerrain(destination.seed, archWorldSettings(destination)))
  const skins = [...realHoleState(data)?.skins.values() ?? []]
  const cells = skins.reduce((sum, { insetCells }) => sum + insetCells.cells.reduce((own, cell) => own + cell, 0), 0)
  const world = createWorld(9.81), ground = timed(() => { createTerrainColliders(world, data) })
  const times = Array.from({ length: ROUNDS + 1 }, () => {
    const unseen = new UnseenSolids(world), ms = timed(() => { unseen.stopMouths(data) })
    // Awake and with nobody on them, they open again: each round starts from the same world.
    unseen.hiding = false
    unseen.wake(null, 0)
    return ms
  })
  const first = times.shift()!, again = median(times)
  world.free()
  lines.push({ name, mouths: skins.length, ms: again })
  console.log(`MOUTH-TIME ${name} mouths=${skins.length} cells=${cells} first=${first.toFixed(1)}ms median=${again.toFixed(1)}ms ground=${ground.toFixed(0)}ms`)
}
const most = lines.reduce((a, b) => b.mouths > a.mouths ? b : a), dearest = lines.reduce((a, b) => b.ms > a.ms ? b : a)
console.log(`MOUTH-TIME most mouths: ${most.name} (${most.mouths}); dearest: ${dearest.name} (${dearest.ms.toFixed(1)}ms)`)
