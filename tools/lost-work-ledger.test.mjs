// The lost work ledger (#1063): each kind of red row, what counts as a wake, and that a plain run changes nothing.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { asksFrom, judgeAsks, parseAnswer, quotedOn, standingOf } from './lib/ledger-asks.mjs'
import { hiddenFailures, readHidden } from './lib/hidden-failures.mjs'
import { droppedLines, issuesIn, judge, labelsFor, localLine, nudgesFor, parkedLines, triage } from './lib/ledger-judge.mjs'
import { page } from './lib/ledger-page.mjs'
import { threadsFrom, worktreesFrom } from './lost-work-ledger.mjs'

const NOW = Date.parse('2026-12-24T18:41:00Z'), H = 3_600_000
const branch = (over = {}) => ({ branch: 'origin/fix/11-thing', sha: 'a'.repeat(40), tip: 'aaaaaaaaa', at: NOW - 6 * H, issue: 11, title: 'A thing', labels: ['built-unshipped'], state: 'built-unshipped', tracked: true, beta: null, next: null, ahead: 2, ...over })
const thread = (over = {}) => ({ id: 'builder-1', title: '#11 A thing', status: 'idle', archived: false, last: NOW - 5 * H, cwd: '/repo', account: 'acct', model: 'claude-opus-5-6', tasks: [], titleIssues: issuesIn(over.title ?? '#11 A thing'), taskIssues: [], children: 0, heartbeat: null, question: false, watches: [], ...over })
const record = (over = {}) => ({ now: NOW, problems: [], beta: { version: 'v26.12.2402', at: NOW - H, train: 'release/beta-3537' }, branches: [], accepted: [], worktrees: [], threads: [], accounts: {}, jobs: [], ...over })
const only = (over) => { const { rows } = judge(record(over)); assert.equal(rows.length, 1, JSON.stringify(rows)); return rows[0] }
const kinds = (row) => row.reasons.map((r) => r.kind)

test('red: a branch with commits and no state label', () => {
  const row = only({ branches: [branch({ labels: [], state: 'OPEN, NO STATE LABEL', tracked: false })], threads: [thread({ status: 'running' })] })
  assert.equal(row.level, 'red')
  assert.deepEqual(kinds(row), ['no-state'])
  assert.deepEqual(labelsFor([row]), [11])
})

// Bug: #1008 sat idle after a successful turn, labelled, for hours, and every check called it healthy.
test('red: a labelled branch whose thread is idle with nothing due to wake it, and what does count as a wake', () => {
  const level = (over, more = {}) => only({ branches: [branch()], threads: [thread(over), ...(more.others ?? [])], ...more.record }).level
  assert.equal(level({}), 'red')
  assert.equal(level({ status: 'closed' }), 'red')
  assert.equal(only({ branches: [branch()] }).reasons[0].text, 'No thread has this issue.')
  assert.equal(level({ last: NOW - H / 6 }), 'watch')
  assert.equal(level({ status: 'running' }), 'ok')
  assert.equal(level({ heartbeat: { next: NOW + H } }), 'ok')
  const held = (at, kind = 'deadline') => ({ tasks: [{ id: 't', text: 'Hold', status: 'blocked', wake: { kind, at } }] })
  assert.equal(level(held(NOW + H)), 'ok')
  assert.equal(level({ question: true }), 'owner')
  assert.match(only({ branches: [branch()], threads: [thread(held(null, 'moonrise'))] }).reasons[0].text, /Wake unknown/)
  // Waiting for a thread that has itself stopped is not a wake; waiting for a working one is.
  const child = (status) => thread({ id: 'child', title: 'Helper', titleIssues: [], status })
  assert.equal(level({ watches: ['child'] }, { others: [child('closed')] }), 'red')
  assert.equal(level({ watches: ['child'] }, { others: [child('running')] }), 'ok')
  // A reminder on an account with nothing left wakes nobody.
  const spent = { record: { accounts: { acct: [{ scope: 'weekly_model_opus', percent: 100, at: NOW }] } } }
  assert.equal(level({ heartbeat: { next: NOW + H } }, spent), 'red')
  assert.equal(level({ heartbeat: { next: NOW + H }, model: 'claude-fable-5-2' }, spent), 'ok')
})

// The coordinator, 24 December 2026: parked means somebody wrote down what is left.
test('parked: labelled later, or a branch whose tip says what is left; built-unshipped alone is not parked', () => {
  assert.equal(only({ branches: [branch({ labels: ['later'], state: 'later' })] }).level, 'parked')
  const row = only({ branches: [branch({ left: 'phone frames, then review' })] })
  assert.deepEqual([row.level, row.reasons[0].text], ['parked', 'Parked on purpose. Left: phone frames, then review.'])
  assert.equal(only({ branches: [branch({ labels: [], state: 'OPEN, NO STATE LABEL', tracked: false, left: 'review' })] }).level, 'red')
})

// The coordinator, 24 December 2026: one line on the issue parks one branch at one tip, for two weeks at most.
test('parked: a line on the issue, by somebody who can write here, for that tip only; and rescue copies of closed issues', () => {
  const said = (body, association = 'OWNER') => parkedLines([{ body, by: 'freed', at: NOW - H, association }])
  const [line] = said('(AI Generated)\n\nTwo branches:\n- Parked: `aaaaaaaaa` on `fix/11-thing` (kept: the work is on beta (another branch))\nand so on')
  assert.deepEqual([line.tip, line.branch, line.why], ['aaaaaaaaa', 'fix/11-thing', 'kept: the work is on beta (another branch)'])
  assert.deepEqual([said('Parked: `aaaaaaaaa` on `fix/11-thing`'), said('Parked: `aaaaaaaaa` on `fix/11-thing` (x)', 'NONE'), said('It was Parked: `aaaaaaaaa` on `fix/11-thing` (x)')], [[], [], []])
  const closed = { labels: [], state: 'ISSUE CLOSED, BRANCH UNMERGED', tracked: false }
  for (const over of [closed, {}]) assert.equal(only({ branches: [branch({ ...over, parked: line })] }).level, 'parked')
  assert.match(only({ branches: [branch({ parked: line })] }).notes[0], /^freed wrote that on the issue /)
  assert.deepEqual([only({ branches: [branch({ parked: { ...line, at: NOW - 15 * 24 * H } })] })].map((r) => [r.level, /more than 14 days ago/.test(r.reasons[0].text)]), [['watch', true]])
  assert.equal(only({ branches: [branch({ ...closed, branch: 'origin/rescue/11-attempt' })] }).level, 'parked')
  assert.equal(only({ branches: [branch({ ...closed })] }).level, 'red')
  assert.equal(only({ branches: [branch({ branch: 'origin/rescue/11-attempt', labels: [], state: 'OPEN, NO STATE LABEL', tracked: false })] }).level, 'red')
})

test('triage gathers red rows under the thread that last held them, with what it would take to wake it', () => {
  const { rows } = judge(record({ branches: [branch(), branch({ branch: 'origin/fix/11-b' }), branch({ branch: 'origin/fix/12-c', issue: 12 })], threads: [thread()], accounts: { acct: [{ scope: 'weekly', percent: 100, at: NOW }] } }))
  const [first, last] = triage(rows)
  assert.deepEqual([first.thread.id, first.thread.account, first.thread.model, first.thread.spent, first.rows.length], ['builder-1', 'acct', 'claude-opus-5-6', 'allowance', 2])
  assert.deepEqual([last.thread, last.rows.map((r) => r.issue)], [null, [12]])
})

test("the owner's requests: one row each, answered by an issue that moves, a recorded answer, or red after an hour", () => {
  const said = (n, text, at = NOW - 5 * H) => ({ key: `abcd1234:${n}`, at, text, thread: 'Factory', threadId: 'builder-1' })
  const pads = 'The lily pads should smoothly move around when vehicles get close to them.'
  const { asks, skipped } = asksFrom([said(1, pads), said(2, pads), said(3, 'From the kite thread, a note about the kite string.'), said(4, 'Just switched you to the blue kite account, carry on flying.'), said(5, 'Yes.'),
    said(6, 'Horns should stay on for as long as the key is pressed.'), said(7, 'Please paint the third windmill a warmer red.'), said(8, 'What is the status of the windmill right now?'), said(9, 'Make the snow deeper on the north side please.', NOW - H / 2)])
  assert.deepEqual([asks.length, asks[0].also.length, skipped], [5, 1, { relayed: 1, housekeeping: 1, short: 1 }])
  const quoted = quotedOn(asks, [{ number: 1051, text: `He said:\n> The lily pads should smoothly move around when vehicles get close to them!` }, { number: 1039, text: '"horns should stay on for as long as the key is pressed"' }])
  assert.deepEqual(quoted, { 'abcd1234:1': [1051], 'abcd1234:6': [1039] })
  const issues = new Map([[1051, { state: 'OPEN', labels: [] }], [1039, { state: 'CLOSED', labels: [] }]])
  const verdict = judge(record({ threads: [thread({ last: NOW - H })] }))
  const level = (answers = {}) => Object.fromEntries(judgeAsks({ asks, quoted, answers, threads: [thread({ last: NOW - H })], now: NOW, standing: standingOf(issues, verdict.rows, verdict.attention) }).map((r) => [r.key.split(':')[1], r.level]))
  // On an issue nobody works on is not an answer (#1051 had no builder); shipped is.
  assert.deepEqual(level(), { 1: 'red', 6: 'done', 7: 'red', 8: 'watch', 9: 'watch' })
  assert.equal(level({ 'abcd1234:7': 'not work: superseded' })[7], 'done')
  assert.equal(level({ 'abcd1234:7': '#1039' })[7], 'done')
  assert.equal(parseAnswer('maybe later'), null)
})

test('a coordinator that lists every issue is nobody working on them', () => {
  assert.equal(only({ branches: [branch()], threads: [thread({ title: 'Factory', titleIssues: [], taskIssues: [11], children: 150, status: 'running' })] }).level, 'red')
  assert.equal(only({ branches: [branch()], threads: [thread({ title: 'A lead', titleIssues: [], taskIssues: [11], status: 'running' })] }).level, 'ok')
})

// Bug: #943, #933 and #920 were accepted in chat and missed three or four betas.
test('red: an accepted tip that is not on the newest beta, and one whose tip was never named', () => {
  const accepted = (over) => ({ branch: 'fix/11-thing', sha: 'a'.repeat(40), issue: 11, seenAt: null, onBeta: false, inTrain: false, ...over })
  const b = branch({ labels: ['ready-to-merge'], state: 'ready-to-merge' })
  assert.deepEqual([only({ branches: [b], accepted: [accepted()] })].map((r) => [r.level, ...kinds(r)]), [['red', 'accepted-left']])
  assert.equal(only({ branches: [b], accepted: [accepted({ seenAt: NOW - H / 2 })] }).level, 'watch')
  assert.equal(only({ branches: [b], accepted: [accepted({ seenAt: NOW - 2 * H })] }).level, 'red')
  assert.equal(only({ branches: [b], accepted: [accepted({ inTrain: true })] }).level, 'ok')
  assert.equal(only({ branches: [b], accepted: [accepted({ onBeta: true })] }).level, 'done')
  assert.match(only({ branches: [branch({ sha: 'b'.repeat(40), tip: 'bbbbbbbbb' })], accepted: [accepted()] }).notes[0], /moved since you accepted it/)
  const unnamed = only({ branches: [b] })
  assert.deepEqual([unnamed.level, ...kinds(unnamed)], ['red', 'accepted-unnamed'])
  // Bug: the page printed a git push here, which went past accept and its check for hidden failures.
  assert.equal(unnamed.next, `node tools/accepted.mjs accept fix/11-thing ${'a'.repeat(40)}`)
})

// Bug: 18 threads waited for a stand-down to be lifted, and nothing said its time had passed.
test('red: a hold past its end, unless the thread is awake again', () => {
  const over = { tasks: [{ id: 't', text: 'Wait for the go', status: 'blocked', wake: { kind: 'deadline', at: NOW - 3 * H } }] }
  const row = only({ threads: [thread(over)] })
  assert.deepEqual([row.level, ...kinds(row)], ['red', 'hold-over'])
  assert.equal(only({ threads: [thread({ ...over, status: 'running' })] }).level, 'watch')
})

test('red: work on one disk only, until it is an hour old at most or copied', () => {
  const tree = (over) => ({ path: '/wt/11', branch: 'fix/11-thing', head: 'c'.repeat(40), unpushed: 2, newestCommit: NOW - 3 * H, files: 0, newestEdit: null, issue: 11, backedUp: null, ...over })
  const row = only({ worktrees: [tree()] })
  assert.deepEqual([row.level, ...kinds(row)], ['red', 'one-disk'])
  assert.equal(only({ worktrees: [tree({ unpushed: 0, files: 3, newestEdit: NOW - 3 * H })] }).level, 'red')
  assert.equal(only({ worktrees: [tree({ newestCommit: NOW - H / 2 })] }).level, 'watch')
  assert.equal(only({ worktrees: [tree({ backedUp: 'pushed to rescue/11' })] }).level, 'done')
  // The repository is public: no row hands out a push, not even the rescue's own, which waits for the coordinator.
  const next = (over) => only({ worktrees: [tree(over)] }).next
  assert.match(next({ push: 'ready' }), /can push it, when the coordinator says so/)
  assert.equal(next({ push: 'held', heldBecause: 'it adds a file named like a secret' }), 'Not to be pushed as it is: it adds a file named like a secret.')
  for (const push of ['ready', undefined]) assert.doesNotMatch(next({ push, pushCommand: 'node x/tools/local-rescue.mjs --push --only fix/11-thing' }), /--push|git push/)
})

// Bug: a branch kept on this Mac on purpose stopped all new work, and only a push or a deletion could clear it (#1073).
test('parked: work on this Mac only, by a line that says why and names the bundle that holds its tip', () => {
  const head = 'c'.repeat(40), bundle = 'mira-rescue/2026-12-24/repo-11/155444-ccccccccc.bundle', line = (reason, at = NOW - H) => localLine({ tip: 'ccccccccc', branch: 'fix/11-thing', why: reason, by: 'someone', at, issue: 11 })
  const good = 'local on purpose: a probe that breaks the build; bundle `155444-ccccccccc.bundle`'
  const row = (over) => only({ worktrees: [{ path: '(no worktree) fix/11-thing', branch: 'fix/11-thing', head, unpushed: 2, newestCommit: NOW - 30 * H, files: 0, untracked: 0, newestEdit: null, issue: 11, backedUp: null, bundled: 'commits bundled Dec 24, 3:00 PM', bundle, parked: line(good), heads: [head], ...over }] })
  assert.deepEqual([row().level, row().reasons[0].text, row().next], ['parked', 'On this Mac only, on purpose. a probe that breaks the build', ''])
  const stays = { files: { files: 1, newestEdit: NOW - 30 * H }, 'new files': { untracked: 1, newestEdit: NOW - 30 * H }, old: { parked: line(good, NOW - 15 * 24 * H) }, 'another bundle': { parked: line(good.replace('155444', '101010')) }, 'another tip in it': { heads: ['d'.repeat(40)] }, 'nobody could ask': { heads: null }, 'an unreadable worktree': { path: '/wt/11', unread: true } }
  for (const [name, over] of Object.entries(stays)) { assert.equal(row(over).level, 'red', name); assert.match(row(over).notes.join(), /does not park it: /, name) }
  // The row hands out the line, and that line parks nothing until somebody has written a reason into it.
  const [, handed] = /parks it: Parked: `c{9}` on `fix\/11-thing` \((.*)\)$/.exec(row({ parked: null }).notes.at(-1))
  assert.deepEqual([line(handed), line(handed.replace('<why>', 'a probe for the frame count')).why], [null, 'a probe for the frame count'])
  // Bug: a worktree git could not read has no count of files, and passed for one without any.
  const read = (unreadable) => worktreesFrom({ version: 1, goodAt: new Date(NOW).toISOString(), unreadable, rows: [{ path: '/wt/11', branch: 'fix/11-thing', head, unpushed: 2, files: 0, untracked: 0 }] })[0].unread
  assert.deepEqual([read([{ path: '/wt/11', why: 'fatal' }]), read([])], [true, false])
  // Any other Parked line is about a branch on GitHub, and a closed place is never spoken of.
  assert.equal(line('kept for reference'), null)
  assert.deepEqual([row({ closed: true }).level, row({ closed: true }).next], ['watch', 'Nothing: it is held on purpose.'])
})

// Bug: 17 branches deleted on purpose, each in a bundle first, stopped all new work, and nothing could say they were dropped.
test('done: work somebody dropped, by a line that names the bundle, once its branch is gone from GitHub', () => {
  const head = 'c'.repeat(40), read = (body, association = 'OWNER') => droppedLines([{ body, by: 'someone', at: NOW - 30 * 24 * H, association }])
  const line = { ...read('Dropped: `ccccccccc` on `rescue/11-thing` (the merged version replaced it; bundle `closed-1224.bundle`)')[0], issue: 11 }
  assert.deepEqual([line.why, line.file], ['the merged version replaced it', 'closed-1224.bundle'])
  const row = (over) => only({ worktrees: [{ path: '/wt/11', branch: null, head, unpushed: 1, newestCommit: NOW - 30 * H, files: 0, untracked: 0, newestEdit: null, issue: 11, backedUp: null, bundled: null, bundle: null, dropped: line, still: null, droppedHeads: ['d'.repeat(40), head], ...over }] })
  // A decision to drop has no end: this line is a month old.
  assert.deepEqual([row().level, row().reasons[0].text, row().next], ['done', 'Dropped on purpose. the merged version replaced it', 'The worktree can go: the bundle holds its commits.'])
  assert.match(row({ branch: 'fix/11-other' }).notes[0], /rescue\/11-thing is gone from GitHub\. Here the branch is called fix\/11-other\./)
  const stays = { 'still on GitHub': { still: 'rescue/11-thing is still on GitHub' }, 'another tip in it': { droppedHeads: ['d'.repeat(40)] }, 'nobody could ask': { droppedHeads: null }, files: { files: 1, newestEdit: NOW - 30 * H }, 'new files': { untracked: 1, newestEdit: NOW - 30 * H }, 'an unread worktree': { unread: true } }
  for (const [name, over] of Object.entries(stays)) { assert.equal(row(over).level, 'red', name); assert.match(row(over).notes.join(), /does not settle it: /, name) }
  assert.deepEqual([row({ closed: true }).level, row({ closed: true }).next], ['watch', 'Nothing: it is held on purpose.'])
  // The row of a deleted branch hands out the line, which settles nothing until somebody has written the reason into it.
  const handed = /settles it: (Dropped: .*)$/.exec(row({ dropped: null, deleted: true, branch: 'fix/11-thing', bundle: 'mira-rescue/2026-12-24/x/155444-ccccccccc.bundle' }).notes.find((n) => /settles it/.test(n)))[1]
  assert.deepEqual([read(handed).length, read(handed.replace('<why>', 'the merged version replaced it'))[0].file], [0, '155444-ccccccccc.bundle'])
  // This repository is public: a stranger's line, a release branch, and a file that is more than a name settle nothing.
  const said = (branch, file) => `Dropped: \`ccccccccc\` on \`${branch}\` (the merged version replaced it; bundle \`${file}\`)`
  assert.deepEqual([read(said('fix/11-thing', 'a.bundle'), 'NONE'), read(said('release/beta-3547', 'a.bundle')), read(said('main', 'a.bundle')), read(said('origin/main', 'a.bundle')), read(said('origin/release/beta-1', 'a.bundle')), read(said('refs/remotes/origin/release/beta-1', 'a.bundle')), read(said('remotes/origin/release/beta-1', 'a.bundle')), read(said('fix/11-thing', '../a.bundle')), read(said('fix/11-thing', '*.bundle')), read(said('fix/11-thing', '$(id).bundle'))].flat(), [])
  // Bug: a name as `git branch -r` prints it is on no list of GitHub's, so it passed for a branch that is gone.
  assert.deepEqual(['origin/', 'refs/heads/', 'refs/remotes/origin/', 'remotes/origin/'].map((front) => read(said(`${front}fix/11-thing`, 'a.bundle'))[0].branch), Array(4).fill('fix/11-thing'))
})

test('the local rescue file counts once it has worked, and an edit after the copy is not backed up', () => {
  const iso = (at) => new Date(at).toISOString()
  const file = (over, row) => ({ version: 1, at: iso(NOW), goodAt: iso(NOW - H / 2), ok: true, rows: [{ path: '/wt/11', branch: null, head: 'c', unpushed: 0, pushedTo: null, files: 2, newestEdit: iso(NOW - 2 * H), copiedTo: 'private', copiedAt: iso(NOW - H), ...row }], ...over })
  assert.match(worktreesFrom(file(), NOW)[0].backedUp, /copied/)
  assert.equal(worktreesFrom(file({}, { newestEdit: iso(NOW) }), NOW)[0].backedUp, null)
  assert.equal(worktreesFrom(file({}, { unpushed: 1 }), NOW)[0].backedUp, null)
  assert.equal(worktreesFrom(file({ goodAt: null }), NOW), null)
  // A copy leaves some files out, by name. Those exist nowhere else, so the row is not finished.
  const partly = only({ worktrees: worktreesFrom(file({}, { skipped: { secretLike: ['notes.key'], buildOutput: 3 } }), NOW).map((w) => ({ ...w, issue: 11 })) })
  assert.deepEqual([partly.level, partly.notes[0]], ['watch', 'Never copied, and nothing else will save them: notes.key.'])
  // Bug: files in a place the rescue never opens were on no page, and a row whose other files are copied said it was done.
  const shut = (row) => worktreesFrom(file({}, { skipped: { places: { '/wt/11/.runtime': { files: 4, bytes: 9, newestEdit: iso(NOW) } } }, ...row }), NOW).map((w) => ({ ...w, issue: 11 }))
  const behind = only({ worktrees: shut() })
  assert.deepEqual([behind.level, behind.notes, shut()[0].copied === null], ['watch', ['4 files in .runtime, never opened and never copied.'], false])
  // Their date counts only where nothing else dates the row: notes written all day must not keep a lost commit looking new.
  assert.deepEqual([shut({ files: 0, untracked: 4, newestEdit: null, copiedAt: null })[0].newestEdit, shut({ unpushed: 1, lastCommitAt: iso(NOW - 9 * H), newestEdit: null })[0].newestEdit], [NOW, null])
  // Bug: a worktree with nothing left but copies of closed files was red, with the advice to commit and push them.
  const theirs = (row) => only({ worktrees: worktreesFrom(file({}, { skipped: { closedCopies: 2 }, ...row }), NOW).map((w) => ({ ...w, issue: 11 })) })
  for (const row of [theirs({ copiedAt: null, newestEdit: null }), theirs(), behind]) assert.equal(row.level, 'watch')
  assert.deepEqual([theirs({ copiedAt: null }).next, theirs().notes], ['Nothing: what is left there must not be committed.', ['2 files here are copies of files of a closed place, never copied.']])
  // Beside files that were copied they are easily overlooked: the row is not done.
  assert.deepEqual([theirs({ files: 5 }).level, theirs({ files: 5 }).notes.length], ['watch', 1])
  assert.deepEqual([theirs({ files: 5 }), theirs()].map((r) => r.reasons[0].text.split(/, copied| not/)[0]), ['3 files', 'On this disk only: 2 changed files'])
  const mixed = theirs({ files: 5, copiedAt: null })
  assert.deepEqual([mixed.level, mixed.next], ['red', 'Ask the coordinator before anybody commits from /wt/11: 2 of its files must not leave this Mac.'])
  assert.equal(only({ worktrees: shut({ files: 6, copiedAt: null }) }).next, 'Commit and push from /wt/11, or drop it. 4 of its files must stay out of the commit.')
  // Browser test output is left out of a copy by rule. A row that has some is not done, and one with nothing else asks nobody to commit it.
  const pictures = (row) => only({ worktrees: worktreesFrom(file({}, { skipped: { testOutput: { '/wt/11/output/playwright': { files: 2, bytes: 9 } } }, ...row }), NOW).map((w) => ({ ...w, issue: 11 })) })
  assert.deepEqual([pictures({ files: 5 }).level, pictures({ files: 5 }).notes], ['watch', ['2 files of browser test output in output/playwright, never copied.']])
  assert.match(pictures({ files: 5 }).reasons[0].text, /^3 files, copied/)
  const alone = pictures({ copiedAt: null, newestEdit: null })
  assert.deepEqual([alone.level, alone.next], ['watch', 'Look through it, then delete it when nobody needs it.'])
  assert.equal(pictures({ files: 5, copiedAt: null }).level, 'red')
  // What git ignores is named, a few and a count, and holds no row open.
  const ignores = only({ worktrees: worktreesFrom(file({}, { skipped: { ignored: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], secretLike: [] } }), NOW).map((w) => ({ ...w, issue: 11 })) })
  assert.deepEqual([ignores.level, ignores.notes], ['done', ['Ignored by git, so not copied: a, b, c, d, e, 2 more.']])
  assert.equal(worktreesFrom(null, NOW), null)
  // Bug: a branch made to keep a worktree's commit listed the same work twice. One without a worktree still counts.
  const both = file({}, { head: 'a'.repeat(40) }), kept = (head) => ({ ...both.rows[0], path: null, branch: 'keep/11-thing', head })
  const ready = { unpushed: 1, push: 'ready', heldBecause: null }, tree = { ...both.rows[0], unpushed: 1, push: 'held', heldBecause: 'no branch checked out' }
  const one = worktreesFrom({ ...both, rows: [tree, { ...kept('a'.repeat(40)), ...ready }, { ...kept('a'.repeat(40)), branch: 'tmp/x', push: 'held' }, kept('b'.repeat(40))] }, NOW)
  assert.deepEqual(one.map((w) => w.path), [tree.path, '(no worktree) keep/11-thing'])
  // Commits that only a stash or a tag holds: each its own row, by its commit, because the next stash moves every number up.
  const only_ = (ref, head) => ({ ...kept(head), branch: null, ref, unpushed: 1, files: 0, lastCommitAt: iso(NOW - 3 * H) })
  const loose = worktreesFrom({ ...both, rows: [only_('stash@{0}', 'd'.repeat(40)), only_('refs/tags/cinema/x', 'e'.repeat(40))] }, NOW)
  assert.deepEqual(loose.map((w) => w.path), ['(no worktree) stash@{0}', '(no worktree) refs/tags/cinema/x'])
  assert.deepEqual(judge(record({ worktrees: loose })).rows.map((r) => r.key).sort(), [`disk:${'d'.repeat(40)}`, `disk:${'e'.repeat(40)}`])
  // Bug: the worktree's row said "held, no branch checked out" of a branch that was ready to push.
  assert.deepEqual([one[0].branch, one[0].push, one[0].heldBecause], ['keep/11-thing', 'ready', null])
})

test('red: a finished Nexus job whose thread has not worked since', () => {
  const job = { job: 'j1', thread: 'builder-1', state: 'passed', endedAt: NOW - H, issue: 11, branch: null }
  assert.deepEqual(kinds(only({ threads: [thread()], jobs: [job] })), ['job-untold'])
  assert.equal(judge(record({ threads: [thread({ last: NOW - H / 2 })], jobs: [job] })).rows.length, 0)
  assert.equal(judge(record({ threads: [thread()], jobs: [{ ...job, state: 'replaced' }] })).rows.length, 0)
})

// Bug: Nexus called 132 jobs passed in two days although a test in them had failed. #1004's was one of them.
test('red: a job that reported a pass while a test failed, until a later pass of the same files or a word about it', () => {
  const FILE = 'tests/world/arrive-in-daylight-1004.test.ts'
  const failed = { job: '1224-093409-run-3c2d797ad', issue: 1004, branch: null, tip: 'c'.repeat(40), state: 'failed', rc: 0, endedAt: NOW - 8 * H, name: '1004-tests', text: 'rc=0, but tests failed', tests: ['tests/world'], failedTests: [FILE], passedTests: [], meantToFail: null }
  const pass = (over) => ({ ...failed, job: 'later', state: 'passed', endedAt: NOW - H, tip: 'd'.repeat(40), failedTests: [], passedTests: ['tests/a.test.ts', FILE], ...over })
  const verdict = (jobs, more = {}) => hiddenFailures(jobs, { proves: () => true, ...more })[0].verdict
  assert.equal(verdict([failed]), 'open')
  assert.equal(verdict([failed, pass()]), 'passed')
  assert.equal(verdict([failed, pass({ passedTests: ['*'] })]), 'passed')
  // None of these is a pass of that work: another file, a run before it, one that only names the file, one that failed too, a record without the field.
  for (const over of [{ passedTests: ['tests/a.test.ts'] }, { endedAt: NOW - 9 * H }, { tests: [FILE], passedTests: [] }, { state: 'failed' }, { passedTests: undefined }]) assert.equal(verdict([failed, pass(over)]), 'open', JSON.stringify(over))
  assert.equal(verdict([failed, pass()], { proves: () => false }), 'open')
  // Nobody knows which files failed, as when the log was cut: every file the command names must pass, or everything.
  assert.equal(verdict([{ ...failed, failedTests: [] }, pass()]), 'open')
  assert.equal(verdict([{ ...failed, failedTests: [], tests: [FILE, 'tests/b.test.ts'] }, pass()]), 'open')
  assert.equal(verdict([{ ...failed, failedTests: [], tests: [FILE] }, pass()]), 'passed')
  assert.equal(verdict([{ ...failed, failedTests: [] }, pass({ passedTests: ['*'] })]), 'passed')
  const meant = { ...failed, meantToFail: 'should fail' }
  assert.equal(verdict([meant]), 'meant')
  assert.equal(verdict([meant], { settled: { [failed.job]: 'real: it failed for another reason' } }), 'open')
  assert.equal(verdict([failed], { settled: { [failed.job]: 'proof of the old code' } }), 'settled')
  assert.deepEqual(hiddenFailures([{ ...failed, rc: 1 }], { proves: () => true }), [])
  // A browser check that failed: no suite proves it fixed, and only somebody's word clears it. A typecheck is proved by a typecheck.
  const check = { ...failed, failedTests: [], failedChecks: ['FAIL the lobby opened black'] }
  assert.deepEqual([verdict([check, pass({ passedTests: ['*'] })]), verdict([{ ...check, meantToFail: 'WANT_FAIL=1' }]), verdict([check], { settled: { [failed.job]: 'passed: seen in the browser' } })], ['open', 'open', 'settled'])
  assert.match(judge(record({ hidden: hiddenFailures([check], { proves: () => true }) })).rows[0].reasons[0].text, /a check failed, and nobody has said it is fixed: FAIL the lobby opened black/)
  assert.deepEqual([[FILE], ['typecheck'], ['*']].map((passedTests) => verdict([{ ...failed, failedTests: ['typecheck'] }, pass({ passedTests })])), ['open', 'passed', 'passed'])
  // A thread working on it does not make it green.
  const shown = (jobs, more = {}) => judge(record({ hidden: hiddenFailures(jobs, { proves: () => true, ...more }), threads: [thread({ title: '#1004 x', status: 'running' })], branches: [branch({ branch: 'origin/feat/1004-daylight', sha: failed.tip, tip: 'ccccccccc', issue: 1004 })] }))
  const here = { ...failed, branch: 'feat/1004-daylight' }, { rows, stopped } = shown([here]), row = rows.find((r) => r.key.startsWith('hidden:'))
  assert.deepEqual([row.level, ...kinds(row), row.branch, stopped], ['red', 'hidden-failure', 'feat/1004-daylight', true])
  assert.match(row.reasons[0].text, /^Reported pass, test failed, no later pass: tests\/world\/arrive/)
  // Words that may excuse it are shown and stop nobody (the coordinator, 24 December), but they settle nothing: it is still open.
  const perhaps = { ...here, mayBeMeant: 'without the fix' }, amber = shown([perhaps]), said = shown([perhaps], { settled: { [failed.job]: 'real: the fix does not work' } })
  assert.deepEqual([amber.stopped, said.stopped, verdict([perhaps]), verdict([{ ...perhaps, failedChecks: ['FAIL black'] }])], [false, true, 'open', 'open'])
  // Bug: a fault that somebody had called real went green when its file passed without the test that had failed (#925). Only an answer clears it.
  const cured = shown([here, pass()], { settled: { [failed.job]: 'real: the contact is not cured' } }), stays = cured.rows.find((r) => r.key.startsWith('hidden:'))
  assert.deepEqual([stays.level, stays.reasons[0].text], ['red', `Reported pass, test failed, somebody called it real, and nobody has said it is fixed: ${FILE}.`])
  assert.match(stays.notes.join(' '), /Job later passed the same file later. That does not clear it/)
  assert.equal(verdict([failed, pass()], { settled: { [failed.job]: 'passed: the test is back and passes' } }), 'settled')
  // Bug: a true fault, written on its issue with what is left, stopped the whole lane for days (the coordinator, 24 December 2026).
  const parked = (why, over = {}, label = 'built-unshipped', fault = here) => judge(record({ hidden: hiddenFailures([fault, pass()], { proves: () => true, settled: { [failed.job]: 'real: not cured' } }), threads: [thread()],
    branches: [branch({ branch: 'origin/feat/1004-daylight', sha: failed.tip, tip: 'ccccccccc', issue: 1004, labels: [label], parked: { tip: 'ccccccccc', why, by: 'freed', at: NOW - H, ...over } })] })), told = (v) => [v.stopped, v.rows.find((r) => r.key.startsWith('hidden:')).level, v.headline]
  for (const why of [`held until ${failed.job} is cured`, `left: ${FILE}, then a drive.`]) assert.deepEqual(told(parked(why)), [false, 'watch', 'New work may start. 1 known fault parked'], why)
  assert.deepEqual([parked('held until the light is right'), parked(`not ${failed.job}~2`), parked(failed.job, { at: NOW - 15 * 24 * H }), parked(failed.job, {}, 'needs-owner'),
    // Written before that test failed, so it means another fault; and a word anybody may write.
    parked(`left: ${FILE}`, { at: NOW - 9 * H }), parked('left: typecheck, then review', {}, 'built-unshipped', { ...here, failedTests: ['typecheck'] })].map((v) => told(v)[1]), Array(6).fill('red'))
  // Bug: a mark the collector had refused, because something beside the proof failed too, was amber.
  const refused = shown([{ ...here, mayBeMeant: 'echo WANT_FAIL=$?' }]), note = refused.rows.find((r) => r.key.startsWith('hidden:')).notes.join(' ')
  assert.equal(refused.stopped, true); assert.match(note, /The mark was not taken/); assert.doesNotMatch(note, /may have been meant/)
  const unsure = amber.rows.find((r) => r.key.startsWith('hidden:'))
  assert.deepEqual([unsure.level, unsure.reasons[0].text], ['watch', `Unmarked failure, may be deliberate: ${FILE}.`])
  assert.match(unsure.notes.join(' '), /may have been meant to fail: "without the fix"/)
})

test('lost work stops new work after two hours, and a run that could not see never says go', () => {
  const verdict = (over) => judge(record(over))
  assert.equal(verdict({}).headline, 'New work may start')
  assert.equal(verdict({ branches: [branch({ at: NOW - H })], threads: [thread({ last: NOW - H })] }).headline, 'New work may start')
  assert.equal(verdict({ branches: [branch()], threads: [thread()] }).headline, 'New work is stopped: 1 red row older than two hours')
  assert.equal(verdict({ branches: [branch({ labels: ['built-unshipped', 'later'] })] }).stopped, false)
  assert.equal(verdict({ treesAt: NOW - H, nexusAt: NOW - H }).headline, 'New work may start')
  // Bug: commits of a work branch were saved by nobody and shown nowhere, because a scratch worktree had closed it.
  assert.equal(verdict({ scratched: 2 }).headline, '2 work branches hold commits on this Mac only that nobody saves, so this line is red. The local rescue names them. New work may start')
  assert.equal(verdict({ lost: 1 }).headline, '1 saved archive is gone, changed or without its second copy, so this line is red. The local rescue names it. New work may start')
  assert.equal(verdict({ treesAt: NOW - 7 * H, nexusAt: null }).headline, 'New work may start, but this page has no recent reading of the worktrees or the Nexus jobs')
  // The coordinator, 24 December: past a day without a look at the worktrees, nobody can say nothing is lost.
  const day = (over) => { const v = verdict({ nexusAt: NOW, ...over }); return [v.stopped, v.headline] }
  assert.deepEqual(day({ treesAt: NOW - 23.9 * H }), [false, 'New work may start, but this page has no recent reading of the worktrees'])
  assert.deepEqual(day({ treesAt: NOW - 25 * H }), [true, 'New work is stopped: the worktrees were last read in full 25 h ago'])
  assert.deepEqual(day({ treesAt: NOW - 25 * H, branches: [branch()], threads: [thread()] }), [true, 'New work is stopped: 1 red row older than two hours, and the worktrees were last read in full 25 h ago'])
  // Never read: a new page has its day too, and no longer.
  assert.deepEqual(day({ treesAt: null, firstAt: NOW - 23.9 * H }), [false, 'New work may start, but this page has no recent reading of the worktrees'])
  assert.deepEqual(day({ treesAt: null, firstAt: NOW - 25 * H }), [true, 'New work is stopped: the worktrees have not been read once in 25 h'])
  const blind = verdict({ threads: null, branches: [branch()], problems: [{ source: 'the threads', blind: true, text: 'x' }] })
  assert.equal(blind.headline, 'New work is stopped: this run could not read the threads')
  assert.match(blind.rows[0].reasons[0].text, /Wake unknown/)
})

test('a fair start: no clock runs before it, and what was on one disk only by then has 48 hours unless it changes', () => {
  const tree = (over) => ({ path: '/wt/11', branch: null, head: 'c', unpushed: 0, newestCommit: null, files: 2, untracked: 0, newestEdit: NOW - 100 * H, backedUp: null, issue: 11, ...over })
  const start = (hours, over) => ({ at: NOW - hours * H, until: NOW + (48 - hours) * H, page: NOW - hours * H, rows: { 'disk:/wt/11': { head: 'c' } }, ...over })
  const verdict = (over) => { const v = judge(record(over)); return [v.stoppers.length, v.backlog && [v.backlog.push, v.backlog.backup]] }
  const lost = { branches: [branch()], threads: [thread()] }
  // Work that was lost for days counts two hours after the start, and not before.
  assert.deepEqual([verdict(lost), verdict({ ...lost, start: start(1.9) }), verdict({ ...lost, start: start(2.1) })], [[1, null], [0, null], [1, null]])
  // What was on the list by then waits for its backup or its push, and counts when the 48 hours are over.
  const commits = tree({ unpushed: 1, newestCommit: NOW - 90 * H })
  assert.deepEqual([verdict({ worktrees: [tree()] }), verdict({ worktrees: [tree()], start: start(47) }), verdict({ worktrees: [commits], start: start(47) }), verdict({ worktrees: [tree()], start: start(49) })], [[1, null], [0, [0, 1]], [0, [1, 0]], [1, null]])
  // The excuse ends with a new edit or a new commit. It never covers a row that was not on the list.
  for (const over of [{ newestEdit: NOW - 3 * H }, { unpushed: 1, newestCommit: NOW - 3 * H }, { path: '/wt/12' }]) assert.deepEqual(verdict({ worktrees: [tree(over)], start: start(47) }), [1, null], JSON.stringify(over))
  // The same commits, still there after their folder was removed, are the same row.
  assert.deepEqual(verdict({ worktrees: [{ ...commits, path: '(no worktree) keep/11-thing', branch: 'keep/11-thing', files: 0 }], start: start(47) }), [0, [1, 0]])
  // The first line says what it leaves out, and the page says it before any row.
  const v = judge(record({ worktrees: [commits], start: start(47), treesAt: NOW }))
  assert.match(v.headline, /^New work may start, but 1 row from before the start does not count until Dec 24, 11:41/)
  const html = page({ at: new Date(NOW).toISOString(), seconds: 1, problems: [], actions: [], beta: null, accounts: {}, start: NOW - 47 * H, ...v }), said = html.indexOf('Not counted until Dec 24, 11:41')
  assert.ok(said > 0 && said < html.indexOf('<article') && said < html.indexOf('<h2'), html)
  assert.match(html, /commits that wait for a push, or a decision to drop them <span class="n">1</)
})

test('work older than a week when the page began is listed and counted, and counts toward nothing; a bundle is not a decision', () => {
  const tree = (over) => ({ path: '/wt/11', branch: 'fix/11-thing', head: 'c', unpushed: 2, newestCommit: NOW - 300 * H, files: 0, untracked: 0, newestEdit: null, backedUp: null, issue: 11, old: true, ...over })
  const { rows, stopped, older, counts } = judge(record({ worktrees: [tree(), tree({ path: '/wt/12', bundled: 'commits bundled Dec 24, 3:00 PM' }), tree({ path: '/wt/13', bundled: 'commits bundled Dec 24, 3:00 PM', files: 1, newestEdit: NOW - 300 * H })] }))
  assert.deepEqual([stopped, older, counts.older, counts.red], [false, { all: 3, safe: 1, scraps: null }, 3, 0])
  // A file the copy left out is on this disk only.
  assert.equal(judge(record({ worktrees: [tree({ unpushed: 0, files: 1, copied: 'copied', backedUp: 'copied', skipped: ['notes.key'] })] })).older.safe, 0)
  assert.deepEqual(rows.map((r) => r.reasons[0].text), ['On this disk only: 2 commits on no remote branch.', 'Backed up, undecided: 2 commits on no remote branch, commits bundled Dec 24, 3:00 PM.', 'Backed up: 2 commits on no remote branch, commits bundled Dec 24, 3:00 PM. On this disk only: 1 changed file not committed.'])
  // Notes in a place the rescue never opens do not undo the backup of the rest, and the row still says that they are not in it.
  const noted = judge(record({ worktrees: [tree({ bundled: 'commits bundled Dec 24, 3:00 PM', untracked: 4, places: [{ place: '/wt/12/.runtime', files: 4 }] })] }))
  assert.deepEqual([noted.older.safe, noted.rows[0].reasons[0].text, noted.rows[0].notes], [1, 'Backed up, undecided: 2 commits on no remote branch, commits bundled Dec 24, 3:00 PM.', ['4 files in .runtime, never opened and never copied.']])
  // Nothing is left here but such notes: what was copied before says nothing about them.
  assert.match(judge(record({ worktrees: [tree({ unpushed: 0, untracked: 4, copied: 'copied Dec 24, 3:00 PM', backedUp: 'copied Dec 24, 3:00 PM', places: [{ place: '/wt/11/.runtime', files: 4 }] })] })).rows[0].reasons[0].text, /^On this disk only: 4 /)
  const html = page({ at: new Date(NOW).toISOString(), seconds: 1, problems: [], actions: [], beta: null, accounts: {}, stoppers: [], headline: '', rows, older })
  assert.ok(html.indexOf('3 worktrees and branches nobody has touched for over a week') < html.indexOf('<article')); assert.match(html, /1 is backed up. 2 are on this Mac only/)
  // Newer work is as red with a bundle as without one: somebody still has to push it or drop it.
  const newer = only({ worktrees: [tree({ old: false, newestCommit: NOW - 30 * H, bundled: 'commits bundled Dec 24, 3:00 PM' })] })
  assert.deepEqual([newer.level, newer.reasons[0].text.slice(0, 20)], ['red', 'Backed up, undecided'])
  assert.match(only({ worktrees: [tree({ bundleHeld: 'it adds a file named like a secret' })] }).notes.join(), /in no bundle, .*: it adds a file named like a secret/)
})

test('a nudge goes once per tip, to at most three stopped builders, never to one that is held or spent', () => {
  const many = [11, 12, 13, 14, 15].map((n) => ({ b: branch({ branch: `origin/fix/${n}-x`, issue: n, at: NOW - n * H }), t: thread({ id: `t${n}`, title: `#${n} x` }) }))
  const rows = (over = {}) => judge(record({ branches: many.map((m) => m.b), threads: many.map((m) => m.t), ...over })).rows
  const ids = (list, more) => nudgesFor(list, { now: NOW, ...more }).map((n) => n.who.id)
  assert.deepEqual(ids(rows()), ['t11', 't12', 't13'])
  assert.deepEqual(ids(rows(), { nudged: { [`fix/11-x@${branch().tip}`]: '' } }), ['t12', 't13', 't14'])
  const held = thread({ id: 't11', title: '#11 x', tasks: [{ id: 't', text: 'Hold', status: 'blocked', wake: { kind: 'deadline', at: NOW + H } }] })
  assert.ok(!ids(rows({ threads: [held, ...many.slice(1).map((m) => m.t)] })).includes('t11'))
  assert.deepEqual(ids(rows({ accounts: { acct: [{ scope: 'weekly', percent: 100, at: NOW }] } })), [])
})

test("Vorteo's records changing shape is an error, not an empty list", () => {
  const good = { id: 'a', title: '#11 x', lastStatus: 'closed', lastActivityAt: '2026-12-24T10:00:00Z', cwd: '/repo', provider: 'acct', tasks: [] }
  const read = (records, schedules = []) => threadsFrom({ list: [], records, schedules, watches: [], inRepo: () => true })
  assert.equal(read([good])[0].status, 'closed')
  assert.throws(() => read([{ ...good, lastActivityAt: undefined, lastTurn: 5 }]), /not in the shape/)
  assert.throws(() => read([]), /not in the shape/)
  assert.throws(() => read([good], [{ state: 'on' }]), /not in the shape/)
})

// The record of 24 December at 10:30 AM, as public facts: #1008 labelled and idle, #1030 unlabelled and closed.
test('the morning that started this: #1008 and #1030 are red', () => {
  const judged = (branches, threads) => { const { rows } = judge(record({ branches, threads })); return (n) => rows.find((r) => r.issue === n && r.branch) }
  const row = judged([branch({ branch: 'origin/fix/1008-new-world-always-opens', issue: 1008, tip: '2fc0e8ed7' }), branch({ branch: 'origin/fix/1030-lobby-vertical-balance', issue: 1030, tip: '0ddaa6da6', labels: [], state: 'OPEN, NO STATE LABEL', tracked: false })],
    [thread({ id: 'x', title: '#1008', last: null }), thread({ id: 'y', title: '#1030', status: 'closed', last: null })])
  assert.deepEqual([row(1008).level, ...kinds(row(1008))], ['red', 'nobody'])
  assert.deepEqual([row(1030).level, ...kinds(row(1030))], ['red', 'no-state', 'nobody'])
})

test('the page asks the network for nothing, escapes what it quotes, and opens with the answer', () => {
  const verdict = judge(record({ branches: [branch({ title: '<script>alert(1)</script>' })], threads: [thread()] }))
  const html = page({ at: new Date(NOW).toISOString(), seconds: 1, problems: [], actions: [], beta: null, accounts: {}, ...verdict })
  assert.ok(!html.includes('<script>alert'))
  assert.doesNotMatch(html, /\b(?:src|href)=|url\(|@import|fetch\(/)
  assert.ok(html.indexOf('New work is stopped: 1 red row') < html.indexOf('<article'))
  // The worktree check waits for a quiet Mac, so its age is always shown, in red past six hours.
  const trees = (treesAt) => /<p id="trees" class="(\w+)">([^<]+)/.exec(page({ at: new Date(NOW).toISOString(), seconds: 1, problems: [], actions: [], beta: null, accounts: {}, treesAt, ...verdict })).slice(1).join(' ')
  assert.match(trees(NOW - 5 * H), /^dim Worktrees last checked .* 5 h before/)
  assert.match(trees(NOW - 7 * H), /^problem Worktrees last checked .* 7 h before/)
  assert.match(trees(null), /^problem Worktrees have never been checked/)
})

/** Run a program without holding up the other test. */
const runs = (cmd, args, options) => new Promise((done) => execFile(cmd, args, options, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })))

/** A small checkout with one of each fault, a fake GitHub and a fake Vorteo; `ledger(...flags)` runs the real tool on it. */
function fakeRecord(dir) {
  const bin = join(dir, 'bin'), repo = join(dir, 'repo'), origin = join(dir, 'origin.git'), host = join(dir, 'host'), out = join(dir, 'out'), log = join(dir, 'log')
  for (const d of [bin, out, join(repo, 'release-notes'), join(host, 'agents/repo'), join(host, 'schedules')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(out, 'local-rescue-skip.txt'), '# nothing is closed\n')
  const old = new Date(Date.now() - 5 * H).toISOString()
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, FAKE_LOG: log, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (file) => { writeFileSync(join(repo, file), file); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD') }
  git('init', '-q', '-b', 'main'); git('init', '-q', '--bare', origin); git('remote', 'add', 'origin', origin)
  const base = commit('game')
  writeFileSync(join(repo, 'release-notes/betas.tsv'), `v26.12.2402\ttag\t${base}\t${old}\n`)
  git('add', '-A'); git('commit', '-qm', 'record'); git('push', '-q', 'origin', 'main', 'main:release/beta-3537')
  for (const name of ['fix/11-no-label', 'fix/12-nobody', 'fix/13-accepted']) { git('checkout', '-q', '-b', name, 'main'); commit(name.replace('/', '-')); git('push', '-q', 'origin', name) }
  git('push', '-q', 'origin', 'fix/13-accepted:refs/accepted/fix/13-accepted')
  // Its name gives no issue number, and a comment on #15 parks it.
  git('checkout', '-q', '-b', 'tmp/15f-before', 'main'); const before = commit('before'); git('push', '-q', 'origin', 'tmp/15f-before')
  const parks = JSON.stringify({ body: '', comments: { nodes: [{ body: `Parked: \`${before.slice(0, 9)}\` on \`tmp/15f-before\` (the look before, for frames)`, createdAt: old, authorAssociation: 'OWNER', author: { login: 'someone' } }] } })
  git('checkout', '-q', '-b', 'fix/14-this-disk', 'main'); commit('only-here')
  writeFileSync(join(repo, 'game'), 'edited'); utimesSync(join(repo, 'game'), new Date(old), new Date(old))
  const issue = (number, ...labels) => ({ number, state: 'OPEN', title: `Thing ${number}`, labels: ['graphics', ...labels].map((name) => ({ name })) })
  const agent = (n, over) => ({ id: `agent-${n}`, title: `#${n} thing`, lastStatus: 'closed', lastActivityAt: old, cwd: repo, provider: 'acct', config: {}, tasks: [], ...over })
  const agents = [agent(11), agent(12), agent(13, { tasks: [{ id: 'h', text: 'Wait', status: 'blocked', wakeCondition: { kind: 'deadline', at: old } }] })]
  for (const a of agents) writeFileSync(join(host, 'agents/repo', `${a.id}.json`), JSON.stringify(a))
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$FAKE_LOG"\n${body}\n`, { mode: 0o755 })
  fake('gh', `case "$1 $2" in "issue list") echo '${JSON.stringify([issue(11), issue(12, 'built-unshipped'), issue(13, 'ready-to-merge'), issue(14)])}' ;; "api graphql") echo '{"data":{"repository":{"i11":{"body":"","comments":{"nodes":[]}},"i12":{"body":"on fix/12-nobody","comments":{"nodes":[]}},"i13":null,"i15":${parks}}}}' ;; esac`)
  fake('paseo', `case "$1" in ls) echo '${JSON.stringify(agents.map((a) => ({ id: a.id, status: 'closed' })))}' ;; inspect) echo '{"Status":"closed"}' ;; esac`)
  const ledger = (...flags) => runs(process.execPath, [fileURLToPath(new URL('./lost-work-ledger.mjs', import.meta.url)), '--out', out, '--host-state', host, ...flags], { cwd: repo, env, encoding: 'utf8' })
  const data = () => JSON.parse(readFileSync(join(out, 'ledger.json'), 'utf8'))
  /** What the local rescue leaves beside the page, here with nothing closed. */
  const rescued = (rows, over) => writeFileSync(join(out, 'local-rescue.json'), JSON.stringify({ version: 1, ok: true, at: new Date().toISOString(), goodAt: new Date().toISOString(), closed: { places: 0, commits: 0, files: 0 }, rows, ...over }))
  rescued([{ path: repo, branch: 'fix/14-this-disk', head: git('rev-parse', 'HEAD'), unpushed: 1, lastCommitAt: old, files: 1, untracked: 0, newestEdit: old }])
  const refs = () => execFileSync('git', ['for-each-ref'], { cwd: origin, encoding: 'utf8' })
  return { git, ledger, data, rescued, refs, log, out, old, bin, repo, dir }
}
const inFolder = (work) => async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mira-ledger-')))
  try { await work(fakeRecord(dir)) } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('whole runs on a small fake record', { concurrency: true }, () => {
  // Bug this guards: a tool on a timer that edits GitHub or messages threads without being asked to.
  test('it finds the red rows, and changes nothing unless told to', inFolder(async ({ ledger, data, refs, log, out }) => {
    const before = refs(), plain = await ledger()
    assert.equal(plain.status, 0, plain.stderr)
    const red = data().rows.filter((r) => r.level === 'red').map((r) => `${r.issue} ${kinds(r)[0]}`).sort()
    assert.deepEqual(red, ['11 no-state', '12 nobody', '13 accepted-left', '13 hold-over', '14 one-disk'], plain.stdout + plain.stderr)
    assert.match(plain.stdout, /^New work is stopped: 5 red rows older/)
    assert.deepEqual(data().rows.find((r) => r.issue === 11).notes, ['The issue never names this branch or its tip.'])
    // Bug: a parking line was read, and its branch stayed red because its name had no issue number.
    const parked = data().rows.find((r) => r.branch === 'tmp/15f-before')
    assert.deepEqual([parked.level, parked.issue, parked.reasons[0].text], ['parked', 15, 'Parked on purpose. the look before, for frames'])
    assert.match(readFileSync(join(out, 'ledger.html'), 'utf8'), /Thing 12/)
    assert.equal(readFileSync(join(out, '.gitignore'), 'utf8'), '*\n')
    const writes = () => readFileSync(log, 'utf8').split('\n').filter((l) => /^(gh issue (?!list)|gh api (?!graphql)|paseo (?!ls|inspect))/.test(l))
    assert.deepEqual(writes(), [])
    assert.equal(refs(), before)

    // A page that is old because a release needed the Mac says so in its first line, with what it said before, until the next one.
    const html = () => /<h1[^>]*>(.*?)<\/h1>/.exec(readFileSync(join(out, 'ledger.html'), 'utf8'))[1].replace(/<[^>]*>/g, ''), said = html()
    assert.equal((await ledger('--waiting')).status, 0)
    assert.match(html(), /^Waiting for a release to end, so this is from \w+ \d+, [\d:]+ [AP]M\. New work is stopped: 5 red rows older/)
    assert.match((await ledger('--triage')).stdout, /^Waiting for a release to end/)
    // The job looks every ten minutes, so words older than that are from a job that has stopped.
    writeFileSync(join(out, 'ledger.json'), JSON.stringify({ ...data(), waiting: Date.now() - 26 * 60_000 }))
    assert.match((await ledger('--triage')).stdout, /^New work is stopped/)
    assert.equal((await ledger('--gate')).status, 3)
    assert.equal(html(), said)
    await ledger('--label', '--nudge')
    const sent = writes()
    assert.deepEqual(sent.filter((l) => l.startsWith('gh')), ['gh issue edit 11 --add-label built-unshipped'])
    assert.deepEqual(sent.filter((l) => l.startsWith('paseo')).map((l) => l.split(' ').slice(0, 6).join(' ')).sort(), ['paseo send agent-11 --behavior steer --no-wait', 'paseo send agent-12 --behavior steer --no-wait'])
    await ledger('--nudge')
    assert.equal(writes().filter((l) => l.startsWith('paseo')).length, 2, 'once per tip')
    assert.equal(refs(), before)
  }))

  // Bugs these guard: a tip accepted a minute ago shown as one that missed its beta, which stops new work, and an old one
  // that looks newly accepted after a page that could not read the list, which hides a missed beta.
  test('a tip is late for a beta only when it was accepted before it', inFolder(async ({ git, ledger, data, dir }) => {
    const level = (name) => data().rows.find((r) => r.key === `accepted:fix/${name}`)?.level, origin = join(dir, 'origin.git')
    const first = await ledger(); assert.equal(level('13-accepted'), 'red', first.stdout + first.stderr)
    git('push', '-q', 'origin', 'fix/12-nobody:refs/accepted/fix/12-nobody')
    await ledger(); assert.deepEqual([level('13-accepted'), level('12-nobody')], ['red', 'watch'])
    renameSync(origin, `${origin}.away`); await ledger(); assert.equal(level('13-accepted'), undefined)
    renameSync(`${origin}.away`, origin); await ledger(); assert.deepEqual([level('13-accepted'), level('12-nobody')], ['red', 'watch'])
  }))

  // Bug this guards: a bundle nobody has looked at, or one that is gone, taken for a second copy.
  test('a branch on this Mac only is parked while the bundle on Nexus is known to hold its tip', inFolder(async ({ git, ledger, data, rescued, out, old, bin, log, dir }) => {
    const head = git('rev-parse', 'fix/14-this-disk'), bundle = 'mira-rescue/2026-12-24/repo/120000-this.bundle', row = () => data().rows.find((r) => r.branch === 'fix/14-this-disk')
    rescued([{ path: null, branch: 'fix/14-this-disk', head, unpushed: 1, lastCommitAt: old, files: 0, untracked: 0, newestEdit: null, bundledTo: bundle, bundledAt: old }])
    const line = { body: `Parked: \`${head.slice(0, 9)}\` on \`fix/14-this-disk\` (local on purpose: a probe that breaks the build; bundle \`120000-this.bundle\`)`, createdAt: old, authorAssociation: 'OWNER', author: { login: 'someone' } }
    renameSync(join(bin, 'gh'), join(bin, 'gh-others'))
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$*" in *i14:issue*) echo '${JSON.stringify({ data: { repository: { i14: { body: '', comments: { nodes: [line] } } } } })}' ;; *) exec gh-others "$@" ;; esac\n`, { mode: 0o755 })
    const nexus = (answer) => writeFileSync(join(bin, 'ssh'), `#!/bin/sh\n${answer}\n`, { mode: 0o755 })
    nexus(`while read -r f; do echo "= $f"; [ "$f" = ${bundle} ] && echo "${head} refs/heads/rescued"; done; echo end`)
    const first = await ledger()
    assert.deepEqual([row().level, row().issue, row().reasons[0].text], ['parked', 14, 'On this Mac only, on purpose. a probe that breaks the build'], first.stdout + first.stderr)
    // Nexus is away: what it said today still holds, what it said yesterday does not.
    nexus('exit 255')
    await ledger(); assert.equal(row().level, 'parked')
    writeFileSync(join(out, 'bundle-heads.json'), JSON.stringify({ [bundle]: { heads: [head], at: new Date(Date.now() - 25 * H).toISOString() } }))
    await ledger(); assert.deepEqual([row().level, /has not confirmed the bundle/.test(row().notes.join())], ['red', true])
    nexus('while read -r f; do echo "= $f"; done; echo end')
    await ledger(); assert.deepEqual([row().level, /is gone, is damaged or does not hold this tip/.test(row().notes.join())], ['red', true])
    // Bug: a place closed after the last reading. A branch on its commits is not marked yet, and its row held out a line for a
    // public issue. Until the worktrees are read again no line is offered or looked up, and Nexus is not asked.
    const offers = () => /parks it/.test(row().notes.join()), asks = () => readFileSync(log, 'utf8').split('\n').filter((l) => l === 'ssh').length
    nexus(`echo ssh >> "$FAKE_LOG"; while read -r f; do echo "= $f"; echo "${head} refs/heads/rescued"; done; echo end`)
    await ledger(); assert.deepEqual([row().level, asks()], ['parked', 1])
    mkdirSync(join(dir, 'closed since')); writeFileSync(join(out, 'local-rescue-skip.txt'), `${join(dir, 'closed since')}\n`)
    await ledger(); assert.deepEqual([row().level, offers(), asks()], ['red', false, 1])
    rmSync(join(out, 'local-rescue-skip.txt'))
    await ledger(); assert.deepEqual([row().level, offers(), asks()], ['red', false, 1])
  }))

  // Bugs these guard: a line that settles work whose branch is still on GitHub, and the date in a preview's name taken for an issue.
  test('a preview join is settled by a line on #1063, once its branch is gone from GitHub', inFolder(async ({ git, ledger, data, rescued, old, bin, out }) => {
    const name = 'preview/1224-everything', head = git('rev-parse', 'fix/14-this-disk'), row = () => data().rows.find((r) => r.tip === head.slice(0, 9) && r.key.startsWith('disk:'))
    const here = (over) => rescued([{ path: null, branch: name, head, unpushed: 1, lastCommitAt: old, files: 0, untracked: 0, newestEdit: null, push: 'held', heldBecause: `${name} was deleted on origin on 2026-12-24: ask before bringing it back`, ...over }])
    here()
    const line = { body: `Dropped: \`${head.slice(0, 9)}\` on \`origin/${name}\` (a preview join, its parts are on their own branches; bundle \`joins.bundle\`)`, createdAt: old, authorAssociation: 'OWNER', author: { login: 'someone' } }
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile read -r f; do echo "= $f"; [ "$f" = joins.bundle ] && echo "${head} refs/remotes/origin/${name}"; done; echo end\n`, { mode: 0o755 })
    const first = await ledger()
    assert.deepEqual([row().level, row().issue, /this line on issue #1063 settles it/.test(row().notes.join())], ['red', null, true], first.stdout + first.stderr)
    renameSync(join(bin, 'gh'), join(bin, 'gh-others'))
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$*" in *i1063:issue*) echo '${JSON.stringify({ data: { repository: { i1063: { body: '', comments: { nodes: [line] } } } } })}' ;; *) exec gh-others "$@" ;; esac\n`, { mode: 0o755 })
    git('push', '-q', 'origin', `main:refs/heads/${name}`)
    here({ path: '/wt/joins', branch: null }) // no branch checked out: only the line says which one it was
    await ledger(); assert.deepEqual([row().level, /does not settle it: preview\/1224-everything is still on GitHub/.test(row().notes.join())], ['red', true])
    git('push', '-q', 'origin', `:refs/heads/${name}`)
    await ledger(); assert.deepEqual([row().level, row().reasons[0].text], ['done', 'Dropped on purpose. a preview join, its parts are on their own branches'])
    // Bug: the list of older work waits for just such a decision, and the line did nothing there and said nothing.
    here({ lastCommitAt: new Date(Date.now() - 20 * 24 * H).toISOString() })
    await ledger(); assert.equal(row().level, 'done')
    // Bug: a saved archive that was gone from Nexus was named in the job's log and nowhere else. The page says how many, not which.
    rescued([], { nexus: { at: old, archives: 3, byHand: 0, trouble: ['2026-12-24/shut/lost.bundle'] } })
    await ledger(); const html = readFileSync(join(out, 'ledger.html'), 'utf8')
    assert.match(html, /<h1 class="no">1 saved archive is gone, changed or without its second copy/); assert.ok(!html.includes('lost.bundle'))
  }))

  // Bugs these guard: a second install that gives everything another 48 hours, and a row that leaves the page by growing old.
  test('the start is written once, from a page that has read the worktrees, and no row leaves by growing old', inFolder(async ({ git, ledger, data, out, dir, repo, rescued: leave }) => {
    const file = join(out, 'start.json'), record = join(out, 'local-rescue.json'), ago = (hours) => new Date(Date.now() - hours * H).toISOString(), read = () => JSON.parse(readFileSync(file, 'utf8'))
    const row = (path, hours, over) => ({ path, branch: null, head: String(path).padEnd(40, 'c'), unpushed: 0, files: 1, untracked: 0, newestEdit: ago(hours), ...over })
    const rescued = (...rows) => leave(rows, { unreadable: [{ path: '/wt/shut', why: 'index file corrupt' }] })
    rmSync(record)
    assert.equal((await ledger('--start')).status, 1); await ledger()
    assert.equal((await ledger('--start')).status, 1); assert.equal(existsSync(file), false)
    // Bug: a rescue that had only ever failed here was taken for one that had just found nothing, and the start for good excused nothing.
    leave([], { ok: false, goodAt: null, problem: 'it broke' }); await ledger()
    assert.match(readFileSync(join(out, 'ledger.html'), 'utf8'), /Worktrees have never been checked[\s\S]*The local rescue has never worked here: it broke/)
    assert.equal((await ledger('--start')).status, 1); assert.equal(existsSync(file), false)
    // A worktree with no branch checked out has the issue of the local branch that holds its commit.
    // A commit whose change is on GitHub under another commit id is not on this disk only.
    const copy = { ...row(null, 30, { head: git('commit-tree', 'origin/fix/11-no-label^{tree}', '-p', 'main', '-m', 'the same change'), unpushed: 1, files: 0, lastCommitAt: ago(30) }), branch: 'keep/16-copy' }
    // Bug: a merge whose conflict somebody resolved by hand was left out with the clean ones, and its row went without a word.
    const blob = (text) => { writeFileSync(join(dir, 'blob'), text); return git('hash-object', '-w', join(dir, 'blob')) }
    const tree = (text) => { writeFileSync(join(dir, 'tree'), `100644 blob ${blob(text)}\tgame\n`); return execFileSync('git', ['mktree'], { cwd: repo, input: readFileSync(join(dir, 'tree')), encoding: 'utf8' }).trim() }
    const sides = ['mine', 'theirs'].map((text) => git('commit-tree', tree(text), '-p', 'main', '-m', text)), merged = (text) => git('commit-tree', tree(text), '-p', sides[0], '-p', sides[1], '-m', 'merge')
    git('push', '-q', 'origin', `${sides[0]}:refs/heads/fix/17-mine`, `${sides[1]}:refs/heads/fix/17-theirs`)
    const kept = (branch, head) => ({ ...copy, branch, head })
    const rows = [copy, kept('keep/17-resolved', merged('both')), kept('keep/17-clean', merged('mine')), row('/wt/scraps', 200, { files: 0, untracked: 4 }), { ...copy, path: '/wt/copy', lastCommitAt: ago(200), untracked: 3, newestEdit: ago(200) }, row('/wt/a', 160), row('/wt/old', 200), row('/wt/copied', 30, { copiedAt: ago(1) }), row('/wt/b', 30, { head: 'b'.repeat(40) }), { ...row(null, 30, { head: 'b'.repeat(40) }), branch: 'keep/14-kept' },
      row('/wt/pictures', 0, { files: 0, untracked: 2, newestEdit: null, skipped: { testOutput: { '/wt/pictures/output/playwright': { files: 2, bytes: 9 } } } })]
    // Bug: a page that had compared nothing could begin it too, and work that is on GitHub under another id was excused for good.
    const page = () => data().problems.map((p) => p.text).join()
    for (const [found, over, said] of [[rows, { closed: undefined }, /No commit on this disk was compared/], [[kept('keep/16-gone', 'd'.repeat(40))], {}, /Not every commit on this disk could be compared/]]) {
      leave(found, over); await ledger(); assert.match(page(), said)
      assert.equal((await ledger('--start')).status, 1); assert.equal(existsSync(file), false)
    }
    rescued(...rows); await ledger()
    const disk = () => data().rows.filter((r) => r.key.startsWith('disk:') && r.level === 'red').map((r) => `${r.path} ${r.issue} ${r.backlog}`).sort()
    assert.deepEqual([disk(), data().older], [['(no worktree) keep/17-resolved 17 null', '/wt/a null null', '/wt/b 14 null'], { all: 1, safe: 0, scraps: { trees: 2, files: 7 } }]) // the new files beside commits that turn out to be copies, too
    // Bug: browser test output has no date, so a worktree with nothing else was counted as untouched for a week.
    assert.deepEqual(data().rows.filter((r) => r.path === '/wt/pictures').map((r) => [r.level, r.next]), [['watch', 'Look through it, then delete it when nobody needs it.']])
    assert.match(data().problems.map((p) => p.text).join(), /could not be read, so work in them is not on this page: \/wt\/shut \(index file corrupt\)/)
    assert.match((await ledger('--start')).stdout, /^The rule starts now. 3 rows on one disk only do not count until /)
    const first = read(); assert.deepEqual(Object.keys(first.rows).sort(), ['disk:(no worktree) keep/17-resolved', 'disk:/wt/a', 'disk:/wt/b'])
    assert.equal(Date.parse(first.until) - Date.parse(first.at), 48 * H)
    assert.equal((await ledger('--start')).status, 0); assert.deepEqual(read(), first)
    const run = await ledger('--gate')
    assert.equal(run.status, 0, run.stdout); assert.match(run.stdout, /^New work may start, but .*3 rows from before the start do not count until .*\nNot counted until /)
    // Two days on, the oldest is past a week. It is still there, and now it counts.
    writeFileSync(file, JSON.stringify({ ...first, at: ago(49), until: ago(1), page: ago(49) })); rescued(row('/wt/a', 209), row('/wt/old', 249), ...rows.slice(7)); await ledger()
    assert.deepEqual([disk(), data().older, data().stoppers.filter((k) => k.startsWith('disk:')).length], [['/wt/a null null', '/wt/b 14 null'], { all: 1, safe: 0, scraps: null }, 2])
    // Bug: a branch deleted on GitHub was still remembered here, and the commits only it had looked pushed.
    execFileSync('git', ['update-ref', '-d', 'refs/heads/fix/12-nobody'], { cwd: join(dir, 'origin.git') }); await ledger()
    assert.match(data().problems.map((p) => p.text).join(), /1 branches are gone from GitHub and still count here. Run git fetch origin --prune/)
    // The record is gone, and a page without it is no ground for a start.
    rmSync(file); rmSync(record); await ledger(); assert.equal((await ledger('--start')).status, 1); assert.equal(existsSync(file), false)
  }))

  // The coordinator's rule of 24 December: nobody opens these, not even to compare. The page counts them and names nothing.
  test('work in a closed place is counted, never opened, never red and never named', inFolder(async ({ git, ledger, data, rescued, out, dir, repo }) => {
    const ago = (hours) => new Date(Date.now() - hours * H).toISOString(), list = join(out, 'local-rescue-skip.txt')
    const [plain, ...places] = ['plain', 'secret-today', 'secret-older'].map((name) => { mkdirSync(join(dir, name)); return join(dir, name) })
    writeFileSync(list, `# held\n${places.join('\n')}\n`)
    // Its file is not in this repository. A git that opened the commit, or compared another with it, would fail, and nothing would be compared.
    const tree = execFileSync('git', ['mktree', '--missing'], { cwd: repo, input: `100644 blob ${'e'.repeat(40)}\tsecret-file\n`, encoding: 'utf8' }).trim()
    const made = (from, parent, subject) => git('commit-tree', from, '-p', parent, '-m', subject)
    const held = made(tree, 'main', 'secret-subject'), above = ['one', 'two'].map((n) => made('main^{tree}', held, `secret-${n}`)), copy = made('origin/fix/11-no-label^{tree}', 'main', 'the same change')
    const row = (path, branch, head, hours, over) => ({ path, branch, head, unpushed: 1, files: 1, untracked: 0, newestEdit: ago(hours), lastCommitAt: ago(hours), ...over })
    const closed = (...args) => ({ ...row(...args), closed: true })
    const rows = [closed(places[0], null, held, 5), closed(places[1], null, held, 200), closed(null, 'secret-c', above[0], 30, { files: 0, unpushed: 2 }), closed('/wt/secret-on', 'secret-d', above[1], 30, { unpushed: 2 }), row(plain, null, 'c'.repeat(40), 30, { unpushed: 0, skipped: { ignored: [places[1], 'cache'] } }), row(null, 'keep/16-copy', copy, 30, { files: 0 })]
    rescued(rows, { ok: false, closed: { places: 2, commits: 3, files: 3, copies: 1, withCopies: 2, fileCopies: 3 }, unreadable: [{ path: places[0], why: 'secret-why' }], problem: '1 worktrees could not be read, the first: secret-why' })
    const html = () => readFileSync(join(out, 'ledger.html'), 'utf8'), disk = () => data().rows.filter((r) => r.key.startsWith('disk:')), line = () => /id="shut">([^<]*)/.exec(html())[1]
    await ledger()
    // One place from today, one older than a week, and a branch and a worktree that stand on their commits.
    assert.deepEqual(disk().map((r) => `${r.level} ${r.closed ?? 'open'}`).sort(), ['red open', 'watch true', 'watch true', 'watch true', 'watch true'])
    assert.deepEqual(data().stoppers.filter((k) => k.startsWith('disk:')), [`disk:${plain}`])
    assert.deepEqual(disk().find((r) => !r.closed).notes, ['Ignored by git, so not copied: cache, 1 more.'])
    assert.match(html(), /The local rescue last worked .* so it is only in the record/)
    assert.equal(line(), 'Held on purpose, only counted, and no part of the rule: 2 closed places with 3 commits and 3 files that GitHub does not have. Elsewhere on this Mac: 1 copy of such a commit, which keeps 2 commits here, and 3 uncommitted files that are copies.')
    assert.doesNotMatch(html(), /secret-/)
    assert.equal((await ledger('--start')).status, 0)
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(out, 'start.json'), 'utf8')).rows), [`disk:${plain}`])
    // Bug: git's own words about a closed place were quoted whenever they did not say "closed place".
    rescued(rows, { ok: false, goodAt: ago(0.01), closed: { places: 2, commits: 3, files: 3 }, unreadable: [{ path: '/wt/unread', why: 'index file corrupt' }], problem: 'git log in /r: fatal: not a git repository: secret-why' })
    // One place put for another: as many as before, and the record's marks know nothing about the new one. Until the rescue has read again
    // nothing is opened, so the copy counts as lost.
    writeFileSync(list, [places[0], plain].join('\n')); await ledger()
    assert.deepEqual(disk().filter((r) => r.level === 'red').map((r) => r.path), ['(no worktree) keep/16-copy'])
    assert.match(line(), /2 closed places\. What is in them has not been counted/); assert.match(html(), /have not been read since the list of closed places was made or changed/)
    assert.doesNotMatch(html(), /secret-/)
    // Without the list, or with a place that is gone from the disk, the same. The page does not say which.
    for (const text of [null, join(dir, 'secret-gone')]) {
      text ? writeFileSync(list, text) : rmSync(list); await ledger()
      assert.match(html(), /No commit on this disk was compared with GitHub: local-rescue-skip\.txt/); assert.match(html(), /not on this page: 1, not named here/); assert.doesNotMatch(html(), /secret-/)
    }
  }))

  test('the worktrees are shown as they were last read, and a hidden failure is remembered until somebody answers it', inFolder(async ({ git, ledger, data, out, old, bin, repo }) => {
    // The first page on a new disk, before anything has read the worktrees: the day it has for that counts from here.
    const record = join(out, 'local-rescue.json'), found = readFileSync(record); rmSync(record)
    await ledger(); const { firstAt } = data().memory
    assert.deepEqual([data().treesAt, firstAt], [null, Date.parse(data().at)])
    writeFileSync(record, found); assert.equal((await ledger()).status, 0)
    assert.equal(data().memory.firstAt, firstAt)
    // The page shows what the last reading found, until it has been pushed.
    const disk = () => data().rows.filter((r) => r.key.startsWith('disk:')).map((r) => r.reasons[0].text), checked = data().treesAt
    assert.equal((await ledger()).status, 0)
    assert.deepEqual([disk(), data().treesAt], [['On this disk only: 1 commit on no remote branch and 1 changed file not committed.'], checked])
    // Bug: a git log cut off in the middle was taken for a short one, and the commits after the cut held "no work".
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in log*--format=commit*) exit 143 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 })
    await ledger(); rmSync(join(bin, 'git'))
    assert.deepEqual([disk(), data().treesAt], [['On this disk only: 1 commit on no remote branch and 1 changed file not committed.'], checked])
    git('push', '-q', 'origin', 'HEAD:refs/heads/fix/12-nobody', '--force'); await ledger()
    assert.deepEqual(disk(), ['On this disk only: 1 changed file not committed.'])

    // A hidden failure outlives the two days the queue's record goes back, and goes when somebody says what it was.
    const job = { job: '1224-093409-run-3c2d797ad', issue: 12, branch: null, tip: git('rev-parse', 'origin/fix/12-nobody'), state: 'failed', rc: 0, endedAt: old, text: 'rc=0, but tests failed', tests: ['tests/world'], failedTests: [], passedTests: [], meantToFail: null }
    const collected = (...rows) => writeFileSync(join(out, 'nexus-collector.json'), JSON.stringify({ version: 1, fields: 3, at: new Date().toISOString(), goodAt: new Date().toISOString(), ok: true, problem: null, rows }))
    const hidden = async () => { await ledger(); return data().rows.filter((r) => r.key.startsWith('hidden:')).length }
    collected(job); assert.equal(await hidden(), 1)
    // The queue did not say which branch: the tip does. When the fix has been folded in and the branch has moved, the page still knows.
    const named = () => data().rows.find((r) => r.key.startsWith('hidden:')).branch, amended = git('commit-tree', `${job.tip}^{tree}`, '-p', git('rev-parse', `${job.tip}^`), '-m', 'the fix, folded in')
    assert.equal(named(), 'fix/12-nobody')
    git('push', '-q', '--force', 'origin', `${amended}:refs/heads/fix/12-nobody`)
    assert.equal(await hidden(), 1); assert.equal(named(), 'fix/12-nobody')
    collected(); assert.equal(await hidden(), 1); assert.equal(named(), 'fix/12-nobody')
    // A pass of everything clears it on a commit that contains the failing one, and on no other.
    const pass = (tip) => ({ ...job, job: '1224-120000-run-aaaaaaaaa', tip, state: 'passed', endedAt: new Date().toISOString(), passedTests: ['*'] })
    collected(job, pass(git('rev-parse', 'main'))); assert.equal(await hidden(), 1)
    collected(job, pass(git('commit-tree', `${job.tip}^{tree}`, '-p', job.tip, '-m', 'more'))); assert.equal(await hidden(), 0)
    // A later pass on the same branch speaks for it after the fix was folded in. One on the commit below it does not.
    const below = git('commit-tree', `${job.tip}^{tree}`, '-p', 'main', '-m', 'below'), above = git('commit-tree', `${job.tip}^{tree}`, '-p', below, '-m', 'above')
    collected(job, pass(amended)); assert.equal(await hidden(), 0)
    // Two days later the queue has forgotten both, and the branch has moved on: still cleared. But a branch cut from the failing commit is asked about.
    git('push', '-q', '--force', 'origin', `${git('commit-tree', `${amended}^{tree}`, '-p', 'main', '-m', 'rebased')}:refs/heads/fix/12-nobody`)
    collected(); assert.equal(await hidden(), 0); assert.equal(await hidden(), 0)
    const cut = git('commit-tree', `${job.tip}^{tree}`, '-p', job.tip, '-m', 'cut from it'), asked = (within) => readHidden(repo, out, { within }).rows.map((h) => h.verdict)
    assert.deepEqual([asked(null), asked(cut), asked(amended)], [['passed'], ['open'], ['passed']])
    // Bug: a production release put such commits on main, and failures that had been cleared came back.
    const ground = git('rev-parse', 'origin/main'), main = (tip) => git('push', '-q', '--force', 'origin', `${tip}:refs/heads/main`)
    const straight = (tip) => { main(tip); try { return asked(null) } finally { main(ground) } }, shipped = (tip) => straight(git('commit-tree', `${tip}^{tree}`, '-p', ground, '-p', tip, '-m', 'release'))
    // The branch shipped with its fix. Then the failing commit itself, which that pass says nothing about. Then with a pass that holds it.
    assert.deepEqual([shipped(amended), shipped(cut)], [['passed'], ['open']])
    // A pass on a commit made on main itself is a run of no branch, also when it was once written down as one.
    assert.deepEqual(straight(amended), ['open'])
    collected({ ...pass(cut), job: '1224-130000-run-ccccccccc' }); assert.deepEqual(shipped(cut), ['passed'])
    // An open failure stays however old it is. Only one that a pass has cleared is let go, after 60 days.
    const kept = (days, ...passes) => {
      const folder = join(out, `aged-${days}`); mkdirSync(folder)
      writeFileSync(join(folder, 'nexus-collector.json'), JSON.stringify({ version: 1, fields: 3, goodAt: old, ok: true, rows: [{ ...job, endedAt: new Date(Date.now() - days * 24 * H).toISOString() }, ...passes] }))
      return readHidden(repo, folder).keep.rows.length
    }
    assert.deepEqual([kept(400), kept(59, pass(job.tip)), kept(61, pass(job.tip))], [1, 1, 0])
    collected({ ...job, tip: above }, { ...pass(below), branch: 'fix/12-nobody' }); assert.equal(await hidden(), 1)
    // A record in an older form, or one that cannot be read, excuses nothing and is said to be missing.
    writeFileSync(join(out, 'nexus-collector.json'), JSON.stringify({ version: 1, fields: 2, goodAt: new Date().toISOString(), ok: true, rows: [pass(job.tip)] })); assert.equal(await hidden(), 1)
    assert.equal(data().nexusAt, null)
    assert.equal((await ledger('--answer', job.job, 'whatever')).status, 2)
    // A cure is one of a commit. It holds for the branch that has it, and one cut from the failing commit is still refused
    // after the queue has forgotten the job, also when its file passes without the test that failed.
    const cure = git('commit-tree', `${job.tip}^{tree}`, '-p', job.tip, '-m', 'the cure'), other = git('commit-tree', `${job.tip}^{tree}`, '-p', job.tip, '-m', 'the cure on another branch'), says = async (text) => (await ledger('--answer', job.job, text)).status
    collected(job, pass(cut)); assert.equal(await says('real: the light is wrong'), 0); assert.equal(await hidden(), 1)
    // Bug: a commit from before the failure is in every branch that has it, so naming one let them all through. Called real,
    // because a failure nobody called that is cleared by the pass above, whatever the answer names.
    const before = git('rev-parse', `${job.tip}^`), answers = join(out, 'answers.json'), saved = readFileSync(answers)
    writeFileSync(answers, JSON.stringify({ [job.job]: `passed at ${before}: it was right here\nreal: the light is wrong` })); assert.deepEqual([asked(null), asked(cut)], [['open'], ['open']])
    writeFileSync(answers, JSON.stringify({ [job.job]: `passed at ${job.tip}: the same commit, run again\nreal: the light is wrong` })); assert.deepEqual([asked(null), asked(cut)], [['settled'], ['settled']])
    writeFileSync(answers, saved)
    const early = await ledger('--answer', `1224-093409-run-${job.tip.slice(0, 9)}`, `passed at ${before}: it was right here`)
    assert.equal(early.status, 2); assert.match(early.stderr, /comes before the failure/)
    assert.deepEqual([await says('passed: looks fine'), await says('passed at 0123456789: looks fine'), await says(`passed at ${cure}: the light is right`)], [2, 2, 0])
    assert.equal(await hidden(), 0); collected(pass(cut)); assert.equal(await hidden(), 0)
    assert.deepEqual([asked(null), asked(cure), asked(cut), asked(other)], [['settled'], ['settled'], ['open'], ['open']])
    // A second cure does not take the first one back.
    assert.equal(await says(`passed at ${other.slice(0, 9)}: here too`), 0); assert.deepEqual([asked(cure), asked(cut), asked(other)], [['settled'], ['open'], ['settled']])
    assert.equal(await says('real: it is dark again'), 0); assert.deepEqual([asked(null), asked(cure)], [['open'], ['open']])
    assert.equal((await ledger('--answer', job.job, 'no fault: a check of the older base')).status, 0)
    assert.equal(await hidden(), 0)
  }))
})
