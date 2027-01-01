import { CARD_CLOSE } from './cardClose'
import { parsePreviewManifest } from './previewManifest'
import './previewPopover.css'

declare const __MIRA_COMMIT__: string | null

export function mountPreviewBuild(lobby: HTMLElement, data: unknown): void {
  const { commit, builtAt, features } = parsePreviewManifest(data)
  // A tab might have loaded its scripts just before the preview changed.
  if (__MIRA_COMMIT__ && !__MIRA_COMMIT__.startsWith(commit)) return
  const stamp = new Date(builtAt).toLocaleString('en-US', {
    timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
  const pill = document.createElement('button')
  pill.type = 'button'
  pill.className = 'preview-build liquid-glass'
  pill.textContent = `Live · ${commit.slice(0, 8)}`
  pill.title = `Built ${stamp}. Show ${features.length} preview issues`
  pill.setAttribute('aria-haspopup', 'dialog')

  const card = document.createElement('section')
  card.className = 'preview-issues modal-card'
  card.popover = 'auto'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', 'Live preview issues')
  card.innerHTML = `<header data-scroll-header-rule>
    <div><strong></strong><time></time></div>
    <button type="button" class="card-close" aria-label="Close" autofocus>${CARD_CLOSE}</button>
  </header><ul data-scroll-header-body tabindex="0"></ul>`
  const heading = card.querySelector('strong')!
  heading.textContent = `mira-live · ${commit.slice(0, 8)}`
  heading.title = commit
  const time = card.querySelector('time')!
  time.dateTime = builtAt
  time.textContent = `${stamp} · ${features.length} ${features.length === 1 ? 'issue' : 'issues'}`
  const list = card.querySelector('ul')!
  for (const { issue, title, sha } of features) {
    const row = document.createElement('li')
    const id = document.createElement('b')
    const revision = document.createElement('code')
    id.textContent = '#' + issue
    revision.textContent = sha.slice(0, 8)
    revision.title = sha
    row.append(id, title, revision)
    list.append(row)
  }
  pill.popoverTargetElement = card
  const close = card.querySelector('button')!
  close.popoverTargetElement = card
  close.popoverTargetAction = 'hide'
  lobby.append(pill, card)
}
