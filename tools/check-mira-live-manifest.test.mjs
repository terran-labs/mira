import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const feature = issue => ({ issue, title: 'Preview ' + issue, sha: 'abc1234' })
const build = { base: 'abcdef0', commit: '123abcd', builtAt: '2027-01-01T04:43:04Z', features: [feature(1), feature(2), feature(3)] }
function workspace(t) {
  const cwd = mkdtempSync(join(process.cwd(), '.manifest-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const save = (name, data) => writeFileSync(join(cwd, name), JSON.stringify(data))
  const run = (tool, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(tool, import.meta.url)), ...args], { cwd, encoding: 'utf8' })
  function check(prev, next, ...args) {
    save('prev', prev)
    save('next', next)
    return run('check-mira-live-manifest.mjs', '--prev', 'prev', '--next', 'next', ...args)
  }
  return { cwd, run, check, save }
}

test('names every lost issue even when they share a tip and a new issue replaces them', t => {
  const { check } = workspace(t)
  const next = { ...build, features: [feature(3), feature(4)] }
  const result = check(build, next)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /#1, #2/)
  assert.equal(check(build, next, '--shipped-in-base', '1', '--owner-dropped', '2').status, 0)
  assert.equal(check(build, next, '--owner-dropped', '1, 2').status, 0)
  assert.equal(check(build, next, '--owner-dropped', '1,2x').status, 1)
  assert.equal(check(build, { ...build, features: [feature(2), feature(1), feature(3), feature(4)] }).status, 0)
})

test('validates both inputs and refuses empty, duplicate or malformed features', t => {
  const { check } = workspace(t)
  for (const changes of [
    { base: null }, { commit: 'HEAD' }, { builtAt: '2026-02-30T01:00:00Z' }, { builtAt: 'today' },
    { features: [] }, { features: [feature(0)] }, { features: [feature(1), feature(1)] },
    { features: [{ ...feature(1), title: ' ' }] }, { features: [{ ...feature(1), sha: '' }] },
  ]) {
    assert.equal(check({ ...build, ...changes }, build).status, 1)
    assert.equal(check(build, { ...build, ...changes }, '--owner-dropped', '1,2,3').status, 1)
  }
})

test('uses every legacy issue as the baseline but requires features on new builds', t => {
  const { check } = workspace(t)
  const old = { ...build, features: undefined, issues: { 1: 'abcdef0', 4: 'abcdef0' }, titles: { 1: 'One', 4: 'Four' } }
  assert.match(check(old, build).stderr, /#4/)
  assert.equal(check(old, build, '--shipped-in-base', '4').status, 0)
  assert.match(check(build, old).stderr, /features/)
  assert.match(check({ ...old, features: [feature(1)] }, build).stderr, /disagree/)
})

test('generates a guarded candidate from merged revisions and rejects a tip outside the build', t => {
  const { cwd, save, run } = workspace(t)
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q')
  function commit(title) {
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-q', '--allow-empty', '-m', title)
    return git('rev-parse', 'HEAD')
  }
  const base = commit('base')
  const sha = commit('feature')
  const tip = commit('build')
  const missing = commit('unmerged')
  git('switch', '-q', '--detach', tip)
  mkdirSync(join(cwd, 'dist'))
  save('prev', build)
  const generate = () => run('mira-live-manifest.mjs', '--base', base, '--merged', 'rows', '--prev', 'prev')
  save('rows', build.features.map(f => ({ ...f, sha: missing })))
  assert.match(generate().stderr, /must be merged/)
  save('rows', [{ ...feature(1), sha }])
  assert.match(generate().stderr, /#2, #3/)
  save('rows', build.features.map(f => ({ ...f, sha })))
  const result = generate()
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(readFileSync(join(cwd, 'dist/preview-manifest.json'), 'utf8'))
  assert.equal(data.commit, tip)
  assert.equal(data.features.length, 3)
})
