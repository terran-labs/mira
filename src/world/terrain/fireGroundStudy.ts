// Temporary comparison for #1813. Choose once before residency and
// shader construction so the selected maps and their measured means agree.
const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('fireGround')
export const fireGroundChoice = query === 'b' || query === 'c' ? query : 'a'
