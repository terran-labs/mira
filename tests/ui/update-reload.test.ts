import { afterEach, expect, it, vi } from 'vitest'
import { consumeUpdateReload, openUpdatesWhenReady, reloadForUpdate } from '../../src/ui/updates/updateReload'
import { UpdateNotice } from '../../src/ui/updates/UpdateNotice'

class NoticeElement extends EventTarget {
  innerHTML = ''
  textContent = ''
  hidden = false
  setAttribute() {}
  private children = new Map<string, NoticeElement>()
  querySelector(selector: string): NoticeElement {
    if (!this.children.has(selector)) this.children.set(selector, new NoticeElement())
    return this.children.get(selector)!
  }
}

afterEach(() => vi.unstubAllGlobals())

it('offers one lobby action and the in-play reload chip while release notes are unavailable', async () => {
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')))
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn() })
  const reload = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload)
  const loading = notice.show('26.12.0501')
  expect(notice.chip.hidden).toBe(false)
  expect(notice.chip.innerHTML).toMatch(/<svg[^>]+aria-hidden="true"/)
  expect(notice.chip.innerHTML).toContain('Reload to update')
  expect(notice.chip.querySelector('.rail-update-version')?.textContent).toBe('v26.12.0501')
  expect([...notice.banner.innerHTML.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(match => match[1])).toEqual(['Reload', '×'])
  await loading
  notice.chip.dispatchEvent(new Event('click'))
  notice.banner.querySelector('.update-reload')!.dispatchEvent(new Event('click'))
  expect(sessionStorage.setItem).toHaveBeenCalledTimes(2)
  expect(reload).toHaveBeenCalledTimes(2)
  await notice.show('')
  expect(notice.chip.querySelector('.rail-update-version')?.textContent).toBe('')
})

it.each([false, true])('opens once after reload with a pending world entry of %s', entering => {
  const values = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    setItem: values.set.bind(values), getItem: values.get.bind(values), removeItem: values.delete.bind(values),
  })
  const frame = vi.fn()
  vi.stubGlobal('requestAnimationFrame', frame)
  const shell = { transitioning: entering, showUpdates: vi.fn() }
  const boot = vi.fn(() => { if (consumeUpdateReload()) openUpdatesWhenReady(shell) })
  reloadForUpdate(boot)
  expect(boot).toHaveBeenCalledOnce()
  if (entering) {
    expect(shell.showUpdates).not.toHaveBeenCalled()
    shell.transitioning = false
    frame.mock.calls[0][0]()
  }
  boot()
  expect(shell.showUpdates).toHaveBeenCalledOnce()
})
