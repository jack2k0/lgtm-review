import test from 'node:test'
import assert from 'node:assert/strict'
import { draw, start, week } from './k1-sample.mjs'
const asOf = start + week
const row = (id, extra = {}) => ({ project:'p', family:id, id, started:start, written:asOf-1800000,
  tools:[], tuned:false, prompts:[id], ...extra })
const run = (...sessions) => draw({asOf,sessions})
test('fork copies count once, Agent and Task classify entire families', () => {
  const result = run(row('a'), row('b',{family:'a',tools:['Task'],prompts:['a','b']}),
    row('c',{tools:['Agent']}), row('d',{tools:['TaskList']}))
  assert.deepEqual(result.aggregate.counts.C,{families:2,prompts:3,sampledFamilies:2,sampledPrompts:3})
  assert.equal(result.aggregate.counts.A.prompts,1)
  assert.equal(JSON.stringify(result.aggregate).includes('"a"'),false)
})
test('one excluded relative excludes family', () => {
  for (const extra of [{written:asOf-1799999},{started:start-1},{tuned:true}]) {
    assert.equal(run(row('a'),row('b',{family:'a',...extra})).aggregate.counts.A.prompts,0)
  }
})
test('threshold, weekly extensions and hard stop', () => {
  for(let i=1;i<=4;i++) assert.equal(draw({asOf:start+i*week,sessions:[]}).aggregate.decision,i===4?'inconclusive':'extend')
  assert.throws(()=>draw({asOf:start+5*week,sessions:[]}))
  assert.throws(()=>draw({asOf:asOf+1,sessions:[]}))
  const prompts = Array.from({length:750},(_,i)=>String(i))
  assert.equal(run(row('a',{prompts})).aggregate.decision,'ready')
  assert.equal(run(row('a',{prompts:prompts.slice(1)})).aggregate.decision,'extend')
})
test('stable ranks and whole clusters', () => {
  const rows = ['a','b','c'].map(id=>row(id,{prompts:Array.from({length:400},(_,i)=>id+i)}))
  const result = run(...rows)
  assert.deepEqual(result,run(...rows.reverse()))
  assert.equal(result.aggregate.counts.A.sampledPrompts,800)
  assert.equal(result.selected.A.length,2)
})
test('reject ambiguous ownership and invalid inputs',()=>{
  assert.throws(()=>run(row('a'),row('b',{prompts:['a']})))
  assert.throws(()=>run(row('a'),row('a')))
  assert.throws(()=>run(row('a',{prompts:['']})))
})
test('original survives earlier sorting copy, missing originals block selection', () => {
  const fork = row('a', {family:'z', prompts:['z'], copied:['z']})
  assert.deepEqual(run(fork,row('z')).selected.A[0].originals,[['z','z']])
  assert.throws(()=>run(fork))
})
test('C target and unbounded C census', () => {
  const sessions = ['a','b'].map(id=>row(id,{tools:['Task']}))
  assert.equal(draw({asOf,sessions,cTarget:1}).selected.C.length,1)
  assert.equal(run(...sessions).selected.C.length,2)
})

test('preregistered start, first cutoff and seeded SHA-256 rank', () => {
  assert.equal(new Date(start).toISOString(), '2026-12-11T22:33:49.000Z')
  assert.equal(new Date(asOf).toISOString(), '2026-12-18T22:33:49.000Z')
  assert.equal(run(row('a')).selected.A[0].rank,
    'b0ddd8eb34831e04b2f9836bc281743263a45a5c66b47702af55913d85d6aa4e')
})

test('CLI emits only aggregates and never echoes malformed input', async () => {
  const { spawnSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const script = fileURLToPath(new URL('./k1-sample.mjs', import.meta.url))
  const cli = input => spawnSync(process.execPath, [script], { input, encoding: 'utf8' })
  const sessions = [row('synthetic-private-id')]
  const input = JSON.stringify({ asOf, sessions })
  const ok = cli(input)
  assert.equal(ok.status, 0)
  assert.equal(ok.stderr, '')
  assert.deepEqual(JSON.parse(ok.stdout), run(...sessions).aggregate)
  assert.ok(!ok.stdout.includes('synthetic-private-id'))
  for (const invalid of [input.slice(0, -1), JSON.stringify({ asOf, sessions: ['synthetic-private-id'] })]) {
    const bad = cli(invalid)
    assert.equal(bad.status, 1)
    assert.equal(bad.stdout, '')
    assert.equal(bad.stderr, 'Invalid K1 metadata or snapshot\n')
  }
})

test('late writes and new forks exclude only their own families at capture', () => {
  const capturedAt = asOf + 1000
  const sessions = [row('a'), row('b'), row('c'), row('d', { family: 'b', written: asOf + 1 }),
    row('e', { family: 'c', started: capturedAt, written: capturedAt })]
  const result = draw({ asOf, capturedAt, sessions })
  assert.deepEqual(result.selected.A.map(group => group.members), [['a']])
  assert.throws(() => draw({ asOf, capturedAt: capturedAt - 1, sessions }))
  assert.throws(() => draw({ asOf, capturedAt: asOf - 1, sessions: [] }))
})

test('seeded ranks select the ordered whole-family prefixes in both layers', () => {
  const sessions = ['A', 'C'].flatMap(layer => ['a', 'b', 'c'].map(suffix => {
    const id = layer + suffix
    return row(id, { tools: layer === 'C' ? ['Agent'] : [],
      prompts: Array.from({ length: 400 }, (_, i) => `${id}-${i}`) })
  }))
  // Independently computed SHA-256 of JSON.stringify([589395467, layer, JSON.stringify(['p', id])]).
  const ids = groups => groups.map(group => group.members[0])
  const targeted = draw({ asOf, sessions, cTarget: 750 })
  assert.deepEqual(ids(targeted.selected.A), ['Ac', 'Ab'])
  assert.deepEqual(ids(targeted.selected.C), ['Cc', 'Cb'])
  assert.equal(targeted.aggregate.counts.A.sampledPrompts, 800)
  assert.equal(targeted.aggregate.counts.C.sampledPrompts, 800)
  assert.deepEqual(ids(draw({ asOf, sessions }).selected.C), ['Cc', 'Cb', 'Ca'])
})
