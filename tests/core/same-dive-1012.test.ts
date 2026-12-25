/** Throwaway check for #1012: without a link, the dive goes through the same camera path as c7c8a2485, to the last bit. Not for merging. */
import { expect, it, vi } from 'vitest'

const DT = 1 / 60
interface Case { fall: number; ease: number; wrap: number; drive: number; heading: number; lands?: number }

async function trace(was: boolean, c: Case): Promise<number[]> {
  vi.resetModules(); vi.doUnmock('../../src/core/ChaseCamera'); vi.doUnmock('../../src/core/arrival')
  if (was) {
    vi.doMock('../../src/core/ChaseCamera', async () => ({ ...(await import('../../src/core/ChaseCameraWas')) }))
    vi.doMock('../../src/core/arrival', async () => ({ ...(await import('../../src/core/arrivalWas')) }))
  }
  const THREE: any = await import('three/webgpu')
  const { ChaseCamera }: any = await import('../../src/core/ChaseCamera')
  const { emptyInput }: any = await import('../../src/core/Input')
  const Shell: any = was ? (await import('../../src/ui/ShellWas')).Shell : (await import('../../src/ui/Shell')).Shell
  // The old camera really is the old one.
  expect('linkLens' in ChaseCamera.prototype).toBe(!was)
  const lens = new THREE.PerspectiveCamera(65, 16 / 9, .5, 2000), object = new THREE.Object3D(), v = { x: 0, y: 0, z: 0 }
  const heightAt = (x: number, z: number) => 3 * Math.sin(x / 9) + 2 * Math.cos(z / 7)
  const terrain = { size: 2048, wrapSize: c.wrap || undefined, heightAt }
  const chase = new ChaseCamera({ camera: lens, canvas: new EventTarget(), input: { state: emptyInput(), suspended: false } }, terrain)
  const put = () => { object.position.y = heightAt(object.position.x, object.position.z) + .6; object.rotation.set(0, c.heading, 0); object.updateMatrixWorld(true) }
  object.position.set(300, 0, -40); put()
  chase.setVehicle({ kind: 'buggy', object, zorb: { active: false, radius: 0 }, teleportSeq: 0, body: { isValid: () => true, linvel: () => v, translation: () => object.position } })
  const out: number[] = []
  const frame = () => {
    object.position.x += v.x * DT; object.position.z += v.z * DT; put()
    chase.update(DT)
    out.push(...lens.position.toArray(), ...lens.quaternion.toArray().slice(0, 4), lens.fov, lens.near)
  }
  const shell: any = { arrivalVehicle: () => ({ x: object.position.x, z: object.position.z, heading: c.heading, altitude: .6 }), ground: terrain, cinematic: chase, telemetry: { altitude: .6 } }
  const pose = (t: number) => Shell.prototype.descentPose.call(shell)(t)
  for (let i = 0; i < 30; i++) frame()
  pose(0); lens.position.copy(shell.descentTop)
  const n = Math.round(c.fall / DT), stop = Math.round(n * (c.lands ?? 1))
  for (let i = 1; i <= stop; i++) { pose(i / n); frame() }
  if (stop < n) pose(1)
  chase.clearCinematicPose(c.ease)
  for (let i = 0; i < 40; i++) frame()
  v.x = -Math.sin(c.heading) * c.drive; v.z = -Math.cos(c.heading) * c.drive
  for (let i = 0; i < 200; i++) frame()
  // And the climb back out.
  for (let i = 1; i <= 90; i++) { pose(1 - i / 90); frame() }
  chase.clearCinematicPose()
  for (let i = 0; i < 30; i++) frame()
  chase.dispose()
  return out
}

it.each<Case>([
  { fall: 2.4, ease: .9, wrap: 0, drive: 0, heading: 0 },
  { fall: 1.7, ease: .9, wrap: 2048, drive: 12, heading: .7 },
  { fall: 1.7, ease: 0, wrap: 2048, drive: 12, heading: -2.1, lands: .3 },
])('the dive without a link is the same to the last bit: %o', async c => {
  const was = await trace(true, c), now = await trace(false, c)
  expect(was.length).toBeGreaterThan(9 * 380)
  expect(was.every(Number.isFinite)).toBe(true)
  expect(now.length).toBe(was.length)
  const first = now.findIndex((n, i) => !Object.is(n, was[i]))
  expect(first, first < 0 ? '' : `frame ${Math.floor(first / 9)}, value ${first % 9}: ${was[first]} was, ${now[first]} is`).toBe(-1)
}, 60_000)
