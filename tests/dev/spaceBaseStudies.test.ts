import { describe, expect, it } from 'vitest'
import { standaloneForgeURL } from '../../src/dev/theLab/standaloneRoute'
import { applyStudyEntry, shareStudyURL, STUDY_VIEWS, studyLink, studyView } from '../../src/dev/theLab/spaceBaseStudies/links'
import { studyPose } from '../../src/dev/theLab/spaceBaseStudies/poses'
import { paletteForLook, type RampSpec, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { SPACE_BASE_DESIGNS } from '../../src/dev/theLab/spaceBasesState'

const ramp: RampSpec = {
  kind: 'ramp', halfWidth: 5, thickness: 1, groundEntry: true,
  points: [[0, 2, 0], [0, 3, 5], [0, 4, 10], [3, 5, 15], [8, 6, 15], [13, 7, 15], [18, 8, 15]],
}
const plan: SpaceBasePlan = {
  archetype: 'geodesic-overpass', title: 'Test district', subtitle: '', seed: 42, palette: paletteForLook(5),
  primitives: [ramp], footprintRadius: 30, scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
}

describe('Space Base Design Studies', () => {
  it('keeps scene settings and opens the selected drive without changing the source URL', () => {
    const initial = new URLSearchParams('section=space+bases&study=design&archetype=spiral-skydeck&seed=42&vehicle=cyber&lod=2&lighting=dusk&portal=1&room=private')
    const drive = new URLSearchParams(studyLink(initial, 'drive', 'landing'))
    expect(drive.get('study')).toBe('workbench')
    expect(drive.get('mode')).toBe('drive')
    expect(drive.get('pose')).toBe('landing')
    for (const key of ['archetype', 'seed', 'vehicle', 'lod', 'lighting', 'portal']) expect(drive.get(key)).toBe(initial.get(key))
    expect(initial.get('study')).toBe('design')
    expect(initial.has('pose')).toBe(false)
    const share = shareStudyURL(initial, 'landing', new URL('https://example.test/lab.html'))
    expect(share.pathname).toBe('/forge')
    expect(share.searchParams.get('section')).toBe('space bases')
    expect(share.searchParams.has('forge')).toBe(false)
    expect(share.searchParams.get('pose')).toBe('landing')
    expect(share.searchParams.has('portal')).toBe(false)
    expect(share.searchParams.has('room')).toBe(false)
  })

  it('opens the same camera in standalone Forge without sharing private visit settings', () => {
    const page = new URL('https://example.test/v/26.12.1601/lab.html?portal=1&webgl=1&gfx=2&token=secret#private')
    const scene = new URLSearchParams('portal=1&archetype=geodesic-overpass&seed=42&room=private&invite=private&world=private')
    for (const view of STUDY_VIEWS) {
      const opened = standaloneForgeURL(shareStudyURL(scene, view, page))
      expect(opened.pathname).toBe('/forge')
      expect(opened.hash).toBe('')
      expect(Object.fromEntries(opened.searchParams)).toEqual({
        section: 'space bases', study: 'design', pose: view, mode: 'preview',
        archetype: 'geodesic-overpass', seed: '42', v: '26.12.1601', webgl: '1', gfx: '2',
      })
    }
    scene.delete('portal')
    expect(shareStudyURL(scene, 'under', page).pathname).toBe(page.pathname)
  })

  it('recovers portal study keys only from matching entry routes and respects explicit return links', () => {
    const origin = 'https://example.test'
    const entry = origin + '/?forge=space-bases&study=design&pose=under'
    const portal = new URLSearchParams('portal=1')
    applyStudyEntry(portal, entry, origin)
    expect(portal.get('study')).toBe('design')
    expect(studyView(portal.get('pose'))).toBe('under')
    const back = new URLSearchParams('portal=1&study=workbench')
    applyStudyEntry(back, entry, origin)
    expect(back.get('study')).toBe('workbench')
    expect(back.has('pose')).toBe(false)
    for (const referrer of ['https://elsewhere.test/?forge=space-bases&study=design', origin + '/other?forge=space-bases&study=design']) {
      const query = new URLSearchParams('portal=1')
      applyStudyEntry(query, referrer, origin)
      expect(query.has('study')).toBe(false)
    }
    expect(studyView('unknown')).toBeUndefined()
  })

  it('uses the tangent at the drive start even when the landing bends farther along', () => {
    const landing = studyPose(plan, 'landing')!
    expect(landing.start).toEqual(ramp.points[2])
    expect(landing.heading).toBeCloseTo(Math.atan2(3, 5))
    const wheel = studyPose(plan, 'wheel')!
    expect(wheel.start).toEqual(ramp.points[3])
    expect(wheel.heading).toBeCloseTo(Math.PI / 2)
  })

  it('gives distinct, finite camera anchors for all views and falls back for plans without roads', () => {
    const poses = STUDY_VIEWS.map(view => studyPose(plan, view)!)
    expect(new Set(poses.map(pose => pose.eye.join(','))).size).toBe(STUDY_VIEWS.length)
    for (const { eye, target, start, heading } of poses) {
      expect([...eye, ...target, ...start, heading].every(Number.isFinite)).toBe(true)
      expect(eye).not.toEqual(target)
    }
    expect(studyPose({ ...plan, primitives: [] }, 'turn')).toBeUndefined()
  })

  it('keeps every study view available across the district catalog', () => {
    for (const design of SPACE_BASE_DESIGNS) {
      const district = design.id === 'arrival-court'
        ? buildArrivalCourtPlan(4, 42, () => 0)
        : generateWorldSpaceBase(design.id, 5, 42)
      for (const view of STUDY_VIEWS) {
        const pose = studyPose(district, view)
        expect(pose, `${design.id} ${view}`).toBeDefined()
        if (pose) expect([...pose.eye, ...pose.target, ...pose.start, pose.heading].every(Number.isFinite)).toBe(true)
      }
    }
  })
})
