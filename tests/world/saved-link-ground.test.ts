/**
 * An existing world link must open on the ground it opened on in v26.12.2307 (#827).
 *
 * Bug this catches: a change to shared terrain code moves the ground under links and saves already
 * in players' hands. It happened in v26.12.2309 (#816): new river banks applied to every Alpine
 * revision 2 world, with nothing to mark which worlds were made before them.
 *
 * The hashes are from release/beta-3524. Never update one to make this pass. New ground gets a
 * setting that is off for existing worlds, with its own row in shared/worldLinkVersion.ts.
 */
import { createHash } from 'node:crypto'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyWorldLink } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** The first 12 digits of the SHA-256 of the sealed height grid. The collider is built from it. */
const SAVED: ReadonlyArray<[link: string, hash: string]> = [
  ['alpine.894493~terrain.alpineRevision=2', 'fd24bf036490'],
  ['alpine.42~terrain.alpineRevision=2', 'd4e86d5ceff5'],
  ['alpine.8526~terrain.alpineRevision=2', 'a09081ff8ac0'],
  ['archipelago.8526', '999672d5bb07'],
  ['ice.1', '865678a7ffe9'],
]

const defaults = params.snapshot('world')
beforeEach(() => params.applySnapshot(defaults, 'preset'))
afterAll(() => params.applySnapshot(defaults, 'preset'))

it.each(SAVED)('%s opens on its saved ground', (link, hash) => {
  expect(applyWorldLink(link)).not.toBeNull()
  const data = generateTerrain(Number(/\.(\d+)/.exec(link)![1]), currentTerrainSettings())
  sealSeam(data)
  const { buffer, byteOffset, byteLength } = data.heights
  expect(createHash('sha256').update(new Uint8Array(buffer, byteOffset, byteLength)).digest('hex').slice(0, 12)).toBe(hash)
})
