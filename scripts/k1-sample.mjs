import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const start = Date.parse('2026-12-11T22:33:49Z')
export const week = 604800000
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const valid = value => typeof value === 'string' && value.trim().length > 0
function requireValid(ok) {
  if (!ok) throw new Error('Invalid K1 metadata or snapshot')
}

export function draw({ asOf, capturedAt = asOf, sessions, cTarget = Infinity }) {
  const round = (asOf - start) / week
  requireValid(Number.isSafeInteger(capturedAt) && capturedAt >= asOf)
  requireValid(Number.isSafeInteger(asOf) && Number.isInteger(round) && round >= 1 && round <= 4)
  requireValid(Array.isArray(sessions) && (cTarget === Infinity || (Number.isSafeInteger(cTarget) && cTarget > 0)))
  const families = new Map()
  const owners = new Map()
  const seen = new Set()
  for (const { project, family, id, started, written, tuned, tools, prompts, copied = [] } of sessions) {
    const key = JSON.stringify([project, family])
    const session = JSON.stringify([project, id])
    requireValid([project, family, id].every(valid) && !seen.has(session))
    seen.add(session)
    requireValid(Number.isSafeInteger(started) && Number.isSafeInteger(written) &&
      started <= written && written <= capturedAt && typeof tuned === 'boolean')
    requireValid([tools, prompts, copied].every(list => Array.isArray(list) && list.every(valid)))
    const group = families.get(key) ?? { eligible: true, layer: 'A', ids: new Set(), originals: new Map(), members: [] }
    families.set(key, group)
    group.members.push(id)
    group.eligible &&= !tuned && started >= start && written <= asOf - 1800000
    if (tools.some(name => name === 'Agent' || name === 'Task')) group.layer = 'C'
    const copies = new Set(copied)
    requireValid(copied.every(uuid => prompts.includes(uuid)))
    for (const uuid of prompts) {
      if (!copies.has(uuid)) {
        const original = group.originals.get(uuid)
        if (!original || started < original.started || (started === original.started && id < original.id)) {
          group.originals.set(uuid, { started, id })
        }
      }
      requireValid(!owners.has(uuid) || owners.get(uuid) === key)
      owners.set(uuid, key)
      group.ids.add(uuid)
    }
  }
  const frame = { A: [], C: [] }
  for (const [key, group] of families) {
    if (group.eligible && group.ids.size) {
      requireValid(group.originals.size === group.ids.size)
      const originals = [...group.ids].sort().map(uuid => [uuid, group.originals.get(uuid).id])
      frame[group.layer].push({ key, members: group.members.sort(), originals,
        rank: hash([589395467, group.layer, key]) })
    }
  }
  const counts = {}
  const selected = {}
  for (const layer of ['A', 'C']) {
    const rows = frame[layer].sort((a,b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)
    const sample = selected[layer] = []
    let prompts = 0
    for (const row of rows) {
      if (prompts >= (layer === 'A' ? 750 : cTarget)) break
      sample.push(row)
      prompts += row.originals.length
    }
    counts[layer] = { families: rows.length, prompts: rows.reduce((n,r) => n+r.originals.length,0),
      sampledFamilies: sample.length, sampledPrompts: prompts }
  }
  const decision = counts.A.prompts >= 750 ? 'ready' : round === 4 ? 'inconclusive' : 'extend'
  return { selected, digest: hash([asOf, frame]), aggregate: { round, counts, decision } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(draw(JSON.parse(readFileSync(0,'utf8'))).aggregate))
  } catch {
    console.error('Invalid K1 metadata or snapshot')
    process.exitCode = 1
  }
}
