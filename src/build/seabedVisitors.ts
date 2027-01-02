/**
 * Tiny callback registry for seabed dome visitor names so `main.ts` can register the vehicle
 * list without statically importing `playerBase.ts` (43 KiB) into first-load startup.
 */
let seabedVisitors: () => readonly string[] = () => []

export function setSeabedVisitors(source: () => readonly string[]): void {
  seabedVisitors = source
}

export function getSeabedVisitors(): readonly string[] {
  return seabedVisitors()
}
