import { describe, expect, it, vi } from 'vitest'
import { createPhoneHome } from '../../src/world/ufo/phoneHome'
import { OPAL_SHAPES } from '../../src/world/ufo/motion/opalVisitSwitch'

type Home = ReturnType<typeof createPhoneHome>
type Load = Parameters<Home['mount']>[0]['load']
type Request = Parameters<Load>[0]

function setup(random = () => 0) {
  let playable = false
  const phone = createPhoneHome(random)
  const driver = { update: vi.fn(), dispose: vi.fn() }
  const hold = vi.fn()
  const requests: Request[] = []
  const load = vi.fn(async (request: Request) => {
    requests.push(request)
    return driver
  })
  const session = phone.mount({ playable: () => playable, hold, load })
  return {
    phone, session, driver, hold, requests, load,
    enter() { playable = true; session.update(0, 0) },
  }
}

describe('Phone home', () => {
  it('publishes the playable and busy states and runs only the current visit', async () => {
    const { phone, session, driver, hold, requests, load, enter } = setup()
    const states: Array<[boolean, boolean]> = []
    const unsubscribe = phone.subscribe(() => states.push([phone.available, phone.busy]))
    expect(phone.call()).toBe(false)
    expect(load).not.toHaveBeenCalled()
    enter()
    expect(phone.call()).toBe(true)
    expect(phone.busy).toBe(true)
    expect(phone.call()).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
    session.update(.1, .5)
    expect(driver.update).not.toHaveBeenCalled()
    await Promise.resolve()
    requests[0].hold(true)
    expect(hold).toHaveBeenLastCalledWith(true)
    session.update(.1, .5)
    expect(driver.update).toHaveBeenCalledWith(.1, .5)
    expect(phone.busy).toBe(true)
    requests[0].onEnd()
    expect(driver.dispose).toHaveBeenCalledTimes(1)
    expect(hold).toHaveBeenLastCalledWith(false)
    expect(requests[0].signal.aborted).toBe(true)
    session.update(.1, .5)
    expect(driver.update).toHaveBeenCalledTimes(1)
    expect(states).toEqual([[true, false], [true, true], [true, false]])
    unsubscribe()
    session.dispose()
    expect(states).toHaveLength(3)
    expect(phone.available).toBe(false)
  })

  it('chooses from the three study shapes with their original finishes and avoids immediate repeats', async () => {
    const samples = [0, .99, .99]
    const { phone, session, requests, enter } = setup(() => samples.shift()!)
    enter()
    for (const index of [0, 2, 1]) {
      expect(phone.call()).toBe(true)
      await Promise.resolve()
      const visit = requests.at(-1)!
      expect(visit.choice).toEqual({ shape: OPAL_SHAPES[index], finish: OPAL_SHAPES[index].finish })
      visit.onEnd()
    }
    session.dispose()
  })

  it('reserves the same slot for a study link and preserves its explicit finish', async () => {
    const { phone, session, requests, enter } = setup()
    const choice = { shape: OPAL_SHAPES[0], finish: OPAL_SHAPES[1].finish }
    expect(session.startLinked(choice)).toBe(true)
    expect(phone.available).toBe(false)
    expect(phone.busy).toBe(true)
    enter()
    expect(phone.call()).toBe(false)
    await Promise.resolve()
    expect(requests[0].choice).toBe(choice)
    requests[0].onEnd()
    expect(phone.call()).toBe(true)
    session.dispose()
  })

  it('disposes a late load after cancellation without clearing the newer visit', async () => {
    const phone = createPhoneHome()
    const old = { dispose: vi.fn() }, next = { update: vi.fn(), dispose: vi.fn() }
    const requests: Request[] = []
    let finishLoad!: (driver: typeof old) => void
    const session = phone.mount({
      playable: () => true,
      hold: vi.fn(),
      load(request) {
        requests.push(request)
        return requests.length === 1 ? new Promise(resolve => { finishLoad = resolve }) : Promise.resolve(next)
      },
    })
    expect(phone.call()).toBe(true)
    session.cancel()
    expect(requests[0].signal.aborted).toBe(true)
    expect(phone.call()).toBe(true)
    finishLoad(old)
    await Promise.resolve()
    expect(old.dispose).toHaveBeenCalledTimes(1)
    requests[0].onEnd()
    expect(phone.busy).toBe(true)
    session.update(.1, 0)
    expect(next.update).toHaveBeenCalledOnce()
    session.dispose()
    expect(next.dispose).toHaveBeenCalledOnce()
    expect(phone.busy).toBe(false)
    expect(phone.call()).toBe(false)
  })

  it('releases the slot after both load and frame failures', async () => {
    const { phone, session, driver, load, enter } = setup()
    enter()
    load.mockRejectedValueOnce(new Error('load failed'))
    expect(phone.call()).toBe(true)
    await Promise.resolve()
    expect(phone.busy).toBe(false)
    driver.update.mockImplementationOnce(() => { throw new Error('flight failed') })
    expect(phone.call()).toBe(true)
    await Promise.resolve()
    session.update(.1, 0)
    expect(phone.busy).toBe(false)
    expect(driver.dispose).toHaveBeenCalledOnce()
    session.dispose()
  })
})
