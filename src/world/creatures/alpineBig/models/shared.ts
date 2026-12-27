import type { LegSpec } from '../../plan'

export function legs(fore: Omit<LegSpec,'hipZ'|'footZ'|'fore'>, hind: typeof fore, hip: number, foot: number) {
  return [true,false].flatMap(front => [1,-1].map(side => ({
    ...(front ? fore : hind), fore:front, hipZ:hip*side, footZ:foot*side,
  })))
}
