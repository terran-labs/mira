#!/usr/bin/env node
// Only run in the preview assembly checkout, against a private staged dist.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { parsePreviewManifest } from '../src/ui/previewManifest.ts'
import { checkSwap, swapOptions } from './check-mira-live-manifest.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const resolve = ref => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
const json = file => JSON.parse(readFileSync(file, 'utf8'))

try {
  const { values } = parseArgs({ options: { ...swapOptions, base: { type: 'string' }, merged: { type: 'string' } } })
  if (!values.base || !values.merged || !values.prev) throw Error('Required: --base <beta> --merged <rows.json> --prev <served.json>')
  const commit = resolve('HEAD')
  const base = resolve(values.base)
  if (existsSync('dist/build.json') && json('dist/build.json').commit !== commit) throw Error('Staged build differs from HEAD')
  const manifest = parsePreviewManifest({ base, commit, builtAt: new Date().toISOString(), features: json(values.merged) })
  // Merge messages can name only one of several issues or omit them entirely. Verify the assembly ledger against Git.
  git('merge-base', '--is-ancestor', base, commit)
  for (const feature of manifest.features) {
    feature.sha = resolve(feature.sha)
    if (feature.sha === base || git('merge-base', feature.sha, commit) !== feature.sha
      || git('merge-base', feature.sha, base) === feature.sha) {
      throw Error(`#${feature.issue} must be merged into HEAD and ahead of the beta base`)
    }
  }
  checkSwap(values, manifest)
  const next = 'dist/preview-manifest.json'
  writeFileSync(next, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  console.log(`Wrote ${next}`)
} catch (e) { console.error(e.message); process.exitCode = 1 }
