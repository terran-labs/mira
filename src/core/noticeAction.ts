// No UI imports. Recovery must work before the lobby or its styles arrive.
export const noticeIcons = {
  lobby: '<circle cx="12" cy="12" r="6.5"/><ellipse cx="12" cy="12" rx="11.5" ry="3.5" transform="rotate(-32 12 12)"/>',
  reload: '<path d="M3 4v6h6M3.3 10a9 9 0 1 1 1.3 7"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H4v13h1"/>',
  cancel: '<path d="m5 5 14 14M19 5 5 19"/>',
}

export function noticeIcon(icon: keyof typeof noticeIcons): string {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${noticeIcons[icon]}</svg>`
}

const css = `
.mira-notice-action {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  box-sizing: border-box; min-height: 44px; padding: 10px 24px;
  border: 1px solid var(--holo-edge, rgb(236 240 246 / .28)); border-radius: 999px;
  color: var(--s3-ink, #efefef); background: var(--glass-body, rgb(255 255 255 / .05));
  font: inherit; line-height: 1; text-decoration: none; cursor: pointer;
  transition: background-color 180ms cubic-bezier(.22, 1, .36, 1),
    border-color 180ms cubic-bezier(.22, 1, .36, 1), box-shadow 180ms cubic-bezier(.22, 1, .36, 1);
}
.mira-notice-action svg { flex: none; }
.mira-notice-action:hover, .mira-notice-action:focus-visible {
  background-color: var(--btn-hover-bg, rgb(255 255 255 / .13));
  border-color: var(--btn-hover-border, rgb(255 255 255 / .56));
  box-shadow: var(--btn-hover-glow, 0 0 14px rgb(255 255 255 / .18), inset 0 1px 0 rgb(255 255 255 / .18));
}
.mira-notice-action:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
@media (prefers-reduced-motion: reduce) { .mira-notice-action { transition: none; } }
`

type Action = { label: string } & (
  | { href: string; icon: 'lobby' }
  | { run(): void; icon: 'reload' | 'cancel' }
)

export function createNoticeAction(doc: Pick<Document, 'head' | 'createElement' | 'getElementById'>, action: Action) {
  if (!doc.getElementById('mira-notice-style')) {
    const style = doc.createElement('style')
    style.id = 'mira-notice-style'
    style.textContent = css
    doc.head.append(style)
  }
  const control = 'href' in action ? doc.createElement('a') : doc.createElement('button')
  control.className = 'mira-notice-action'
  if ('href' in action) control.setAttribute('href', action.href)
  else {
    control.setAttribute('type', 'button')
    control.addEventListener('click', action.run)
  }
  // Only fixed icon paths are markup. Never parse the label as HTML.
  control.innerHTML = noticeIcon(action.icon)
  const label = doc.createElement('span')
  label.textContent = action.label
  control.append(label)
  return control
}
