/**
 * Internal, pure accounting of already aligned, independently locked categories.
 * count({ observations, extras }) requires both arrays. Observation rows have
 * { key, layer: 'A'|'C', reference: Status|'unresolved', prediction: Status|'missing' }.
 * Extra rows have { key, layer: 'A'|'C', prediction: Status }; no reference.
 * Keys are unique opaque local strings across both arrays and layers. No matching,
 * deduplication, label preparation or identification is performed here.
 *
 * Output contains only raw aggregates. Matrix rows are reference, columns prediction
 * in `statuses` order. `observations` excludes extras; `matched` counts resolved pairs.
 * Missing and unresolved totals overlap in their explicit unresolved/missing fields.
 * Assigned checked partitions into true, confirmedFalse (resolved non-checked
 * reference) and unconfirmed (unresolved reference or extra). Extras are not label
 * errors. B pools observed sample counts; it is not a frame-weighted estimate.
 * No ratios, bounds or decisions are returned, including with zero assigned checked.
 * Weighting, conservative decisions and uncertainty need the separately frozen
 * analysis protocol and human labels. Input categories are not independently verified.
 */
const statuses = ['checked', 'unchecked', 'failing', 'no-changes']
const requireValid = condition => { if (!condition) throw new Error('Invalid K1 observations') }
const zeros = () => [0, 0, 0, 0]
const blank = () => ({
  observations: 0, matched: 0, correct: 0,
  matrix: [zeros(), zeros(), zeros(), zeros()],
  missing: { total: 0, byReference: zeros(), unresolved: 0 },
  unresolved: { total: 0, byPrediction: zeros(), missing: 0 },
  extras: { total: 0, byPrediction: zeros() },
  assignedChecked: { total: 0, true: 0, confirmedFalse: 0, unconfirmed: 0 },
})

function record(value, fields) {
  requireValid(value !== null && typeof value === 'object' && !Array.isArray(value))
  const prototype = Object.getPrototypeOf(value)
  requireValid(prototype === Object.prototype || prototype === null)
  const descriptors = Object.getOwnPropertyDescriptors(value)
  requireValid(Reflect.ownKeys(descriptors).length === fields.length &&
    fields.every(field => Object.hasOwn(descriptors, field) && Object.hasOwn(descriptors[field], 'value')))
}

function addObservation(group, { reference, prediction }) {
  group.observations++
  const r = statuses.indexOf(reference)
  const p = statuses.indexOf(prediction)
  if (reference === 'unresolved') {
    group.unresolved.total++
    if (prediction === 'missing') group.unresolved.missing++
    else group.unresolved.byPrediction[p]++
  }
  if (prediction === 'missing') {
    group.missing.total++
    if (reference === 'unresolved') group.missing.unresolved++
    else group.missing.byReference[r]++
  }
  if (r >= 0 && p >= 0) {
    group.matrix[r][p]++
    group.matched++
    if (r === p) group.correct++
  }
  if (prediction === 'checked') {
    group.assignedChecked.total++
    if (reference === 'checked') group.assignedChecked.true++
    else if (reference === 'unresolved') group.assignedChecked.unconfirmed++
    else group.assignedChecked.confirmedFalse++
  }
}

function addExtra(group, { prediction }) {
  group.extras.total++
  group.extras.byPrediction[statuses.indexOf(prediction)]++
  if (prediction === 'checked') {
    group.assignedChecked.total++
    group.assignedChecked.unconfirmed++
  }
}

export function count(input) {
  try {
    record(input, ['observations', 'extras'])
    requireValid(Array.isArray(input.observations) && Array.isArray(input.extras))
    const result = { statuses: [...statuses], A: blank(), C: blank(), B: blank() }
    const seen = new Set()
    for (const [rows, isExtra] of [[input.observations, false], [input.extras, true]]) {
      for (const row of rows) {
        record(row, isExtra ? ['key', 'layer', 'prediction'] : ['key', 'layer', 'reference', 'prediction'])
        requireValid(typeof row.key === 'string' && row.key.trim().length > 0 && !seen.has(row.key))
        requireValid(row.layer === 'A' || row.layer === 'C')
        requireValid(statuses.includes(row.prediction) || (!isExtra && row.prediction === 'missing'))
        if (!isExtra) requireValid(statuses.includes(row.reference) || row.reference === 'unresolved')
        seen.add(row.key)
        const add = isExtra ? addExtra : addObservation
        add(result[row.layer], row)
        add(result.B, row)
      }
    }
    return result
  } catch {
    // Never echo a local key, unknown category, getter error or input value.
    throw new Error('Invalid K1 observations')
  }
}
