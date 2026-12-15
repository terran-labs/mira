// tools/ship-dry.mjs: a beta skips its dry run only when nothing the room depends on changed.
// Bug caught: a beta that changes the room server, the protocol or the Workers config shipping
// without its pre-deploy dry run, or a missing ledger silently skipping it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dryRunDecision, previousBetaCommit, touchesRoom } from './ship-dry.mjs'

test('forcing wins either way', () => {
  assert.equal(dryRunDecision({ force: '1', previous: 'abc1234', changed: [] }).run, true)
  assert.equal(dryRunDecision({ force: '0', previous: 'abc1234', changed: ['server/room.ts'] }).run, false)
})

test('a room change since the previous beta runs it', () => {
  for (const file of ['server/room.ts', 'src/net/Connection.ts', 'shared/params.ts', 'wrangler.toml', 'wrangler.staging.toml']) {
    const d = dryRunDecision({ previous: 'abc1234', changed: ['src/ui/Shell.ts', file] })
    assert.equal(d.run, true, file)
    assert.match(d.reason, new RegExp(file.replace('.', '\\.')))
  }
})

test('client-only changes skip it, and say why', () => {
  const d = dryRunDecision({ previous: 'abc1234', changed: ['src/ui/Shell.ts', 'src/world/terrain/generate.ts', 'tools/release.sh', 'src/network.ts', 'docs/server/x.md'] })
  assert.equal(d.run, false)
  assert.match(d.reason, /abc1234/)
  assert.equal(dryRunDecision({ previous: 'abc1234', changed: [] }).run, false)
})

test('an unknown previous beta or diff runs it', () => {
  assert.equal(dryRunDecision({ previous: null, changed: [] }).run, true)
  assert.equal(dryRunDecision({ previous: 'abc1234', changed: null }).run, true)
})

test('touchesRoom matches folders by prefix and config files exactly', () => {
  assert.equal(touchesRoom('server/worker.ts'), true)
  assert.equal(touchesRoom('serverless/x.ts'), false)
  assert.equal(touchesRoom('wrangler.toml.bak'), false)
})

test('previousBetaCommit reads the last row of betas.tsv', () => {
  const tsv = '# header\n# version\tmilestone\tcommit\nv1\tm-1\t56b51479\tt\tid\tfp\nv2\tm-2\taebed4d01\tt\tid\tfp\n'
  assert.equal(previousBetaCommit(tsv), 'aebed4d01')
  assert.equal(previousBetaCommit('# only comments\n'), null)
  assert.equal(previousBetaCommit('v1\tm\tnot-a-hash\n'), null)
})
