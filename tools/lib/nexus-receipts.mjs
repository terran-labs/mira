import { execFileSync } from 'node:child_process'

const shaPattern = /^[0-9a-f]{40}$/
const jobPattern = /^[a-zA-Z0-9][a-zA-Z0-9._~-]{0,79}$/

export function receipt(text, id, expected) {
  const lines = [...text.matchAll(/^NEXUS SUITE (PASS|FAIL) ([0-9a-f]{40})(?=\s|$)(.*)$/gm)]
  if (lines.length !== 1 || !jobPattern.test(id)) throw Error('Expected one full suite receipt and a valid job ID')
  const [, verdict, sha, tail] = lines[0]
  if (expected && sha !== expected) throw Error('Suite SHA mismatch')
  const counts = []
  for (const [, summary] of text.matchAll(/^\s*Tests\s+(.+)$/gm)) {
    if (!/\d+ (passed|failed)/.test(summary)) continue
    counts.push([Number(summary.match(/(\d+) passed/)?.[1] ?? 0), Number(summary.match(/(\d+) failed/)?.[1] ?? 0)])
  }
  for (const [, key, n] of text.matchAll(/^[ℹ#] (pass|fail) (\d+)$/gm)) {
    counts.push(key === 'pass' ? [+n, 0] : [0, +n])
  }
  function count(i, key) {
    const explicit = tail.match(new RegExp('\\b' + key + '=(\\d+)\\b'))
    if (explicit) return Number(explicit[1])
    return counts.length ? counts.reduce((sum, pair) => sum + pair[i], 0) : null
  }
  const passed = count(0, 'passed'), failed = count(1, 'failed')
  if (verdict === 'PASS' && (failed || /\b(?:typecheck|vitest|tools)=[1-9]/.test(tail))) throw Error('Contradictory suite receipt')
  return { id, sha, verdict, passed, failed }
}

// The queue names jobs with nine digits. Only args[0] and the final receipt
// carry the full identity. Read result summaries, never copy raw logs to GitHub.
export function nexusSnapshot(hours) {
  if (!Number.isFinite(hours) || hours <= 0) throw Error('Expected positive hours')
  const script = String.raw`
import json, pathlib, sys, time, re
root = pathlib.Path.home() / 'mira-queue'
out = dict(waiting=[], running=[], results=[])
for state in out:
    folder = root / state
    if not folder.is_dir(): raise RuntimeError('Missing queue directory')
    for f in folder.glob('*suite-*.txt' if state == 'results' else '*.json'):
        try:
            if state == 'results':
                stamp = f.stat().st_mtime
                if stamp < time.time() - float(sys.argv[1])*3600: continue
                lines = f.read_text(errors='replace').splitlines()
                if not any(re.match('^NEXUS SUITE (PASS|FAIL) ', s) for s in lines): continue
                text = '\n'.join(s for s in lines if re.match(r'^(NEXUS SUITE (PASS|FAIL) |\s*Tests\s|[ℹ#] (pass|fail) )', s))
                out[state].append(dict(id=f.stem, text=text, at=stamp))
            else:
                job = json.loads(f.read_text())
                if job.get('type',job.get('kind')) == 'suite':
                    out[state].append(dict(id=job['id'], sha=job['args'][0]))
        except FileNotFoundError: pass
print(json.dumps(out))
`
  return JSON.parse(execFileSync('ssh', ['nexus', 'python3', '-I', '-', String(hours)], { input: script, encoding: 'utf8' }))
}

export function suiteIndex({ waiting = [], running = [], results = [] }) {
  const index = new Map()
  const rows = results.map((r, i) => ({ ...receipt(r.text, r.id, r.sha), at: r.at ?? i }))
    .filter(row => {
      // Older queues retained a few IDs that disagree with the final commit.
      const prefix = row.id.match(/^\d{4}-\d{6}-suite-([0-9a-f]{9})(?:~\d+)?$/)?.[1]
      return !prefix || row.sha.startsWith(prefix)
    })
  for (const row of rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))) index.set(row.sha, row)
  for (const [state, jobs] of Object.entries({ waiting, running })) {
    for (const job of jobs) {
      const id = job.id ?? job
      const sha = job.sha ?? job.args?.[0] ?? String(id).match(/suite-([0-9a-f]{40})\b/)?.[1]
      if (shaPattern.test(sha) && jobPattern.test(id)) index.set(sha, { sha, id, verdict: state })
    }
  }
  return index
}
