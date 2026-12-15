import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TERRAIN_CACHE_ROOTS, computeTerrainCacheHash } from './lib/terrain-cache-hash.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('terrain cache hash covers all of src/world and shared and invalidates on planetRecipes or new file edits (#706)', () => {
  assert.ok(TERRAIN_CACHE_ROOTS.includes('src/world'))
  assert.ok(TERRAIN_CACHE_ROOTS.includes('shared'))
  assert.ok(TERRAIN_CACHE_ROOTS.includes('package-lock.json'))

  const repoHashA = computeTerrainCacheHash(REPO)
  const repoHashB = computeTerrainCacheHash(REPO)
  assert.match(repoHashA, /^[0-9a-f]{16}$/)
  assert.equal(repoHashA, repoHashB)

  const fixture = mkdtempSync(join(tmpdir(), 'mira-terrain-hash-test-'))
  try {
    cpSync(join(REPO, 'src/world'), join(fixture, 'src/world'), { recursive: true })
    cpSync(join(REPO, 'shared'), join(fixture, 'shared'), { recursive: true })
    cpSync(join(REPO, 'tests/world/sharedTerrain.ts'), join(fixture, 'tests/world/sharedTerrain.ts'))
    cpSync(join(REPO, 'package-lock.json'), join(fixture, 'package-lock.json'))

    const baseline = computeTerrainCacheHash(fixture)
    assert.equal(baseline, repoHashA)

    // Editing a recipe constant in src/world/planetRecipes.ts MUST change the cache key.
    const recipesPath = join(fixture, 'src/world/planetRecipes.ts')
    const origRecipes = readFileSync(recipesPath, 'utf8')
    writeFileSync(recipesPath, origRecipes + '\n// recipe constant tweak\n')
    const afterRecipeEdit = computeTerrainCacheHash(fixture)
    assert.notEqual(afterRecipeEdit, baseline, 'editing src/world/planetRecipes.ts must invalidate the terrain cache key')

    // Restoring planetRecipes.ts restores the exact baseline key.
    writeFileSync(recipesPath, origRecipes)
    assert.equal(computeTerrainCacheHash(fixture), baseline)

    // Adding a brand-new module anywhere under src/world/ MUST change the key automatically.
    const newModule = join(fixture, 'src/world/futureGeology.ts')
    writeFileSync(newModule, 'export const EXTRA_RELIEF = 1\n')
    assert.notEqual(computeTerrainCacheHash(fixture), baseline, 'adding a new module under src/world must invalidate the cache key')
    rmSync(newModule)

    // Editing shared/params.ts MUST also change the key.
    const paramsPath = join(fixture, 'shared/params.ts')
    const origParams = readFileSync(paramsPath, 'utf8')
    writeFileSync(paramsPath, origParams + '\n// shared param tweak\n')
    assert.notEqual(computeTerrainCacheHash(fixture), baseline, 'editing shared/params.ts must invalidate the cache key')
    writeFileSync(paramsPath, origParams)
    assert.equal(computeTerrainCacheHash(fixture), baseline)

    // A dependency upgrade (package-lock.json changes) MUST change the key: terrain generation
    // runs on installed packages the source roots do not show.
    const lockPath = join(fixture, 'package-lock.json')
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    lock.packages[''].version = `${lock.packages[''].version ?? '0.0.0'}-upgrade`
    writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
    assert.notEqual(computeTerrainCacheHash(fixture), baseline, 'a dependency upgrade must invalidate the cache key')
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
