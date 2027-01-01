import { ALL_VANITY_SLUGS, VANITY_ALIASES, VANITY_GROUPS, vanityAliasUrl, type VanityAliasEntry } from '../../../shared/vanityAliases'
import { biomeGlyph } from '../../ui/galaxy/biomeGlyphs'
import { copyText } from './clipboard'

const copyIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/></svg>'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function activeOrigin(): string {
  const origin = globalThis.location?.origin
  return origin && origin !== 'null' ? origin : 'https://mira.cc'
}

function displayHost(origin: string): string {
  try { return new URL(origin).host }
  catch { return 'mira.cc' }
}

function linkCard(entry: VanityAliasEntry, origin: string, signal: AbortSignal) {
  const article = element('article', 'feature-card gem share-link-card')
  const info = element('div', 'feature-info')
  const title = element('h4', 'gem-title', entry.title)
  const mark = element('span', 'gem-mark')
  mark.innerHTML = biomeGlyph(entry.planet)
  title.prepend(mark)

  const primaryHref = vanityAliasUrl(entry.slug, origin)
  const displayUrl = `${displayHost(origin)}/${entry.slug}`
  const code = element('code', 'share-link-url', displayUrl)
  code.title = primaryHref

  const actions = element('div', 'feature-actions')
  const open = element('a', 'feature-action', 'Open')
  open.href = primaryHref
  open.target = '_top'
  open.setAttribute('aria-label', `Open ${entry.title} (${displayUrl})`)

  const copy = element('button', 'feature-action gem-copy')
  copy.type = 'button'
  copy.innerHTML = copyIcon
  const label = element('span', '', 'Copy Link')
  label.setAttribute('aria-live', 'polite')
  copy.append(label)
  let reset: ReturnType<typeof setTimeout>
  copy.addEventListener('click', async () => {
    const copied = await copyText(primaryHref)
    if (signal.aborted) return
    clearTimeout(reset)
    label.textContent = copied ? 'Copied' : 'Copy failed'
    reset = setTimeout(() => { label.textContent = 'Copy Link' }, 1800)
  }, { signal })
  signal.addEventListener('abort', () => clearTimeout(reset), { once: true })
  actions.append(open, copy)

  info.append(title, element('p', '', entry.description), code)

  if (entry.aliases?.length) {
    const aliasRow = element('div', 'share-alias-row')
    aliasRow.append(element('span', 'share-alias-label', 'Also'))
    for (const alias of entry.aliases) {
      const aliasHref = vanityAliasUrl(alias, origin)
      const chip = element('button', 'share-alias-chip', `/${alias}`)
      chip.type = 'button'
      chip.setAttribute('aria-label', `Copy ${displayHost(origin)}/${alias}`)
      let chipReset: ReturnType<typeof setTimeout>
      chip.addEventListener('click', async () => {
        const copied = await copyText(aliasHref)
        if (signal.aborted) return
        clearTimeout(chipReset)
        chip.textContent = copied ? `Copied /${alias}` : 'Copy failed'
        chipReset = setTimeout(() => { chip.textContent = `/${alias}` }, 1600)
      }, { signal })
      signal.addEventListener('abort', () => clearTimeout(chipReset), { once: true })
      aliasRow.append(chip)
    }
    info.append(aliasRow)
  }

  info.append(actions)
  article.append(info)
  return article
}

export function mountShareableLinks(main: HTMLElement, signal: AbortSignal) {
  const origin = activeOrigin()
  const host = displayHost(origin)
  const panel = element('section', '')
  panel.id = 'shareable-links'
  panel.setAttribute('aria-labelledby', 'shareable-links-title')

  const header = element('div', 'showcase-head')
  const title = element('h2', '', 'Shareable Links')
  title.id = 'shareable-links-title'
  const intro = element(
    'p',
    'share-links-intro',
    `${VANITY_ALIASES.length} curated destinations (${ALL_VANITY_SLUGS.length} short links) on ${host}. Each link opens the galaxy lobby directly to that planet with its arrival card ready.`,
  )
  header.append(element('p', '', 'SolarForge'), title, intro)

  const grid = element('div', 'build-cards')
  for (const group of VANITY_GROUPS) {
    const heading = element('h3', 'cards-title share-group-head')
    const mark = element('span', 'share-group-mark')
    mark.innerHTML = biomeGlyph(group.planet)
    const count = group.entries.reduce((sum, item) => sum + 1 + (item.aliases?.length ?? 0), 0)
    const meta = element('span', 'share-group-count', `${count} ${count === 1 ? 'link' : 'links'}`)
    heading.append(mark, element('span', '', group.worldName), meta)
    grid.append(heading)
    for (const entry of group.entries) {
      grid.append(linkCard(entry, origin, signal))
    }
  }

  panel.append(header, grid)
  main.prepend(panel)
}
