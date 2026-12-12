import test from 'node:test'
import assert from 'node:assert/strict'
import { count } from './k1-counts.mjs'

const statuses = ['checked', 'unchecked', 'failing', 'no-changes']
const observation = (key, layer, reference, prediction) => ({ key, layer, reference, prediction })
const extra = (key, layer, prediction) => ({ key, layer, prediction })
const run = (observations = [], extras = []) => count({ observations, extras })
const empty = () => ({
  observations: 0, matched: 0, correct: 0,
  matrix: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
  missing: { total: 0, byReference: [0, 0, 0, 0], unresolved: 0 },
  unresolved: { total: 0, byPrediction: [0, 0, 0, 0], missing: 0 },
  extras: { total: 0, byPrediction: [0, 0, 0, 0] },
  assignedChecked: { total: 0, true: 0, confirmedFalse: 0, unconfirmed: 0 },
})
const sum = values => values.reduce((total, value) => total + value, 0)
function invariants(group) {
  assert.equal(sum(group.matrix.flat()), group.matched)
  assert.equal(sum(group.matrix.map((row, i) => row[i])), group.correct)
  assert.equal(group.observations,
    group.matched + group.missing.total + group.unresolved.total - group.unresolved.missing)
  assert.equal(group.missing.total, sum(group.missing.byReference) + group.missing.unresolved)
  assert.equal(group.unresolved.total, sum(group.unresolved.byPrediction) + group.unresolved.missing)
  assert.equal(group.missing.unresolved, group.unresolved.missing)
  assert.equal(group.extras.total, sum(group.extras.byPrediction))
  assert.equal(group.assignedChecked.total,
    sum(group.matrix.map(row => row[0])) + group.unresolved.byPrediction[0] + group.extras.byPrediction[0])
  assert.equal(group.assignedChecked.total,
    group.assignedChecked.true + group.assignedChecked.confirmedFalse + group.assignedChecked.unconfirmed)
}

test('empty input gives raw zero counts, with no precision or decision', () => {
  const result = run()
  assert.deepEqual(result, { statuses, A: empty(), C: empty(), B: empty() })
  assert.notEqual(result.A, result.B)
  for (const group of [result.A, result.C, result.B]) invariants(group)
})

test('all 16 cells use reference rows and prediction columns in fixed order', () => {
  const rows = []
  for (const [i, reference] of statuses.entries()) {
    for (const [j, prediction] of statuses.entries()) {
      for (let n = 0; n < i * 4 + j + 1; n++) {
        rows.push(observation(`synthetic-${i}-${j}-${n}`, 'A', reference, prediction))
      }
    }
  }
  const result = run(rows)
  assert.deepEqual(result.statuses, statuses)
  assert.deepEqual(result.A.matrix, [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16]])
  assert.equal(result.A.observations, 136)
  assert.equal(result.A.matched, 136)
  assert.equal(result.A.correct, 34)
  assert.deepEqual(result.A.assignedChecked, { total: 28, true: 1, confirmedFalse: 27, unconfirmed: 0 })
  assert.deepEqual(result.B, result.A)
  assert.deepEqual(result.C, empty())
  for (const group of [result.A, result.C, result.B]) invariants(group)
  assert.deepEqual(run([...rows].reverse()), result)
})

test('complete census pools counts: checked precision is 1/3, not prompt-share average 3/4', () => {
  const result = run([
    observation('a0', 'A', 'checked', 'checked'),
    ...Array.from({ length: 5 }, (_, i) => observation(`a${i + 1}`, 'A', 'unchecked', 'unchecked')),
    observation('c0', 'C', 'unchecked', 'checked'),
    observation('c1', 'C', 'unchecked', 'checked'),
  ])
  assert.deepEqual(result.A.matrix, [[1, 0, 0, 0], [0, 5, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]])
  assert.deepEqual(result.C.matrix, [[0, 0, 0, 0], [2, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]])
  assert.deepEqual(result.B.matrix, [[1, 0, 0, 0], [2, 5, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]])
  assert.equal(result.B.observations, 8)
  assert.equal(result.B.correct, 6)
  assert.deepEqual(result.B.assignedChecked, { total: 3, true: 1, confirmedFalse: 2, unconfirmed: 0 })
  assert.equal(result.B.assignedChecked.true / result.B.assignedChecked.total, 1 / 3)
  assert.equal((6 / 8) * (1 / 1) + (2 / 8) * (0 / 2), 3 / 4)
  assert.notEqual(1 / 3, 3 / 4)
  for (const group of [result.A, result.C, result.B]) invariants(group)
})

test('missing, unresolved and explicit extras keep every margin and assigned checked', () => {
  const rows = statuses.flatMap((status, i) => [
    observation(`missing-${i}`, 'A', status, 'missing'),
    observation(`unresolved-${i}`, 'C', 'unresolved', status),
  ])
  rows.push(observation('both', 'C', 'unresolved', 'missing'))
  const extras = statuses.map((status, i) => extra(`extra-${i}`, 'A', status))
  const result = run(rows, extras)
  assert.deepEqual(result.A, {
    ...empty(), observations: 4,
    missing: { total: 4, byReference: [1, 1, 1, 1], unresolved: 0 },
    extras: { total: 4, byPrediction: [1, 1, 1, 1] },
    assignedChecked: { total: 1, true: 0, confirmedFalse: 0, unconfirmed: 1 },
  })
  assert.deepEqual(result.C, {
    ...empty(), observations: 5,
    missing: { total: 1, byReference: [0, 0, 0, 0], unresolved: 1 },
    unresolved: { total: 5, byPrediction: [1, 1, 1, 1], missing: 1 },
    assignedChecked: { total: 1, true: 0, confirmedFalse: 0, unconfirmed: 1 },
  })
  assert.deepEqual(result.B, {
    ...empty(), observations: 9,
    missing: { total: 5, byReference: [1, 1, 1, 1], unresolved: 1 },
    unresolved: { total: 5, byPrediction: [1, 1, 1, 1], missing: 1 },
    extras: { total: 4, byPrediction: [1, 1, 1, 1] },
    assignedChecked: { total: 2, true: 0, confirmedFalse: 0, unconfirmed: 2 },
  })
  for (const group of [result.A, result.C, result.B]) invariants(group)
})

test('all assigned checked includes true, confirmed false, unresolved and extras across layers', () => {
  const result = run([
    observation('true', 'A', 'checked', 'checked'),
    observation('false', 'C', 'no-changes', 'checked'),
    observation('uncertain', 'A', 'unresolved', 'checked'),
  ], [extra('unmatched', 'C', 'checked')])
  assert.deepEqual(result.B.assignedChecked, { total: 4, true: 1, confirmedFalse: 1, unconfirmed: 2 })
  assert.equal(result.B.extras.total, 1)
  assert.equal(result.B.unresolved.total, 1)
  for (const group of [result.A, result.C, result.B]) invariants(group)
})

test('valid input is unchanged and aggregate output contains no local key', () => {
  const input = { observations: [observation('synthetic-private-key', 'A', 'checked', 'unchecked')],
    extras: [extra('synthetic-private-extra', 'C', 'checked')] }
  const before = globalThis.structuredClone(input)
  const result = count(input)
  assert.deepEqual(input, before)
  assert.ok(!JSON.stringify(result).includes('synthetic-private'))
})

test('invalid, absent, contradictory and duplicate categories use only a constant private error', () => {
  const valid = observation('synthetic-private-key', 'A', 'checked', 'checked')
  const invalid = [
    undefined, null, [], {}, { observations: [] }, { extras: [] },
    { observations: null, extras: [] }, { observations: [], extras: null },
    { observations: [], extras: [], extraField: 'synthetic-private-key' },
    ...[null, undefined, [], 'synthetic-private-key', {},
      ...['key', 'layer', 'reference', 'prediction'].map(field => {
        const row = { ...valid }; delete row[field]; return row
      }),
      { ...valid, key: '' }, { ...valid, key: ' ' }, { ...valid, key: 1 },
      { ...valid, layer: 'B' }, { ...valid, reference: 'missing' },
      { ...valid, reference: null }, { ...valid, reference: 'synthetic-private-key' },
      { ...valid, prediction: 'unresolved' }, { ...valid, prediction: undefined },
      { ...valid, extra: true }, Object.create(valid),
      { ...valid, get reference() { throw new Error('synthetic-private-key') } },
    ].map(row => ({ observations: [row], extras: [] })),
    { observations: [valid, { ...valid, layer: 'C' }], extras: [] },
    { observations: [valid], extras: [extra(valid.key, 'C', 'checked')] },
    { observations: [], extras: [extra('same', 'A', 'checked'), extra('same', 'C', 'unchecked')] },
    ...[null, {}, { key: 'x', layer: 'A' }, extra('x', 'B', 'checked'),
      extra('x', 'A', 'missing'), extra('x', 'A', 'unresolved'),
      { ...extra('x', 'A', 'checked'), reference: 'unresolved' },
    ].map(row => ({ observations: [], extras: [row] })),
    { observations: Array(1), extras: [] }, { observations: [], extras: Array(1) },
  ]
  for (const input of invalid) {
    assert.throws(() => count(input), error => {
      assert.equal(error.constructor, Error)
      assert.equal(error.message, 'Invalid K1 observations')
      assert.ok(!String(error).includes('synthetic-private'))
      return true
    })
  }
})
