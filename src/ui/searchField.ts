/** Shared inspector and lobby search affordances. Clear keeps the keyboard open. */
export const SEARCH_TOOLS = `<svg class="rail-search-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10.5 16.5a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM15 15l4.8 4.8"/></svg>
  <span class="rail-search-end"><button type="button" class="rail-search-clear" aria-label="Clear search"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 7l10 10M17 7 7 17"/></svg></button></span>`

export function bindSearchClear(host: HTMLElement, search: HTMLInputElement, signal: AbortSignal): void {
  const clear = host.querySelector<HTMLButtonElement>('.rail-search-clear')!
  clear.addEventListener('pointerdown', event => event.preventDefault(), { signal })
  clear.addEventListener('click', () => {
    search.value = ''
    search.dispatchEvent(new Event('input', { bubbles: true }))
    search.focus()
  }, { signal })
}
