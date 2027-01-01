#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { parsePreviewManifest } from '../src/ui/previewManifest.ts'

function issueIds(list) {
  if (list === undefined) return []
  return list.split(',').map(s => {
    const id = s.trim()
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw Error('Expected comma-separated positive issue numbers')
    return Number(id)
  })
}

function read(file, previous) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    // The original preview indexed *all* issues by number. merged[].issue only held the first on each tip.
    if (previous && data && !('features' in data) && data.issues && !Array.isArray(data.issues) && data.titles) {
      data.features = Object.entries(data.issues).map(([id, sha]) => ({
        issue: /^[1-9]\d*$/.test(id) ? Number(id) : NaN, title: data.titles[id], sha,
      }))
    }
    return parsePreviewManifest(data)
  } catch (e) { throw Error(`${file}: ${e.message}`) }
}

export function checkSwap(options, next) {
  const previous = read(options.prev, true)
  const accounted = new Set([
    ...next.features.map(f => f.issue),
    ...issueIds(options['shipped-in-base']),
    ...issueIds(options['owner-dropped']),
  ])
  const lost = previous.features.filter(f => !accounted.has(f.issue))
  if (lost.length) throw Error(`Preview would lose ${lost.map(f => '#' + f.issue).join(', ')}. Keep mira-live unchanged.`)
  console.log(`mira-live OK: ${previous.commit} to ${next.commit}, ${next.features.length} issues`)
}

export const swapOptions = {
  prev: { type: 'string' }, 'shipped-in-base': { type: 'string' }, 'owner-dropped': { type: 'string' },
}

function checkFiles(options) {
  if (!options.prev || !options.next) throw Error('Required: --prev <served.json> --next <candidate.json>')
  checkSwap(options, read(options.next, false))
}

if (import.meta.main) {
  try {
    checkFiles(parseArgs({ options: { ...swapOptions, next: { type: 'string' } } }).values)
  } catch (e) { console.error(e.message); process.exitCode = 1 }
}
