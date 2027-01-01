#!/usr/bin/env node
/**
 * The list of accepted work, and the check that a beta train carries all of it (#1063).
 *
 * "Accepted" used to live in chat, and on 24 December 2026 three accepted changes (#943, #933, #920)
 * had missed three or four betas because nothing compared a train with the list. Each accepted branch
 * is now one git ref on origin, refs/accepted/<branch>, at the exact tip that was reviewed. Only someone
 * who can push can write one, and reading the list needs no GitHub call. The issue stays the record
 * people read: `accept` and `withdraw` print the line to put on it.
 *
 *   node tools/accepted.mjs list                      every accepted branch and its tip
 *   node tools/accepted.mjs accept <branch> [<tip>]   the coordinator: accept a branch at its tip on origin; asks Nexus
 *   node tools/accepted.mjs withdraw <branch> "<why>" it is accepted no longer: dropped, or shipped under another name
 *   node tools/accepted.mjs check [<rev>]             tools/ship.sh: does this train (HEAD) carry them all?
 *
 * `accept` takes only commits that are on the branch on origin: it publishes nothing. It first reads the
 * Nexus queue (tools/nexus-collector.mjs) and refuses a branch when a job on it, or on a commit inside
 * it, reported a pass while a test in it failed and nothing inside the tip proves otherwise. That opens a
 * connection to Nexus. When Nexus takes none within five seconds, or cannot be read, it refuses too;
 * --unchecked "<why>" accepts without that check, opens no connection and says so.
 *
 * `check` exits 0 when the train carries everything, 1 when an accepted tip is missing or was taken back
 * by a revert, 2 when the list could not be read. To leave a branch behind on purpose, say so in an
 * EMPTY commit on the train, and the next train asks again:
 *   git commit --allow-empty -m "Leave the test audit for the next train" -m "Left-behind: fix/933-test-audit (waits for #1050)"
 * A parked work branch says what is left of it with the same trailer on its tip (ops/PROTOCOL.md,
 * tools/lost-work-ledger.mjs). Merged or picked onto a train, that must not excuse it, so only empty
 * commits made on the train itself count.
 * A branch rebased or changed on the way into the train has a new tip: accept that one.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readHidden } from './lib/hidden-failures.mjs'
import { ledgerFolder } from './lib/lost-work.mjs'
import { issueOf, resolveLiveBeta } from './unshipped-report.mjs'
import { previousBetaCommit } from './ship-dry.mjs'

const PREFIX = 'refs/accepted/'
const COLLECTOR = fileURLToPath(new URL('./nexus-collector.mjs', import.meta.url))
// A connection that hangs must not hang a release.
const gitOpts = (cwd, input) => ({
  cwd,
  encoding: 'utf8',
  maxBuffer: 256 << 20,
  timeout: 120_000,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  ...(input === undefined ? {} : { input }),
})
const git = (cwd, ...args) => execFileSync('git', args, gitOpts(cwd)).trim()
const gitIn = (cwd, args, input) => execFileSync('git', args, gitOpts(cwd, input))
const yes = (cwd, ...args) => { try { git(cwd, ...args); return true } catch { return false } }
const inside = (cwd, sha, target) => yes(cwd, 'merge-base', '--is-ancestor', sha, target)
const firstLine = (error) => String(error.stderr || error.message).trim().split('\n')[0]

/** Accepted branches from the text of `git ls-remote origin 'refs/accepted/*'`. */
export const parseAccepted = (text) => text.split('\n').filter((l) => l.includes(`\t${PREFIX}`)).map((line) => {
  const [sha, ref] = line.split('\t')
  const branch = ref.trim().slice(PREFIX.length)
  return { branch, sha, issue: issueOf(branch) }
})
export const readAccepted = (cwd, branch = '*') => parseAccepted(git(cwd, 'ls-remote', 'origin', `${PREFIX}${branch}`))

/** Whether `target` holds `sha`: as an ancestor, or commit by commit as the same patch. A commit this checkout lacks is not held. */
export function carries(cwd, target, sha) {
  if (inside(cwd, sha, target)) return true
  try {
    // A merge in the branch may hold work of its own, and git cherry does not look at merges.
    if (git(cwd, 'rev-list', '--merges', '--max-count=1', `${target}..${sha}`)) return false
    return !git(cwd, 'cherry', target, sha).split('\n').some((l) => l.startsWith('+'))
  } catch { return false }
}

/** Branches named by a `Left-behind: <branch> (<why>)` trailer in a git log text of trailer values. A name without a reason does not count. */
export const parseLeftBehind = (text) => new Map(text.split('\n').map((l) => /^\s*(\S+)\s+\((.+)\)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))

/** Reverts by git's own words, as [the revert, what it takes back], from thirty days before the previous beta on. One that was itself reverted takes nothing back. */
function reverts(cwd, previous, rev) {
  const pairs = [], undone = new Set(), since = Number(git(cwd, 'show', '-s', '--format=%ct', previous)) - 30 * 86_400
  for (const entry of git(cwd, 'log', '--topo-order', `--since=${since}`, '--grep=This reverts commit', '--format=%x00%H%n%B', rev).split('\0').filter(Boolean)) {
    const by = entry.slice(0, 40)
    if (!undone.has(by)) for (const m of entry.matchAll(/This reverts commit ([0-9a-f]{40})/g)) { undone.add(m[1]); pairs.push([by, m[1]]) }
  }
  return pairs
}

/** Batch-resolve commit specs to 40-char commit SHAs in one git call; missing or non-commit specs are omitted. */
function resolveCommits(cwd, specs) {
  const unique = [...new Set(specs.filter(Boolean))]
  const out = new Map()
  if (!unique.length) return out
  const lines = gitIn(cwd, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], `${unique.map((s) => `${s}^{commit}`).join('\n')}\n`).split('\n')
  for (let i = 0; i < unique.length; i++) {
    const line = lines[i]
    if (line && line.endsWith(' commit')) out.set(unique[i], line.slice(0, 40))
  }
  return out
}

/** Compute unstable patch-ids for non-merge commits in chunks (matching `git cherry`'s internal patch-id). */
function patchIds(cwd, shas) {
  const out = new Map()
  for (let i = 0; i < shas.length; i += 200) {
    const chunk = shas.slice(i, i + 200)
    const diff = gitIn(cwd, ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.renames=false', 'diff-tree', '--root', '-p', '--no-ext-diff', '--no-textconv', '--no-renames', '--format=commit %H', '--stdin'], `${chunk.join('\n')}\n`)
    if (!diff) continue
    const raw = gitIn(cwd, ['patch-id', '--unstable'], diff)
    for (const line of raw.split('\n')) {
      if (!line) continue
      const [pid, sha] = line.split(' ')
      if (pid && sha) out.set(sha, pid)
    }
  }
  return out
}

/** Pick one literal touched file path per commit (the deepest path) to pre-filter patch-id candidates; returns null if any commit changes no files. */
function anchorFilesOf(cwd, shas) {
  if (!shas.length) return []
  const raw = gitIn(cwd, ['diff-tree', '-r', '--root', '--no-renames', '--name-only', '-z', '--stdin'], `${shas.join('\n')}\n`)
  const wanted = new Set(shas), files = new Map()
  let cur = null
  for (const token of raw.split('\0')) {
    if (!token) continue
    if (wanted.has(token)) { cur = token; files.set(cur, []) }
    else if (cur) files.get(cur).push(token)
  }
  const anchors = new Set()
  for (const sha of shas) {
    const list = files.get(sha)
    if (!list?.length) return null
    let best = list[0]
    for (const f of list) if (f.length > best.length) best = f
    anchors.add(best)
  }
  return [...anchors]
}

/**
 * Load the commit DAG reachable from `roots` in one `git rev-list --parents --stdin` call.
 * Supports O(1) memoized ancestry, descendant, merge-brought (`c^1..c`), and first-parent bringer queries
 * without spawning per-ref git subprocesses.
 */
function loadCommitGraph(cwd, roots) {
  const unique = [...new Set(roots.filter(Boolean))]
  const idOf = new Map(), shaOf = [], parentsOf = [], childrenOf = []
  const intern = (sha) => {
    let id = idOf.get(sha)
    if (id === undefined) { id = shaOf.length; idOf.set(sha, id); shaOf.push(sha); parentsOf.push([]); childrenOf.push([]) }
    return id
  }
  if (unique.length) {
    const raw = gitIn(cwd, ['rev-list', '--parents', '--stdin'], `${unique.join('\n')}\n`)
    for (const line of raw.split('\n')) {
      if (!line) continue
      const parts = line.split(' ')
      const id = intern(parts[0]), ps = parentsOf[id]
      for (let i = 1; i < parts.length; i++) {
        const pid = intern(parts[i])
        ps.push(pid)
        childrenOf[pid].push(id)
      }
    }
  }
  const count = shaOf.length
  const ancCache = new Map(), descCache = new Map(), partCache = new Map(), broughtCache = new Map()

  const ancestorsOf = (startId) => {
    let seen = ancCache.get(startId)
    if (seen) return seen
    seen = new Uint8Array(count)
    if (startId !== undefined) {
      const stack = [startId]
      seen[startId] = 1
      while (stack.length) {
        const u = stack.pop()
        for (const p of parentsOf[u]) if (!seen[p]) { seen[p] = 1; stack.push(p) }
      }
    }
    ancCache.set(startId, seen)
    return seen
  }

  const descendantsOf = (startIds) => {
    const seen = new Uint8Array(count), stack = []
    for (const id of startIds) if (id !== undefined && !seen[id]) { seen[id] = 1; stack.push(id) }
    while (stack.length) {
      const u = stack.pop()
      for (const ch of childrenOf[u]) if (!seen[ch]) { seen[ch] = 1; stack.push(ch) }
    }
    return seen
  }

  const descOf = (id) => {
    let seen = descCache.get(id)
    if (!seen) { seen = descendantsOf(id === undefined ? [] : [id]); descCache.set(id, seen) }
    return seen
  }

  /** Commits in `c^1..c` (empty for root commits, `[c]` for single-parent commits, side-branch + merge for merges). */
  const broughtBy = (cId) => {
    let list = broughtCache.get(cId)
    if (list) return list
    const ps = cId === undefined ? null : parentsOf[cId]
    if (!ps || ps.length === 0) list = []
    else if (ps.length === 1) list = [cId]
    else {
      const p1Anc = ancestorsOf(ps[0]), seen = new Uint8Array(count), stack = [cId]
      list = []
      seen[cId] = 1
      while (stack.length) {
        const u = stack.pop()
        if (p1Anc[u]) continue
        list.push(u)
        for (const p of parentsOf[u]) if (!seen[p] && !p1Anc[p]) { seen[p] = 1; stack.push(p) }
      }
    }
    broughtCache.set(cId, list)
    return list
  }

  /** Commits that hold any commit brought by `c` (`partOf(sha, c)`). */
  const partOfSet = (cId) => {
    let seen = partCache.get(cId)
    if (!seen) { seen = descendantsOf(broughtBy(cId)); partCache.set(cId, seen) }
    return seen
  }

  return { idOf, shaOf, parentsOf, count, ancestorsOf, descendantsOf, descOf, broughtBy, partOfSet }
}

/** Compare a train with the list. @returns { missing, left, carried }. Throws when it cannot tell where the last beta ended. */
export function checkTrain(cwd, rev, accepted = readAccepted(cwd)) {
  const previous = previousBetaCommit(readFileSync(join(cwd, 'release-notes/betas.tsv'), 'utf8'))
  if (!previous) throw new Error('release-notes/betas.tsv names no earlier beta')
  const revSha = git(cwd, 'rev-parse', '--verify', `${rev}^{commit}`)
  const prevSha = git(cwd, 'rev-parse', '--verify', `${previous}^{commit}`)

  const leftEntries = []
  for (const entry of git(cwd, 'log', '--first-parent', '--no-merges', '--format=%x00%T %P%n%(trailers:key=Left-behind,valueonly)', `${prevSha}..${revSha}`).split('\0').filter(Boolean)) {
    const [head, ...lines] = entry.split('\n'), [tree, parent] = head.split(' ')
    const named = parseLeftBehind(lines.join('\n'))
    if (named.size && parent) leftEntries.push({ tree, parent, named })
  }
  const left = new Map()
  if (leftEntries.length) {
    const parentTrees = gitIn(cwd, ['cat-file', '--batch-check=%(objectname)'], `${leftEntries.map((e) => `${e.parent}^{tree}`).join('\n')}\n`).split('\n')
    for (let i = 0; i < leftEntries.length; i++) {
      if (parentTrees[i] === leftEntries[i].tree) for (const [branch, why] of leftEntries[i].named) if (!left.has(branch)) left.set(branch, why)
    }
  }
  if (!accepted.length) return { missing: [], left: [], carried: [] }

  const pairs = reverts(cwd, prevSha, revSha)
  const resolved = resolveCommits(cwd, [revSha, prevSha, ...accepted.map((a) => a.sha), ...pairs.flatMap(([by, c]) => [by, c])])
  const graph = loadCommitGraph(cwd, [...resolved.values()])
  const revId = graph.idOf.get(revSha), prevId = graph.idOf.get(prevSha)
  const revAnc = graph.ancestorsOf(revId), prevAnc = graph.ancestorsOf(prevId)

  const firstParentLine = []
  for (let cur = revId; cur !== undefined; cur = graph.parentsOf[cur][0]) firstParentLine.push(cur)

  /** The commit on the train's own line that brought `c`: the merge whose side branch held it, or `c` itself. */
  const bringerId = (cId) => {
    const cAnc = graph.ancestorsOf(cId)
    let len = 0
    while (len < firstParentLine.length && !cAnc[firstParentLine[len]]) len++
    if (!len) return cId
    const cDesc = graph.descOf(cId)
    let has = 0, not = len
    while (not - has > 1) {
      const middle = (has + not) >> 1
      if (cDesc[firstParentLine[middle]]) has = middle
      else not = middle
    }
    return graph.parentsOf[firstParentLine[has]][0] === cId ? cId : firstParentLine[has]
  }

  /** Whether `rev` carries `shaId`: direct ancestor, or merge-free patch-equivalent series. */
  const carriesInGraph = (shaId) => {
    if (shaId === undefined) return false
    if (revAnc[shaId]) return true
    const seen = new Uint8Array(graph.count), stack = [shaId]
    seen[shaId] = 1
    while (stack.length) {
      const u = stack.pop()
      if (graph.parentsOf[u].length > 1) return false
      for (const p of graph.parentsOf[u]) if (!revAnc[p] && !seen[p]) { seen[p] = 1; stack.push(p) }
    }
    const sha = graph.shaOf[shaId]
    const anchors = anchorFilesOf(cwd, [sha])
    if (anchors && !git(cwd, '--literal-pathspecs', 'rev-list', '--full-history', '--no-merges', '-n', '1', revSha, `^${sha}`, '--', ...anchors)) return false
    try {
      return !git(cwd, 'cherry', revSha, sha).split('\n').some((l) => l.startsWith('+'))
    } catch { return false }
  }

  const shaIds = accepted.map((a) => graph.idOf.get(resolved.get(a.sha)))
  const heldByIdx = shaIds.map((id) => carriesInGraph(id))
  const heldNonAnc = []
  for (let i = 0; i < accepted.length; i++) if (heldByIdx[i] && shaIds[i] !== undefined && !revAnc[shaIds[i]]) heldNonAnc.push(graph.shaOf[shaIds[i]])
  const targetShas = [revSha, ...new Set(heldNonAnc)]

  const shareCache = new Map()
  /** Whether `shaId` has the change of `uId`, or any of what merge `uId` brought: as that commit, or as a cherry-picked copy. */
  const sharesInGraph = (shaId, uId) => {
    if (uId === undefined || shaId === undefined) return false
    if (graph.descOf(uId)[shaId] || graph.partOfSet(uId)[shaId]) return true
    if (graph.ancestorsOf(uId)[shaId]) return false
    if (graph.parentsOf[uId].length === 0) return false
    let entry = shareCache.get(uId)
    if (!entry) {
      const headIds = graph.broughtBy(uId).filter((id) => graph.parentsOf[id].length <= 1)
      if (!headIds.length) {
        entry = { mode: 'set', matched: new Uint8Array(graph.count) }
      } else {
        const headShas = headIds.map((id) => graph.shaOf[id])
        const headPids = patchIds(cwd, headShas)
        const anchors = headPids.size === headShas.length ? anchorFilesOf(cwd, headShas) : null
        if (!anchors) {
          entry = { mode: 'fallback', bySha: new Map() }
        } else {
          const wantedPids = new Set(headPids.values())
          const uSha = graph.shaOf[uId]
          const rawCand = git(cwd, '--literal-pathspecs', 'rev-list', '--full-history', '--no-merges', ...targetShas, `^${uSha}`, '--', ...anchors)
          const candShas = rawCand ? rawCand.split('\n').filter(Boolean) : []
          if (!candShas.length) {
            entry = { mode: 'set', matched: new Uint8Array(graph.count) }
          } else {
            const candPids = patchIds(cwd, candShas)
            const hitIds = []
            for (const [cSha, pid] of candPids) {
              if (wantedPids.has(pid)) {
                const cid = graph.idOf.get(cSha)
                if (cid !== undefined) hitIds.push(cid)
              }
            }
            entry = { mode: 'set', matched: graph.descendantsOf(hitIds) }
          }
        }
      }
      shareCache.set(uId, entry)
    }
    if (entry.mode === 'set') return Boolean(entry.matched[shaId])
    if (!entry.bySha.has(shaId)) {
      const sha = graph.shaOf[shaId], uSha = graph.shaOf[uId]
      let ok = false
      try { ok = git(cwd, 'cherry', sha, uSha, `${uSha}^`).split('\n').some((l) => l.startsWith('-')) } catch { ok = false }
      entry.bySha.set(shaId, ok)
    }
    return entry.bySha.get(shaId)
  }

  // Taken back on the way here: a commit of the branch, a copy of one, or the merge that brought it. A revert
  // the accepted work holds itself is part of that work. What an earlier beta had already is the ground the work
  // stands on, not the work, unless the work holds it without the merge that brought it to the train: then it was
  // merged before, taken back in this train or an earlier one, and merging it again does not bring that part back.
  const preparedPairs = []
  for (const [by, c] of pairs) {
    const cId = graph.idOf.get(resolved.get(c))
    if (cId === undefined) continue
    const byId = graph.idOf.get(resolved.get(by))
    if (prevAnc[cId]) {
      preparedPairs.push({ byId, c, cId, cInPrev: true, cPart: graph.partOfSet(cId), bringerDesc: graph.descOf(bringerId(cId)) })
    } else {
      preparedPairs.push({ byId, c, cId, cInPrev: false })
    }
  }
  const reverted = (shaId) => {
    for (const p of preparedPairs) {
      const hit = p.cInPrev
        ? Boolean(p.cPart[shaId]) && (p.cId === shaId || !p.bringerDesc[shaId])
        : sharesInGraph(shaId, p.cId)
      if (hit && !sharesInGraph(shaId, p.byId)) return p.c
    }
    return undefined
  }

  const out = { missing: [], left: [], carried: [] }
  for (let i = 0; i < accepted.length; i++) {
    const a = accepted[i], held = heldByIdx[i], back = held ? reverted(shaIds[i]) : null
    if (left.has(a.branch) && (!held || back)) out.left.push({ ...a, why: left.get(a.branch) })
    else if (held && !back) out.carried.push(a)
    else out.missing.push({ ...a, back })
  }
  return out
}

/** Hidden test failures that speak against accepting `sha` on `branch`, and those every branch starts from: { mine, ground }. Throws when Nexus cannot be read. */
function hiddenIn(cwd, sha, branch) {
  const folder = ledgerFolder(dirname(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')))
  execFileSync(process.execPath, [COLLECTOR, '--wait', '5', '--out', join(folder, 'nexus-collector.json')], { cwd, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'ignore', 'pipe'] })
  const { rows, readAt, graph } = readHidden(cwd, folder, { within: sha })
  if (!readAt || Date.now() - readAt > 600_000) throw new Error('the record of Nexus jobs is not a new one')
  const issue = issueOf(branch), open = rows.filter((r) => r.verdict === 'open')
  let live = null
  try { live = resolveLiveBeta((cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))?.commit } catch { /* then nothing is excused */ }
  // A branch that has moved on still counts, and so does a job whose branch nobody can name any more, by its issue.
  const about = open.filter((r) => r.branch === branch || graph.contains(sha, r.tip) || (!r.branch && issue && r.issue === issue))
  // A failure on the beta or on main is every branch's starting point, and no reason to hold one of them back.
  // Branches are cut from the tip of the beta's release branch, which is the beta and its release notes.
  const onBeta = (tip) => inside(cwd, tip, live) || yes(cwd, 'diff', '--quiet', live, tip, '--', ':/', ':(top,exclude)release-notes')
  const ground = about.map((r) => ({ ...r, on: live && onBeta(r.tip) ? 'the beta' : inside(cwd, r.tip, 'origin/main') ? 'main' : null })).filter((r) => r.on), held = new Set(ground.map((r) => r.job))
  return { mine: about.filter((r) => !held.has(r.job)), ground }
}

function accept(cwd, name, tip, unchecked) {
  const branch = name.replace(/^(?:origin|refs\/heads)\//, ''), refuse = (text) => { console.error(`accepted: ${text}\nNothing was accepted.`); return 1 }
  const [onOrigin] = git(cwd, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')
  if (!onOrigin) return refuse(`there is no branch ${branch} on origin.`)
  if (!yes(cwd, 'cat-file', '-e', `${onOrigin}^{commit}`)) git(cwd, '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', 'fetch', '--quiet', 'origin', `refs/heads/${branch}`)
  const sha = tip ? git(cwd, 'rev-parse', '--verify', `${tip}^{commit}`) : onOrigin
  if (!inside(cwd, sha, onOrigin)) return refuse(`${sha.slice(0, 9)} is not on ${branch} on origin, which is at ${onOrigin.slice(0, 9)}. Push it and have it reviewed there.`)
  let said = `Not checked for hidden test failures: ${unchecked}`
  if (!unchecked) {
    console.log('Asking Nexus for hidden test failures in it.')
    let hidden
    try { hidden = hiddenIn(cwd, sha, branch) } catch (error) {
      const text = firstLine(error)
      return refuse(`${text.startsWith('Nexus unreachable') ? text : `could not check Nexus for hidden test failures (${text})`}. Try again, or accept without the check: --unchecked "<why>"`)
    }
    for (const r of hidden.ground) console.log(`Not held against this branch, it is on ${r.on} already: ${r.job} on ${r.tip.slice(0, 9)}, ${r.text}`)
    if (hidden.mine.length) {
      for (const r of hidden.mine) console.error(`accepted: Nexus job ${r.job} on ${r.tip?.slice(0, 9)}${r.branch ? ` (${r.branch})` : ''} reported a pass, ${r.cures.length ? `a ${r.failedChecks?.length ? 'check' : 'test'} failed, and somebody saw it pass at ${r.cures.join(', ')}, which ${sha.slice(0, 9)} does not hold or which is older than the failure: ${r.failedChecks?.join('; ') || r.files.join(', ') || r.text}` : r.failedChecks?.length ? `a check failed, and nobody has said it is fixed: ${r.failedChecks.join('; ')}` : r.real ? `a test failed, somebody called it real, and nobody has said it is fixed: ${r.files.join(', ') || r.text}` : `a test failed, and no pass inside ${sha.slice(0, 9)} covers it: ${r.files.join(', ') || r.text}`}`)
      return refuse(`run ${hidden.mine.length > 1 ? 'them' : 'it'} again on the branch, or say why it was no fault:\n${hidden.mine.map((r) => `  node tools/lost-work-ledger.mjs --answer ${r.job} "no fault ..."`).join('\n')}\nNo run clears a check that is not a test, or a fault somebody called real. When it passes on this branch, write "passed at <commit> ..." instead.`)
    }
    said = 'No hidden test failure in it, by the Nexus queue just now.'
  }
  const before = readAccepted(cwd, branch)[0]
  git(cwd, 'push', 'origin', `+${sha}:${PREFIX}${branch}`)
  if (readAccepted(cwd, branch)[0]?.sha !== sha) { console.error(`accepted: origin does not list ${branch} at ${sha}. Check it with: node tools/accepted.mjs list`); return 1 }
  const issue = issueOf(branch)
  console.log(`ACCEPTED ${branch} at ${sha}${onOrigin === sha ? '' : ` (the branch itself is at ${onOrigin.slice(0, 9)})`}`)
  if (before && before.sha !== sha) console.log(`It replaces ${before.sha.slice(0, 9)}, accepted before.`)
  console.log(said)
  console.log(`For ${issue ? `issue #${issue}` : 'its issue'}, one line:\nAccepted: \`${sha.slice(0, 9)}\` on \`${branch}\`, for the next beta.${unchecked ? ` ${said}.` : ''}`)
  if (issue) console.log(`And its label: gh issue edit ${issue} --add-label ready-to-merge --remove-label built-unshipped`)
  return 0
}

function main([command, ...args]) {
  const cwd = git(process.cwd(), 'rev-parse', '--show-toplevel')
  if (command === 'list') {
    const all = readAccepted(cwd)
    for (const a of all) console.log(`${a.sha.slice(0, 9)}  ${a.branch}`)
    console.log(`${all.length} accepted.`)
    return 0
  }
  if (command === 'accept' && args[0]) {
    const i = args.indexOf('--unchecked'), unchecked = i < 0 ? null : args[i + 1]
    if (i > 0 && !unchecked) { console.error('accepted: --unchecked needs its reason.'); return 2 }
    return accept(cwd, args[0], i === 1 ? null : args[1], unchecked)
  }
  if (command === 'withdraw' && args[0] && args[1]) {
    const branch = args[0].replace(/^(?:origin|refs\/heads)\//, ''), [was] = readAccepted(cwd, branch)
    if (!was) { console.error(`accepted: ${branch} is not on the list.`); return 1 }
    git(cwd, 'push', 'origin', '--delete', `${PREFIX}${branch}`)
    console.log(`WITHDRAWN ${branch}, which was accepted at ${was.sha}\nFor ${was.issue ? `issue #${was.issue}` : 'its issue'}, one line:\nWithdrawn: \`${was.sha.slice(0, 9)}\` on \`${branch}\` (${args[1]}).`)
    return 0
  }
  if (command === 'check') {
    const rev = args[0] ?? 'HEAD'
    let accepted, result
    try { accepted = readAccepted(cwd); result = accepted.length ? checkTrain(cwd, rev, accepted) : null } catch (error) {
      console.error(`TRAIN CHECK: could not read the accepted list or where the last beta ended (${firstLine(error)}). Nothing was compared.`)
      return 2
    }
    if (!result) { console.log('TRAIN CHECK: NOTHING COMPARED. The accepted list on origin is empty, so nobody has accepted anything for this train.'); return 0 }
    for (const a of result.left) console.log(`TRAIN CHECK: left behind by name: ${a.branch} at ${a.sha.slice(0, 9)} (${a.why})`)
    for (const a of result.missing) console.log(`TRAIN CHECK: MISSING ${a.branch} at ${a.sha.slice(0, 9)}${a.issue ? ` (#${a.issue})` : ''}${a.back ? `: merged, and taken back by the revert of ${a.back.slice(0, 9)}` : ''}. Merge it, or make an empty commit on the train: git commit --allow-empty -m "Leave it behind" -m "Left-behind: ${a.branch} (why)"`)
    console.log(`TRAIN CHECK: ${result.missing.length ? 'STOP' : 'OK'}, ${result.carried.length} accepted in the train, ${result.left.length} left behind by name, ${result.missing.length} missing`)
    return result.missing.length ? 1 : 0
  }
  console.error('usage: node tools/accepted.mjs list | accept <branch> [<tip>] [--unchecked "<why>"] | withdraw <branch> "<why>" | check [<rev>]\naccept asks Nexus for hidden test failures, and accepts nothing when Nexus does not answer; --unchecked does not ask.')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)))
