import { studyBase, studyTerrain, type Study } from './planetTerrain'
let previous = ''
let base: ReturnType<typeof studyBase>
self.onmessage = ({ data: study }: MessageEvent<Study>) => {
  try {
    const key = JSON.stringify([study.seed, study.settings])
    if (previous !== key) {
      base = studyBase(study)
      previous = key
    }
    const result = studyTerrain(base, study)
    self.postMessage(result, {
      transfer: [
        result.data.heights.buffer,
        result.data.roadDist.buffer,
        result.data.volcanic.buffer,
        result.molten.buffer,
        result.liquid.buffer,
      ],
    })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
