// Safely apply price readings to public/prices.json.
//
// Used by the daily price reader (a cloud Claude agent) and usable by hand:
//   node scripts/apply-prices.mjs readings.json          (writes)
//   DRY=1 node scripts/apply-prices.mjs readings.json    (prints what would change)
//
// readings.json:
// {
//   "sources": { "TCB": { "url": "https://...pdf", "date": "2026-12-13" } },        // optional
//   "items": {
//     "onion": { "min": 55, "max": 65, "date": "2026-12-13", "source": "TCB",
//                "week": [50, 65], "month": [40, 55], "year": [100, 140] },        // week/month/year optional (TCB only)
//     "lau":   { "min": 60, "max": 70, "date": "2026-12-12", "source": "Daily Star",
//                "where": "Karwan Bazar", "url": "https://..." }                    // news: where + url required
//   }
// }
//
// Every reading is checked. A reading that fails a check is skipped (and reported); the rest still apply.
//  - the id must already exist in prices.json (new items are added by a person, with a picture)
//  - whole taka, min > 0, max >= min, max <= 3 x min (wider means a misread)
//  - no 3x jump from the stored price (a 3x overnight move means the wrong row or unit)
//  - date is YYYY-MM-DD, not in the future (Dhaka time), not older than 10 days
//  - never older than the stored price's date
//  - a fresh TCB price (7 days or newer) is never replaced by a news price
//  - news readings must say where (market) and give the report's url

import fs from 'node:fs'
import path from 'node:path'

const FILE = path.resolve('public/prices.json')
const DRY = process.env.DRY === '1'
const MAX_AGE_DAYS = 10
const today = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10) // Dhaka date
const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5)
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))
const whole = (n) => Number.isInteger(n) && n > 0 && n < 100000
const okPair = (p, ref) => Array.isArray(p) && p.length === 2 && whole(p[0]) && whole(p[1]) && p[1] >= p[0] && p[1] <= p[0] * 3 &&
  (!ref || ((p[0] + p[1]) / 2 > (ref.min + ref.max) / 6 && (p[0] + p[1]) / 2 < ((ref.min + ref.max) / 2) * 3))

const file = process.argv[2]
if (!file) { console.error('usage: node scripts/apply-prices.mjs readings.json'); process.exit(2) }
const input = JSON.parse(fs.readFileSync(file, 'utf8'))
const data = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const now = today()
const applied = [], skipped = []
const skip = (id, why) => skipped.push(`${id}: ${why}`)

for (const [id, r] of Object.entries(input.items || {})) {
  const prev = data.items[id]
  if (!prev) { skip(id, 'not an item in prices.json'); continue }
  if (!whole(r.min) || !whole(r.max) || r.max < r.min) { skip(id, `bad range ${r.min}-${r.max}`); continue }
  if (r.max > r.min * 3) { skip(id, `range ${r.min}-${r.max} too wide, probably a misread`); continue }
  if (!isDate(r.date)) { skip(id, `bad date ${r.date}`); continue }
  if (days(r.date, now) > 0) { skip(id, `date ${r.date} is in the future`); continue }
  if (days(now, r.date) > MAX_AGE_DAYS) { skip(id, `report ${r.date} is older than ${MAX_AGE_DAYS} days`); continue }
  if (prev.date && r.date < prev.date) { skip(id, `report ${r.date} is older than stored ${prev.date}`); continue }
  if (typeof r.source !== 'string' || !r.source.trim()) { skip(id, 'no source'); continue }
  const tcb = r.source === 'TCB'
  if (!tcb && (!r.where || !/^https?:\/\//.test(r.url || ''))) { skip(id, 'news reading needs where and url'); continue }
  if (!tcb && prev.source === 'TCB' && prev.date && days(now, prev.date) <= 7) { skip(id, `keeping fresh TCB price from ${prev.date}`); continue }
  const mid = (prev.min + prev.max) / 2, nmid = (r.min + r.max) / 2
  if (prev.min > 0 && !(nmid > mid / 3 && nmid < mid * 3)) { skip(id, `${r.min}-${r.max} is a 3x jump from ${prev.min}-${prev.max}`); continue }

  const next = { min: r.min, max: r.max, unit: prev.unit, date: r.date, source: r.source.trim() }
  if (!tcb) { next.where = String(r.where).trim(); next.url = r.url }
  for (const k of ['week', 'month', 'year']) if (tcb && r[k] !== undefined) { if (okPair(r[k], r)) next[k] = r[k]; else skip(`${id}.${k}`, `bad ${k} range ${JSON.stringify(r[k])}, left out`) }
  if (tcb && prev.source === 'TCB' && r.date === prev.date) for (const k of ['week', 'month', 'year']) if (!next[k] && prev[k]) next[k] = prev[k]
  const before = JSON.stringify(prev)
  data.items[id] = next
  if (JSON.stringify(next) !== before) applied.push(`${id}=${r.min}-${r.max} (${next.source}${next.where ? ', ' + next.where : ''}, ${r.date})`)
}

for (const [name, s] of Object.entries(input.sources || {})) {
  if (!isDate(s.date) || !/^https?:\/\//.test(s.url || '')) { skip(`source ${name}`, 'needs url and date'); continue }
  const have = data.sources[name]?.date
  if (!have || s.date >= have) data.sources[name] = { url: s.url, date: s.date }
}

console.log(`[apply] ${applied.length} changed${applied.length ? ': ' + applied.join(', ') : ''}`)
if (skipped.length) console.log(`[apply] ${skipped.length} skipped:\n  ` + skipped.join('\n  '))
if (!applied.length) { console.log('[apply] nothing to write'); process.exit(0) }
const dates = Object.values(data.items).map((i) => i.date).filter(Boolean).sort()
data.updated = dates[dates.length - 1] || data.updated
if (DRY) { console.log('[apply] dry run, nothing written'); process.exit(0) }
fs.writeFileSync(FILE, JSON.stringify(data, null, 1) + '\n')
console.log('[apply] prices.json written')
