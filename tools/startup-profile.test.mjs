import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WORLD_DONE_PHASE,
  buildTargetUrl,
  formatTable,
  isStartupReady,
  parseCliArgs,
  primaryFrameMs,
  resolveMode,
} from './startup-profile.mjs'

test('resolveMode selects lobby for bare/lobby URLs and world for ?autoplay URLs, with explicit --mode override', () => {
  assert.equal(resolveMode('http://127.0.0.1:5210/'), 'lobby')
  assert.equal(resolveMode('http://127.0.0.1:5210/?planet=alpine&seed=7'), 'lobby')
  assert.equal(resolveMode('http://127.0.0.1:5210/?autoplay=1'), 'world')
  assert.equal(resolveMode('http://127.0.0.1:5210/?autoplay=1&world=archipelago.8526'), 'world')
  assert.equal(resolveMode('http://127.0.0.1:5210/', 'world'), 'world')
  assert.equal(resolveMode('http://127.0.0.1:5210/?autoplay=1', 'lobby'), 'lobby')
  assert.throws(() => resolveMode('http://127.0.0.1:5210/', 'bogus'), /Invalid --mode/)
})

test('buildTargetUrl preserves query params, adds room, and appends autoplay=1 only for forced world mode', () => {
  const lobby = new URL(buildTargetUrl('http://127.0.0.1:5210/', 'lobby', 0, 1234))
  assert.equal(lobby.searchParams.get('room'), 'startup-1234-0')
  assert.equal(lobby.searchParams.has('autoplay'), false)

  const forcedWorld = new URL(buildTargetUrl('http://127.0.0.1:5210/?planet=alpine', 'world', 2, 5678))
  assert.equal(forcedWorld.searchParams.get('planet'), 'alpine')
  assert.equal(forcedWorld.searchParams.get('autoplay'), '1')
  assert.equal(forcedWorld.searchParams.get('room'), 'startup-5678-2')

  const existingAutoplay = new URL(buildTargetUrl('http://127.0.0.1:5210/?autoplay=1&world=archipelago.8526', 'world', 1, 9999))
  assert.equal(existingAutoplay.searchParams.get('autoplay'), '1')
  assert.equal(existingAutoplay.searchParams.get('world'), 'archipelago.8526')
  assert.equal(existingAutoplay.searchParams.get('room'), 'startup-9999-1')
})

test('isStartupReady waits for firstLobbyFrameMs + veil lift in lobby mode without requiring a world frame', () => {
  // Still loading behind veil: not ready yet even if galaxy drew frame 0.
  assert.equal(isStartupReady({ timing: { phases: [], firstLobbyFrameMs: 420 }, veil: 'loading' }, 'lobby'), false)
  // Veil lifted ('done' or 'ready') and lobby galaxy drew frame 0: ready, even with zero world phases.
  assert.equal(isStartupReady({ timing: { phases: [], firstLobbyFrameMs: 420 }, veil: 'done' }, 'lobby'), true)
  assert.equal(isStartupReady({ timing: { phases: [], firstLobbyFrameMs: 420 }, veil: 'ready' }, 'lobby'), true)
  // No lobby frame yet: not ready.
  assert.equal(isStartupReady({ timing: { phases: [] }, veil: 'done' }, 'lobby'), false)
})

test('isStartupReady waits for the world frame phase in world mode', () => {
  assert.equal(isStartupReady({ timing: { phases: [], firstLobbyFrameMs: 420 }, veil: 'done' }, 'world'), false)
  assert.equal(
    isStartupReady({ timing: { phases: [{ name: WORLD_DONE_PHASE, startMs: 1000, endMs: 1016, ms: 16 }] }, veil: 'done' }, 'world'),
    true,
  )
  // Legacy fallback when window.miraStartup is absent.
  assert.equal(isStartupReady({ timing: undefined, firstFrameMs: 0 }, 'world'), false)
  assert.equal(isStartupReady({ timing: undefined, firstFrameMs: 1200 }, 'world'), true)
})

test('parseCliArgs and formatTable report firstLobbyFrameMs in lobby mode and firstDrawSubmittedMs in world mode', () => {
  const lobbyCfg = parseCliArgs(['http://127.0.0.1:5210/', '--runs', '1', '--warm', '0'])
  assert.equal(lobbyCfg.mode, 'lobby')
  assert.equal(lobbyCfg.runs, 1)
  assert.equal(lobbyCfg.warm, 0)

  const lobbyRun = {
    kind: 'cold',
    load: 2.5,
    backend: 'webgpu',
    firstLobbyFrameMs: 800,
    firstDrawSubmittedMs: null,
    requests: 12,
    resources: 12,
    transfer: 512 * 1024,
    responseBytes: 512 * 1024,
    lastResourceEnd: 650,
    largest: ['200 KB /assets/main.js'],
    timing: {
      firstLobbyFrameMs: 800,
      phases: [{ name: 'fetch and run modules up to Game.ts', startMs: 0, endMs: 200, ms: 200 }],
    },
  }
  assert.equal(primaryFrameMs(lobbyRun, 'lobby'), 800)
  const lobbyMd = formatTable([lobbyRun], 'cold', { label: 'test', mode: 'lobby' })
  assert.match(lobbyMd, /### test \(lobby\), cold/)
  assert.match(lobbyMd, /firstLobbyFrameMs median 800/)
  assert.match(lobbyMd, /\| fetch and run modules up to Game\.ts \| 0 \| 200 \| 25% \|/)
  assert.doesNotMatch(lobbyMd, /NaN/)

  const worldRun = {
    ...lobbyRun,
    firstDrawSubmittedMs: 2000,
    timing: {
      firstWorldFrameMs: 2000,
      phases: [{ name: WORLD_DONE_PHASE, startMs: 1984, endMs: 2000, ms: 16 }],
    },
  }
  assert.equal(primaryFrameMs(worldRun, 'world'), 2000)
  const worldMd = formatTable([worldRun], 'cold', { label: 'test', mode: 'world' })
  assert.match(worldMd, /### test \(world\), cold/)
  assert.match(worldMd, /firstDrawSubmittedMs median 2000/)
  assert.match(worldMd, /Share of first draw/)
})
