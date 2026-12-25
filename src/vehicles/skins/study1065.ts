/** Preview only. A visit without a study uses the current designs. Reading
 * once keeps the templates and their cached geometry on the same design. */
const selection = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('study1065')
export const take = selection === '1' || selection === '2' || selection === '3' ? selection : null
