import { CREATOR_KEY_EVENT, creatorKey, forgetCreatorKey, storeCreatorKey } from '../core/creatorKey'

// Everything a player can read here calls it the "Dimensional portal" (the owner, 25 Nov 2026):
// no visible text says creator or key-for-what, and no message confirms anything about a key.
export const PORTAL_OPENED = 'mira:portal-opened'
export const PORTAL_TITLE = 'Dimensional portal'
const SAVED = 'Saved on this device.'
const SIGNED_OUT = 'Closed on this device.'
const NOT_A_KEY = 'That does not look like a key.'

export function creatorKeyRow(signal: AbortSignal): HTMLElement {
  const row = document.createElement('div'); row.className = 'creator-key-row'
  let note = ''
  const render = () => {
    const status = document.createElement('p'); status.className = 'creator-key-note'; status.setAttribute('role', 'status'); status.textContent = note
    if (creatorKey()) {
      const out = document.createElement('button'); out.type = 'button'; out.className = 'creator-key-button'
      out.textContent = 'Close the portal on this device'
      out.addEventListener('click', () => { note = SIGNED_OUT; forgetCreatorKey() }, { signal })
      row.replaceChildren(out, status)
      return
    }
    const form = document.createElement('form'); form.className = 'creator-key-form'
    const field = document.createElement('div'); field.className = 'creator-key-field wi-pill-field'
    const label = document.createElement('label'); label.className = 'wi-pill-label'; label.textContent = 'Key'
    const input = document.createElement('input')
    input.id = 'creator-portal-key'
    input.type = 'password'; input.name = 'portal'; input.className = 'creator-key-input wi-pill-input'
    input.autocomplete = 'off'; input.spellcheck = false
    input.setAttribute('autocapitalize', 'off'); input.setAttribute('autocorrect', 'off')
    // Password managers would offer to save it, and some ignore autocomplete=off for passwords.
    input.setAttribute('data-1p-ignore', ''); input.setAttribute('data-lpignore', 'true')
    input.setAttribute('aria-label', PORTAL_TITLE); input.placeholder = 'Enter your key'
    label.htmlFor = input.id
    field.append(label, input)
    const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'creator-key-button'; submit.textContent = 'Open'
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      // Set first: a stored key redraws every row (CREATOR_KEY_EVENT), this one with the note.
      note = SAVED
      // Before entering a room the Vite preview has no welcome yet.
      const ok = storeCreatorKey(input.value, import.meta.env.DEV)
      // The field is emptied either way: the key is never left on screen or in the DOM.
      input.value = ''
      if (ok) row.dispatchEvent(new Event(PORTAL_OPENED, { bubbles: true }))
      else { note = NOT_A_KEY; status.textContent = note }
    }, { signal })
    form.append(field, submit)
    row.replaceChildren(form, status)
  }
  window.addEventListener(CREATOR_KEY_EVENT, render, { signal })
  render()
  return row
}
