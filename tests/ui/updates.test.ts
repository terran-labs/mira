import { dayEntry } from '../../src/ui/updates/about'
import { describe, expect, it, vi } from 'vitest'
import { parseInline, parseMarkdown, safeHref, type Inline } from '../../src/ui/updates/markdown'
import { DayPager, EMPTY_LINE, olderUrl, parseDaySummaries, parseFeed, planUpdates, versionDay } from '../../src/ui/updates/days'
import { FEED_URL, VERSIONS_URL } from '../../src/ui/updates/feed'
import { isValidYouTubeId, parseWeeklyVideos, posterSvg, weekKey, weekLabel, weekVideoEntry, youtubeEmbedUrl } from '../../src/ui/updates/video'
import { bareVersion, compareVersions, isNewer, latestVersion } from '../../src/ui/updates/version'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFeed, notesSummary, parseDigest, requireDigest, SUMMARY_MAX } from '../../tools/release-feed.mjs'

const flat = (nodes: readonly Inline[]): string => nodes.map(n => n.t === 'text' || n.t === 'code' ? n.v : flat(n.c)).join('')
const links = (nodes: readonly Inline[]): (string | null)[] => nodes.flatMap(n => n.t === 'link' ? [n.href] : n.t === 'strong' || n.t === 'em' ? links(n.c) : [])

describe('release notes Markdown', () => {
  it('keeps raw HTML as text, never as markup', () => {
    const blocks = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>')
    expect(blocks.map(b => b.t)).toEqual(['p', 'p'])
    expect(blocks[0].t === 'p' && flat(blocks[0].c)).toBe('<script>alert(1)</script>')
  })
  it('drops unsafe link targets but keeps their text', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example/']) {
      const inline = parseInline(`[click](${bad})`)
      expect(links(inline)).toEqual([null])
      expect(flat(inline)).toBe('click')
    }
    expect(safeHref('https://mira.cc/?v=26.11.1602')).toBe('https://mira.cc/?v=26.11.1602')
    expect(safeHref('/brand/licenses/')).toBe('/brand/licenses/')
  })
  it('reads the shapes the notes use', () => {
    const blocks = parseMarkdown('### Fixes\n\n- One `?webgl=1`\n- **Two** and *three*\n\n1. First\n2. Second\n\n| A | B |\n|---|---|\n| [x](https://a.example) | y |\n\nLive at https://mira.cc/.')
    expect(blocks.map(b => b.t)).toEqual(['h', 'ul', 'ol', 'table', 'p'])
    const [, ul, , table, p] = blocks
    expect(ul.t === 'ul' && ul.items.map(flat)).toEqual(['One ?webgl=1', 'Two and three'])
    expect(table.t === 'table' && links(table.rows[0][0])).toEqual(['https://a.example'])
    // A bare address links without the sentence's full stop.
    expect(p.t === 'p' && links(p.c)).toEqual(['https://mira.cc/'])
  })
})

describe('versions', () => {
  it('orders calendar versions by date and release of the day', () => {
    expect(isNewer('v26.11.1603', '26.11.1602')).toBe(true)
    expect(isNewer('26.11.1602', 'v26.11.1603')).toBe(false)
    expect(isNewer('26.11.1603', '26.11.1603')).toBe(false)
    expect(isNewer('26.12.100', '26.11.1603')).toBe(true)
    expect(isNewer('27.1.100', '26.12.3100')).toBe(true)
    expect(compareVersions('26.11.1518', '26.11.1600')).toBeLessThan(0)
    expect(latestVersion(['26.11.1503', '26.11.1603', 'junk', '26.11.1518'])).toBe('26.11.1603')
  })
  it('never calls a dev build label newer or older', () => {
    expect(bareVersion('release-41-g0b1c2d3')).toBeNull()
    expect(isNewer('26.11.1603', 'release-41-g0b1c2d3')).toBe(false)
  })
})

describe('the release feed', () => {
  it('takes the summary line from a published notes file', () => {
    expect(notesSummary('(AI Generated)\n\n## Mira v26.11.1602\n\nCords follow crests.\n\nPublic release at 4:18am.\n\n### The story so far\n\nText.')).toBe('Cords follow crests.')
  })
  it('accepts a digest only in its shape: a short summary, then two to five bullets', () => {
    expect(parseDigest('Cords drape over hills\n\n- One.\n- Two.').problems).toEqual([])
    expect(parseDigest('Cords\n\n- One.').problems.join()).toMatch(/two to five/)
    expect(parseDigest(`${'x'.repeat(SUMMARY_MAX)}\n\n- One.\n- Two.`).problems.join()).toMatch(/under 70/)
    expect(parseDigest('Cords\n\nThirty diagnostic cases.\n- One.\n- Two.').problems.join()).toMatch(/every line/)
  })
  it('shows players the digest, links the full notes, and never the published notes', () => {
    const { releases } = buildFeed()
    expect(releases.length).toBeGreaterThan(0)
    const versions = releases.map(r => r.version)
    expect([...versions].sort((a, b) => compareVersions(b, a))).toEqual(versions)
    for (const r of releases) {
      expect(r.summary.length).toBeLessThan(SUMMARY_MAX)
      expect(r.digest).toMatch(/^- /)
      expect(r.url).toBe(`https://github.com/terran-labs/mira/releases/tag/v${r.version}`)
      expect(Object.keys(r)).not.toContain('notes')
    }
  })
  it('refuses to build a release that has no player digest', () => {
    const repo = mkdtempSync(join(tmpdir(), 'mira-feed-'))
    mkdirSync(join(repo, 'release-notes', 'player'), { recursive: true })
    expect(() => requireDigest('26.11.1699', repo)).toThrow(/No player digest for v26\.11\.1699/)
    writeFileSync(join(repo, 'release-notes', 'player', 'v26.11.1699.md'), 'Short\n\n- One.\n- Two.\n')
    mkdirSync(join(repo, 'release-notes', 'days'))
    writeFileSync(join(repo, 'release-notes', 'days', '2026-11-16.md'), 'The buggy now keeps its wheels on uneven ground.\n')
    expect(() => requireDigest('v26.11.1699', repo)).not.toThrow()
  })
  it('lists the version being released first, before history has its row', () => {
    // release.sh writes the history row after the deploy: the build's own feed must not wait for it.
    const repo = mkdtempSync(join(tmpdir(), 'mira-feed-'))
    mkdirSync(join(repo, 'release-notes', 'player'), { recursive: true })
    mkdirSync(join(repo, 'release-notes', 'releases'), { recursive: true })
    writeFileSync(join(repo, 'release-notes', 'history.tsv'), 'v26.11.1605\tm-a\tabc1234\t2026-11-16 12:23 PST\tproduction\n')
    writeFileSync(join(repo, 'release-notes', 'releases', 'v26.11.1605.md'), '## Mira v26.11.1605\n\nOlder.\n')
    writeFileSync(join(repo, 'release-notes', 'player', 'v26.11.1605.md'), 'Older\n\n- One.\n- Two.\n')
    writeFileSync(join(repo, 'release-notes', 'player', 'v26.11.1607.md'), 'Boxes become buggies again\n\n- One.\n- Two.\n')
    const { releases } = buildFeed(repo, 12, 'v26.11.1607', new Date('2026-11-16T22:30:00Z'))
    expect(releases.map(r => r.version)).toEqual(['26.11.1607', '26.11.1605'])
    expect(releases[0]).toMatchObject({ summary: 'Boxes become buggies again', date: '2026-11-16 14:30 PST' })
    expect(releases[0].digest).toMatch(/^- One\./)
    // Once history has the row, its own date is used and the version is listed once.
    writeFileSync(join(repo, 'release-notes', 'history.tsv'), 'v26.11.1605\tm-a\tabc1234\t2026-11-16 12:23 PST\tproduction\nv26.11.1607\tm-b\tdef5678\t2026-11-16 14:41 PST\tproduction\n')
    writeFileSync(join(repo, 'release-notes', 'releases', 'v26.11.1607.md'), '## Mira v26.11.1607\n\nNewer.\n')
    const again = buildFeed(repo, 12, 'v26.11.1607', new Date('2026-11-16T23:59:00Z')).releases
    expect(again.map(r => r.version)).toEqual(['26.11.1607', '26.11.1605'])
    expect(again[0].date).toBe('2026-11-16 14:41 PST')
  })
})

describe('Updates grouped by day', () => {
  const rel = (version: string, date: string, summary = `Release ${version}`, extra: object = {}) =>
    ({ version, date, summary, digest: '- One.\n- Two.', url: 'https://example.com/wrong', ...extra })
  const feed = {
    releases: [
      rel('26.11.2500', '2026-11-25 13:27 PST', 'Parallel universes'),
      rel('26.11.2405', '2026-11-24 22:01 PST', 'Headlights light the ground'),
      rel('26.11.2400', '2026-11-24 00:36 PST', 'A darker backdrop'),
      rel('26.11.2308', '2026-11-23 23:37 PST'),
    ],
  }

  it('renders curated paragraphs as separate text spans inside the day toggle', () => {
    const body = {
      releases: [rel('26.11.2400', '2026-11-23 23:58 PST', 'Release headline')],
      days: { '2026-11-24': 'First\nparagraph.\r\n \r\n<second>\n\nThird.', '2026-11-23': 'Wrong day' },
    }
    const [day] = planUpdates(parseFeed(body), null, parseDaySummaries(body)).days
    // Record nodes created by the real day renderer in the CPU suite.
    class Element extends EventTarget {
      constructor(readonly tag: string) { super() }
      className = ''
      textContent = ''
      dataset = {}
      children: Element[] = []
      append(...nodes: Element[]) { this.children.push(...nodes) }
      setAttribute() {}
      insertAdjacentHTML() {}
    }
    vi.stubGlobal('document', { createElement: (tag: string) => new Element(tag) })
    try {
      const item = dayEntry({ ...day, expanded: false }) as unknown as Element
      const toggle = item.children[0].children[0]
      expect(toggle.tag).toBe('button')
      const summary = toggle.children.find(el => el.className === 'update-day-summary')!
      expect(summary.tag).toBe('span')
      expect(summary.children.map(el => [el.tag, el.className, el.textContent])).toEqual(
        ['First paragraph.', '<second>', 'Third.'].map(p => ['span', 'update-day-para', p]))
    } finally { vi.unstubAllGlobals() }
  })

  it('keeps a busy legacy day readable and every release accessible', () => {
    const releases = Array.from({ length: 98 }, (_, i) => rel(`26.11.${2400 + i}`, '', `Headline ${i}`))
    const [day] = planUpdates(parseFeed({ releases }), null, parseDaySummaries({})).days
    expect(day.summary).toBe('Headline 97 · Headline 96 · Headline 95')
    expect(day.releases).toHaveLength(98)
  })

  it('groups by the Pacific day in the version, never the date text or the viewer\'s zone', () => {
    // Bug: v26.11.2400, cut at 00:36 Pacific, filed under 23 November for a player in New York
    // or 24 November vs 25 for one in Tokyo. The version alone decides; the date string is
    // deliberately contradictory here and must not move it.
    const shifted = parseFeed({ releases: [rel('26.11.2400', '2026-11-23 21:36 PST'), rel('26.11.2308', '2026-11-24 02:37 PST')] })
    const days = planUpdates(shifted, null).days
    expect(days.map(d => [d.key, d.releases.map(r => r.release.version)])).toEqual([
      ['2026-11-24', ['26.11.2400']], ['2026-11-23', ['26.11.2308']],
    ])
    expect(planUpdates(parseFeed(feed), null).days.map(d => d.label)).toEqual(['25 November', '24 November', '23 November'])
    expect(versionDay('26.12.3107')?.key).toBe('2026-12-31')
  })

  it('includes every distinct daily headline and puts each beta on its own date', () => {
    const releases = parseFeed({ releases: [rel('26.12.205', '', 'Auroras', { betas: [
      rel('26.12.204', '', 'Canyon roads'), rel('26.12.203', '', 'Kelp forests'), rel('26.12.110', '', 'Reefs'),
    ] })] })
    const [today, yesterday] = planUpdates(releases, null).days
    expect(today.summary).toBe('Auroras · Canyon roads · Kelp forests')
    expect(today.releases.map(row => row.release.version)).toEqual(['26.12.205', '26.12.204', '26.12.203'])
    expect(yesterday.summary).toBe('Reefs')
  })

  it('marks the day that holds the running version, and only that day', () => {
    // Bug: "You are playing this" on the newest day when the player is on an older release.
    const days = planUpdates(parseFeed(feed), '26.11.2400').days
    expect(days.map(d => d.playing)).toEqual([false, true, false])
    expect(days[1].releases.filter(r => r.playing).map(r => r.release.version)).toEqual(['26.11.2400'])
    // A beta the player is on marks the day of the production release that contains it.
    const withBeta = parseFeed({ releases: [rel('26.11.2602', '2026-11-26 10:00 PST', 'P', { betas: [rel('26.11.2601', '2026-11-26 09:00 PST')] })] })
    expect(planUpdates(withBeta, '26.11.2601').days[0].playing).toBe(true)
  })

  it('links every release, beta and change to its own page on GitHub', () => {
    // Bug: every row linking the newest tag, or a feed's stale url sending a player elsewhere.
    const body = { releases: [...feed.releases, rel('26.11.2602', '2026-11-26 10:00 PST', 'P', {
      betas: [rel('26.11.2601', '2026-11-26 09:00 PST')],
      changes: [{ title: 'Water', commit: 'abc1234' }, { title: 'Bad', commit: 'javascript:alert(1)' }],
    })] }
    const entries = planUpdates(parseFeed(body), null).days.flatMap(d => d.releases)
    expect(entries).toHaveLength(6)
    // Production links its GitHub release; a beta has none, so it links its own notes file.
    for (const r of entries) {
      expect(r.href).toBe(r.beta
        ? `https://github.com/terran-labs/mira/blob/main/release-notes/releases/v${r.release.version}.md`
        : `https://github.com/terran-labs/mira/releases/tag/v${r.release.version}`)
    }
    expect(entries.filter(r => r.beta).map(r => r.release.version)).toEqual(['26.11.2601'])
    expect(entries[0].changes).toEqual([
      { title: 'Water', href: 'https://github.com/terran-labs/mira/commit/abc1234' }, { title: 'Bad', href: null },
    ])
  })

  it('shows the build\'s own entry as a beta on beta hosts and as production once promoted', () => {
    // Bug: the promoted bytes still calling the production release a beta on mira.cc, linking a
    // notes file instead of its GitHub release; or a beta.mira.cc page passing a beta off as production.
    const body = { build: '26.11.2602', releases: [rel('26.11.2602', '2026-11-26 10:00 PST', 'P', { channel: 'beta' }), ...feed.releases] }
    const own = (host: string) => planUpdates(parseFeed(body, host), null).days[0].releases[0]
    for (const host of ['mira.cc', 'www.mira.cc']) {
      expect(own(host)).toMatchObject({ beta: false, href: 'https://github.com/terran-labs/mira/releases/tag/v26.11.2602' })
    }
    for (const host of ['beta.mira.cc', 'mira-staging.example.workers.dev']) {
      expect(own(host)).toMatchObject({ beta: true, href: 'https://github.com/terran-labs/mira/blob/main/release-notes/releases/v26.11.2602.md' })
    }
    // Older entries are production on either host.
    expect(planUpdates(parseFeed(body, 'beta.mira.cc'), null).days[1].releases.every(r => !r.beta)).toBe(true)
  })

  it('shows a plain line for an empty or malformed feed instead of a broken sheet', () => {
    for (const body of [null, 'nonsense', {}, { releases: 'x' }, { releases: [] }, { releases: [null, 7, { version: 'release-41-g0b1c2d3' }, { summary: 'no version' }] }]) {
      expect(planUpdates(parseFeed(body), '26.11.2500')).toEqual({ days: [], empty: EMPTY_LINE })
    }
    // Half-broken entries still render as releases with what they have.
    const partial = planUpdates(parseFeed({ releases: [{ version: '26.11.2500' }] }), null)
    expect(partial.days[0].releases[0].release).toMatchObject({ version: '26.11.2500', summary: '', digest: '', date: '' })
  })

  it('opens the newest day and its newest release, and keeps the rest closed', () => {
    // Bug: What's new opening on a closed list, or on an old day.
    const days = planUpdates(parseFeed(feed), null).days
    expect(days.map(d => d.expanded)).toEqual([true, false, false])
    expect(days.flatMap(d => d.releases).filter(r => r.open).map(r => r.release.version)).toEqual(['26.11.2500'])
  })

  it('reads the live feeds from the address the page came from, so beta never points at production', () => {
    // Bug: a beta.mira.cc player told to update and sent to mira.cc.
    for (const url of [FEED_URL, VERSIONS_URL]) expect(url).toMatch(/^\/[^/]/)
  })
})

describe('Show more reaches the first release', () => {
  // 30 days of two releases each, 1 to 30 November, newest first.
  const day = (d: number, n: number) => ({ version: `26.11.${d * 100 + n}`, date: `2026-11-${String(d).padStart(2, '0')} 1${n}:00 PST`, summary: `Day ${d} release ${n}`, digest: '', url: '' })
  const history = Array.from({ length: 30 }, (_, i) => 30 - i).flatMap(d => [day(d, 1), day(d, 0)])
  const recent = parseFeed({ releases: history.slice(0, 15), older: '/releases-older.json' })
  const past = parseFeed({ releases: history.slice(15) })

  it('names the older file only as a root-relative .json path', () => {
    // Bug: a feed that names another site or a script, fetched by Show more.
    expect(olderUrl({ older: '/releases-older.json' })).toBe('/releases-older.json')
    for (const bad of ['https://evil.example/x.json', '//evil.example/x.json', '/../x.json', 'javascript:alert(1)', '/x.js', 7, undefined]) expect(olderUrl({ older: bad })).toBeNull()
  })

  it('never shows a day cut in two by the end of the recent file', () => {
    // Bug: 23 November shown with one of its two releases, because the other is in the older file.
    const pager = new DayPager(recent, '/releases-older.json', null)
    const shown = pager.days().slice(0, pager.shown)
    expect(shown.every(d => d.releases.length === 2)).toBe(true)
    expect(pager.needsOlder).toBe(true)
  })

  it('completes the visible split day and reads older-only copy when paging', () => {
    const split = new DayPager(parseFeed({ releases: history.slice(0, 1) }), '/older.json', null,
      { '2026-11-30': 'Latest copy.' })
    split.addOlder(parseFeed({ releases: history.slice(1) }), {
      '2026-11-30': 'Stale copy.', '2026-11-29': 'Older first.\n\nOlder second.',
    })
    expect(split.days()[0]).toMatchObject({ summary: 'Latest copy.' })
    expect(split.days()[0].releases).toHaveLength(2)
    expect(split.next()[0]).toMatchObject({ key: '2026-11-29', summary: 'Older first.\n\nOlder second.' })
  })

  it('fetches the older file once, then steps down to the very first release', () => {
    // Bug: history stopping at the end of the recent file, or a day lost or repeated at the seam.
    const pager = new DayPager(recent, '/releases-older.json', null)
    let fetches = 0
    const seen = pager.days().slice(0, pager.shown).map(d => d.key)
    while (!pager.done) {
      if (pager.needsOlder) { fetches++; pager.addOlder(past) }
      const step = pager.next()
      expect(step.length).toBeGreaterThan(0)
      expect(step.every(d => !d.expanded)).toBe(true)
      seen.push(...step.map(d => d.key))
    }
    expect(fetches).toBe(1)
    expect(new Set(seen).size).toBe(30)
    expect(seen.at(-1)).toBe('2026-11-01')
    expect(pager.first?.version).toBe('26.11.100')
  })

  it('shows everything at once and offers nothing more when the feed names no older file', () => {
    const pager = new DayPager(parseFeed({ releases: history }), null, null)
    expect(pager.shown).toBe(30)
    expect(pager.done).toBe(true)
  })
})

describe('Weekly Updates video (#536)', () => {
  it('validates strict 11-character YouTube video IDs and builds privacy-enhanced embed URLs', () => {
    for (const valid of ['M7lc1UVf-VE', 'aB3_dE6-gH9', '01234567890']) {
      expect(isValidYouTubeId(valid)).toBe(true)
      expect(youtubeEmbedUrl(valid)).toBe(`https://www.youtube-nocookie.com/embed/${valid}?autoplay=1&rel=0`)
    }
    for (const bad of ['', 'short', 'tooLongVideoId123', 'https://youtu.be/M7lc1UVf-VE', 'M7lc1UVf?x=1', 'M7lc1UVf/VE', 'M7lc1UVf VE', '<script>abc', null, 123]) {
      expect(isValidYouTubeId(bad)).toBe(false)
      if (typeof bad === 'string') expect(() => youtubeEmbedUrl(bad)).toThrow(/Invalid YouTube video ID/)
    }
  })

  it('maps Pacific calendar days to their Monday week key and drops malformed feed video rows', () => {
    expect(weekKey('2026-12-14')).toBe('2026-12-14') // Monday
    expect(weekKey('2026-12-18')).toBe('2026-12-14') // Friday
    expect(weekKey('2026-12-20')).toBe('2026-12-14') // Sunday
    expect(weekKey('2026-12-21')).toBe('2026-12-21') // Next Monday
    expect(weekKey('2026-02-31')).toBeNull()
    expect(weekLabel('2026-12-14', 2026)).toBe('Week of 14 December')
    expect(weekLabel('2026-12-14', 2027)).toBe('Week of 14 December 2026')

    const parsed = parseWeeklyVideos({
      videos: {
        '2026-12-14': { id: 'M7lc1UVf-VE', title: 'Volumetric clouds and Omega' },
        '2026-12-07': 'aB3_dE6-gH9',
        '2026-12-15': { id: 'M7lc1UVf-VE' }, // Tuesday, not a Monday
        '2026-11-30': { id: 'https://youtu.be/M7lc1UVf-VE' }, // Invalid ID
        'not-a-date': { id: 'M7lc1UVf-VE' },
      },
    })
    expect(parsed).toEqual({
      '2026-12-14': { id: 'M7lc1UVf-VE', title: 'Volumetric clouds and Omega' },
      '2026-12-07': { id: 'aB3_dE6-gH9' },
    })
  })

  it('attaches each weekly video once to the newest day of its week and leaves weeks without a video unchanged', () => {
    const rel = (version: string) => ({ version, date: '', summary: `Release ${version}`, digest: '- One.\n- Two.', url: '' })
    const body = {
      releases: [
        rel('26.12.2005'), // Sun of 2026-12-14 week
        rel('26.12.1801'), // Fri of 2026-12-14 week
        rel('26.12.1200'), // Sat of 2026-12-07 week (no video)
        rel('26.12.400'),  // Fri of 2026-11-30 week
      ],
      videos: {
        '2026-12-14': { id: 'M7lc1UVf-VE', title: 'Clouds and paint' },
        '2026-11-30': { id: 'aB3_dE6-gH9' },
      },
    }
    const plan = planUpdates(parseFeed(body), null, {}, parseWeeklyVideos(body))
    expect(plan.days.map(d => [d.key, d.video?.id ?? null, d.video?.title ?? null])).toEqual([
      ['2026-12-20', 'M7lc1UVf-VE', 'Clouds and paint'],
      ['2026-12-18', null, null],
      ['2026-12-12', null, null],
      ['2026-12-04', 'aB3_dE6-gH9', 'Week of 30 November'],
    ])

    // Older videos merge cleanly when DayPager loads the older chunk.
    const recent = parseFeed({ releases: [rel('26.12.2005')], older: '/releases-older.json' })
    const older = parseFeed({ releases: [rel('26.12.400')] })
    const pager = new DayPager(recent, '/releases-older.json', null, {}, { '2026-12-14': { id: 'M7lc1UVf-VE' } })
    pager.addOlder(older, {}, { '2026-11-30': { id: 'aB3_dE6-gH9', title: 'Winter builds' } })
    expect(pager.days().map(d => [d.key, d.video?.id ?? null, d.video?.title ?? null])).toEqual([
      ['2026-12-20', 'M7lc1UVf-VE', 'Week of 14 December'],
      ['2026-12-04', 'aB3_dE6-gH9', 'Winter builds'],
    ])
  })

  it('draws a procedural SVG poster with zero iframes or external URLs before tap, then mounts youtube-nocookie on tap and restores on close', () => {
    const svg = posterSvg('2026-12-14:M7lc1UVf-VE')
    expect(svg).toMatch(/^<svg\b/)
    expect(svg).not.toMatch(/https?:\/\/|youtube|ytimg|<img/i)

    class StubElement extends EventTarget {
      constructor(readonly tag: string) { super() }
      className = ''
      textContent = ''
      innerHTML = ''
      type = ''
      src = ''
      title = ''
      hidden = false
      dataset: Record<string, string | undefined> = {}
      attrs = new Map<string, string>()
      children: StubElement[] = []
      focused = false
      append(...nodes: StubElement[]) { this.children.push(...nodes) }
      replaceChildren(...nodes: StubElement[]) { this.children = [...nodes] }
      setAttribute(name: string, value: string) { this.attrs.set(name, value) }
      insertAdjacentHTML(_pos: string, html: string) { this.innerHTML += html }
      focus() { this.focused = true }
    }
    const walk = (root: StubElement): StubElement[] => [root, ...root.children.flatMap(walk)]

    vi.stubGlobal('document', { createElement: (tag: string) => new StubElement(tag) })
    try {
      const item = weekVideoEntry({
        week: '2026-12-14',
        id: 'M7lc1UVf-VE',
        label: 'Week of 14 December',
        title: 'Clouds and paint',
      }) as unknown as StubElement

      const beforeNodes = walk(item)
      expect(beforeNodes.some(n => n.tag === 'iframe')).toBe(false)
      for (const n of beforeNodes) {
        expect(n.src).toBe('')
        expect(n.innerHTML).not.toMatch(/https?:\/\/|youtube-nocookie|ytimg/i)
        for (const v of n.attrs.values()) expect(v).not.toMatch(/https?:\/\/|youtube-nocookie|ytimg/i)
      }

      const card = item.children[0]
      const closeBtn = beforeNodes.find(n => n.className.includes('update-video-close'))!
      const posterBtn = beforeNodes.find(n => n.className === 'update-video-poster')!
      expect(closeBtn.hidden).toBe(true)
      expect(closeBtn.className).toContain('card-close')
      expect(posterBtn.innerHTML).toContain('<svg class="update-video-art"')
      expect(card.dataset.playing).toBeUndefined()

      // Tap Play: poster swaps to privacy-enhanced YouTube embed iframe.
      posterBtn.dispatchEvent(new Event('click'))
      const afterPlay = walk(item)
      const iframe = afterPlay.find(n => n.tag === 'iframe')
      expect(iframe).toBeDefined()
      expect(iframe!.src).toBe('https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?autoplay=1&rel=0')
      expect(iframe!.attrs.get('referrerpolicy')).toBe('strict-origin-when-cross-origin')
      expect(card.dataset.playing).toBe('true')
      expect(closeBtn.hidden).toBe(false)

      // Tap Close: iframe is removed and procedural poster returns.
      closeBtn.dispatchEvent(new Event('click'))
      const afterClose = walk(item)
      expect(afterClose.some(n => n.tag === 'iframe')).toBe(false)
      const restoredPoster = afterClose.find(n => n.className === 'update-video-poster')
      expect(restoredPoster).toBeDefined()
      expect(restoredPoster!.focused).toBe(true)
      expect(card.dataset.playing).toBeUndefined()
      expect(closeBtn.hidden).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
