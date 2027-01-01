/**
 * Blocking hygiene guard for Mira's agent instruction architecture.
 *
 * Lives in tests/core/ so it runs on every GitHub PR check, every Factory issue gate,
 * every beta gate, and every full suite run. Prevents AGENTS.md truncation, broken
 * cross-doc links/anchors, orphaned skills or scoped guides, and chronological bloat.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '../..')

const ROOT_AGENTS_MAX_BYTES = 4 * 1024
const FOREMAN_HEADING = '## Coordinator / Factory Foreman mode'
const FOREMAN_HEADING_MAX_OFFSET_BYTES = 512
const PICO_DIR = '.claude/skills/mira-pico-factory'
const PICO_SKILL = `${PICO_DIR}/SKILL.md`
const SCOPED_AGENTS_MAX_BYTES = 8 * 1024
const SKILL_MAX_BYTES = 8 * 1024

const ARCHIVED_LEGACY_FILES = [
  'BACKLOG.md',
  'LANES.md',
  'MORNING-HANDOFF.md',
  'FOLLOW-ON-ACCEPTANCE.md',
  'PLANETS-LAB-BRIEF.md',
  'VEGETATION-LAB-BRIEF.md',
  'WATER-LAB-BRIEF.md',
]

function walkNamed(dir: string, targetName: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkNamed(full, targetName, out)
    else if (entry.isFile() && entry.name === targetName) out.push(full)
  }
  return out
}

function readUtf8(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8')
}

function byteSize(relPath: string): number {
  return statSync(join(ROOT, relPath)).size
}

/** GitHub-style heading slug for verifying intra-repo `#anchor` links. */
function headingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>()
  const counts = new Map<string, number>()
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, '')
  for (const line of withoutFences.split('\n')) {
    const match = /^#{1,6}\s+(.+?)\s*$/.exec(line)
    if (!match) continue
    const base = match[1]
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s+/g, '-')
    const seen = counts.get(base) ?? 0
    counts.set(base, seen + 1)
    slugs.add(seen === 0 ? base : `${base}-${seen}`)
  }
  return slugs
}

function stripCodeAndComments(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/`[^`]*`/g, '')
}

function findDashViolations(markdown: string): string[] {
  const cleaned = stripCodeAndComments(markdown)
  const hits: string[] = []
  for (const m of cleaned.matchAll(/[—–]/g)) hits.push(`typographic dash "${m[0]}"`)
  for (const m of cleaned.matchAll(/(?<![-a-zA-Z0-9])--(?![-a-zA-Z0-9>])/g)) {
    hits.push(`prose double-hyphen "${m[0]}"`)
  }
  return hits
}

function scopedAgentsRelPaths(): string[] {
  return walkNamed(join(ROOT, 'src'), 'AGENTS.md')
    .map((abs) => relative(ROOT, abs))
    .sort()
}

function skillRelPaths(): string[] {
  return walkNamed(join(ROOT, '.claude', 'skills'), 'SKILL.md')
    .map((abs) => relative(ROOT, abs))
    .sort()
}

// Scope the companion checks to Pico. Other skills have separate reference libraries.
const picoReferences = readdirSync(join(ROOT, PICO_DIR), { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'SKILL.md')
  .map(entry => `${PICO_DIR}/${entry.name}`)
const evergreenDocs = ['AGENTS.md', ...scopedAgentsRelPaths(), ...skillRelPaths(), ...picoReferences]
const docsToCheck = [...evergreenDocs, 'ops/PROTOCOL.md']

describe('agent instruction architecture and hygiene', () => {
  it('keeps root AGENTS.md within 4 KiB with no duplicate root shims', () => {
    expect(existsSync(join(ROOT, 'AGENTS.md'))).toBe(true)
    expect(byteSize('AGENTS.md'), 'Move details to scoped guides and skills to stay within 4 KiB').toBeLessThanOrEqual(ROOT_AGENTS_MAX_BYTES)
    expect(readUtf8('AGENTS.md'), 'Keep factory operations in Pico').not.toMatch(/get_account_usage|unshipped-report/i)
    expect(existsSync(join(ROOT, 'CLAUDE.md')), 'CLAUDE.md shim risks double injection alongside AGENTS.md').toBe(false)
    expect(existsSync(join(ROOT, 'GEMINI.md')), 'GEMINI.md shim risks double injection alongside AGENTS.md').toBe(false)
  })

  it('pins the Coordinator / Factory Foreman mode heading within the first 512 bytes of root AGENTS.md', () => {
    const rootBuf = readFileSync(join(ROOT, 'AGENTS.md'))
    const offset = rootBuf.indexOf(Buffer.from(`\n${FOREMAN_HEADING}\n`, 'utf8'))
    expect(offset, `root AGENTS.md must contain "${FOREMAN_HEADING}"`).toBeGreaterThanOrEqual(0)
    expect(
      offset + 1,
      `"${FOREMAN_HEADING}" must start within the first ${FOREMAN_HEADING_MAX_OFFSET_BYTES} bytes of AGENTS.md so compactions and profile switches never bury or truncate it`,
    ).toBeLessThan(FOREMAN_HEADING_MAX_OFFSET_BYTES)
    const section = rootBuf.subarray(offset + 1).toString('utf8').split(/\n#{1,2}\s/, 1)[0]
    expect(section, 'The Foreman section must direct coordinators to Pico').toContain(PICO_SKILL)
  })

  it('keeps scoped src/**/AGENTS.md guides lean and indexed from root AGENTS.md', () => {
    const rootText = readUtf8('AGENTS.md')
    const scoped = scopedAgentsRelPaths()
    expect(scoped).toEqual(
      expect.arrayContaining(['src/ui/AGENTS.md', 'src/vehicles/AGENTS.md', 'src/world/AGENTS.md']),
    )
    for (const rel of scoped) {
      expect(byteSize(rel), `${rel} exceeded ${SCOPED_AGENTS_MAX_BYTES} B`).toBeLessThanOrEqual(SCOPED_AGENTS_MAX_BYTES)
      expect(rootText, `root AGENTS.md must reference ${rel}`).toContain(rel)
    }
  })

  it('keeps every repo skill lean, well-formed, and indexed from root AGENTS.md', () => {
    const rootText = readUtf8('AGENTS.md')
    const skills = skillRelPaths()
    expect(skills).toEqual(
      expect.arrayContaining([
        '.claude/skills/mira-art-style/SKILL.md',
        '.claude/skills/mira-performance/SKILL.md',
        PICO_SKILL,
        '.claude/skills/mira-github-story/SKILL.md',
        '.claude/skills/mira-release-notes/SKILL.md',
      ]),
    )
    for (const rel of skills) {
      const text = readUtf8(rel)
      const folderName = rel.split('/')[2]
      expect(byteSize(rel), `${rel} exceeded ${SKILL_MAX_BYTES} B`).toBeLessThanOrEqual(SKILL_MAX_BYTES)
      const fm = /^---\n([\s\S]*?)\n---/.exec(text)
      expect(fm, `${rel} is missing YAML frontmatter`).not.toBeNull()
      expect(fm?.[1]).toMatch(new RegExp(`^name:\\s*${folderName}\\s*$`, 'm'))
      expect(fm?.[1]).toMatch(/^description:\s*\S.+$/m)
      expect(rootText, `root AGENTS.md must index ${rel}`).toContain(rel)
    }
  })

  it('keeps the Pico entry and its companion guides small', () => {
    expect(byteSize(PICO_SKILL)).toBeLessThan(4 * 1024)
    for (const rel of picoReferences) {
      expect(byteSize(rel), rel).toBeLessThan(SKILL_MAX_BYTES)
      expect(stripCodeAndComments(readUtf8(rel)), rel).not.toMatch(/-{2}/)
    }
  })

  it('enforces prose dash hygiene and prevents chronological war-story creep in evergreen instructions', () => {
    for (const rel of docsToCheck) {
      expect(findDashViolations(readUtf8(rel)), `${rel} has forbidden dashes`).toEqual([])
    }

    for (const rel of evergreenDocs) {
      const text = readUtf8(rel)
      expect(
        text,
        `${rel} should stay evergreen; move dated owner quotes and incident histories into ops/DECISIONS.md`,
      ).not.toMatch(/^\s*(?:[-*]\s+)?(?:\*\*)?(?:Set by the owner on|Owner direction,\s+\d+|Set down on|\d{1,2} [A-Za-z]+ \d{4})\b/m)
    }
  })

  it('resolves all relative markdown links, anchors, and canonical doc references', () => {
    const unlinked = new Set(picoReferences)
    const slugCache = new Map<string, Set<string>>()
    const slugsOf = (absPath: string): Set<string> => {
      let cached = slugCache.get(absPath)
      if (!cached) {
        cached = headingSlugs(readFileSync(absPath, 'utf8'))
        slugCache.set(absPath, cached)
      }
      return cached
    }

    for (const rel of docsToCheck) {
      const absSource = join(ROOT, rel)
      const text = readUtf8(rel)
      const cleaned = text.replace(/```[\s\S]*?```/g, '')

      // 1. Markdown links [label](target)
      for (const m of cleaned.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
        const raw = m[1]
        if (/^(?:https?:|mailto:)/.test(raw)) continue
        const [targetPath, anchor] = raw.split('#')
        const resolved = targetPath ? resolve(dirname(absSource), targetPath) : absSource
        if (rel === PICO_SKILL) unlinked.delete(relative(ROOT, resolved))
        expect(existsSync(resolved), `${rel} links to missing file ${raw}`).toBe(true)
        if (anchor) {
          expect(slugsOf(resolved).has(anchor), `${rel} links to missing anchor #${anchor} in ${targetPath}`).toBe(true)
        }
      }

      // 2. Backtick repo paths to governed docs, ops files, skills, and AGENTS.md guides
      for (const m of cleaned.matchAll(/`((?:AGENTS\.md|(?:ops|docs|src|\.claude\/skills|release-notes)\/[A-Za-z0-9._/-]+\.md)(?:#[a-z0-9-]+)?)`/g)) {
        const [targetPath, anchor] = m[1].split('#')
        if (targetPath.includes('*') || targetPath.includes('<') || targetPath.includes('YYYY')) continue
        const resolved = join(ROOT, targetPath)
        expect(existsSync(resolved), `${rel} cites missing path ${m[1]}`).toBe(true)
        if (anchor) {
          expect(slugsOf(resolved).has(anchor), `${rel} cites missing anchor #${anchor} in ${targetPath}`).toBe(true)
        }
      }
    }

    expect([...unlinked], `Link each Pico reference from ${PICO_SKILL}`).toEqual([])
    // Preserve anchor linked from docs/ART-STYLE.md
    expect(slugsOf(join(ROOT, 'AGENTS.md')).has('distance-fog-and-occlusion')).toBe(true)
  })

  it('keeps archived historical ops snapshots and early lab briefs in ops/archive/', () => {
    expect(existsSync(join(ROOT, 'ops/archive/README.md'))).toBe(true)
    for (const name of ARCHIVED_LEGACY_FILES) {
      expect(existsSync(join(ROOT, 'ops/archive', name)), `missing ops/archive/${name}`).toBe(true)
      expect(existsSync(join(ROOT, name)), `${name} must stay archived in ops/archive/`).toBe(false)
      expect(existsSync(join(ROOT, 'ops', name)), `ops/${name} must stay archived in ops/archive/`).toBe(false)
    }
  })
})
