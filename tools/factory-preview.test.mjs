import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const paseo = JSON.parse(readFileSync(new URL('../paseo.json', import.meta.url), 'utf8'))
const viteConfig = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')
const protocol = readFileSync(new URL('../ops/PROTOCOL.md', import.meta.url), 'utf8')

test('paseo.json declares solo factory-preview with local Vite and MIRA_NO_ROOM_SERVER=1 (#260)', () => {
  const fp = paseo.scripts['factory-preview']
  assert.ok(fp, 'factory-preview service must exist in paseo.json')
  assert.equal(fp.type, 'service')
  assert.match(fp.command, /\bMIRA_NO_ROOM_SERVER=1\b/)
  assert.match(fp.command, /\.\/node_modules\/\.bin\/vite\b/)
  assert.match(fp.command, /--host 127\.0\.0\.1/)
  assert.match(fp.command, /--port \$PASEO_PORT/)
  assert.match(fp.command, /--strictPort/)

  // Multiplayer game service remains available for explicit multiplayer tests on the same single slot.
  assert.equal(paseo.scripts.game?.type, 'service')
  assert.doesNotMatch(paseo.scripts.game.command, /MIRA_NO_ROOM_SERVER=1/)

  // No stale pre-rename SYN3H_NO_ROOM_SERVER flags remain in paseo.json.
  for (const [name, entry] of Object.entries(paseo.scripts)) {
    assert.doesNotMatch(entry.command, /SYN3H_NO_ROOM_SERVER/, `${name} still uses stale SYN3H_NO_ROOM_SERVER`)
  }
})

test('vite.config.ts skips room server on MIRA_NO_ROOM_SERVER and preserves broker WSS HMR (#260)', () => {
  assert.match(viteConfig, /process\.env\.MIRA_NO_ROOM_SERVER/)
  assert.match(viteConfig, /PASEO_PREVIEW_ORIGIN/)
  assert.match(viteConfig, /protocol:\s*'wss'/)
})

test('ops/PROTOCOL.md documents the single automatic M5 preview rule (#260)', () => {
  assert.match(protocol, /Single automatic M5 live preview/)
  assert.match(protocol, /factory-preview/)
  assert.match(protocol, /MIRA_NO_ROOM_SERVER=1/)
})
