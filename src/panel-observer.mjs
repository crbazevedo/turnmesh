// The trusted launcher supplies the binding independently of the observation.
// Only public enumerations and a timestamp may cross from the snapshot.
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { HANDOFF_PHASES } from './handoff.mjs'

const exact = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k))
const label = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(x)
const outcomes = ['refused', 'returned', 'delivery_pending', 'return_pending', 'uncertain', 'superseded']
const rejected = status => ({ observer: { status }, handoff: null })

// The two sides were bound independently at launch. No session IDs or free text.
function activityOf(doc, binding) {
  if (!Object.hasOwn(doc, 'activity')) return {}
  const a = doc.activity, time = t => Number.isSafeInteger(t) && t >= 0 && t <= doc.at
  if (!exact(a, ['from','to','tick','reflection','reporting']) ||
      ![a.from,a.to].every(v => ['unknown','running','stopped','isolated'].includes(v)) ||
      ![a.reflection,a.reporting].every(t => t === null || time(t)) ||
      (a.tick !== null && (!exact(a.tick, ['by','at']) || !['from','to'].includes(a.tick.by) || !time(a.tick.at)))) throw Error()
  const sessions = ['from','to'].map(side => ({ harness:binding[side], state:a[side] }))
  const tick = a.tick && { harness:binding[a.tick.by], at:a.tick.at }
  return { activity:{ sessions, tick, reflection:a.reflection, reporting:a.reporting } }
}

function directory(path) {
  if (typeof path !== 'string' || !path.trim()) throw Error()
  const name = realpathSync(resolve(path))
  const s = statSync(name, { bigint: true })
  if (!s.isDirectory()) throw Error()
  return { name, key: [s.dev, s.ino, s.birthtimeNs].join('/') }
}
function outside(a, b) {
  const rel = relative(a, b)
  return isAbsolute(rel) || rel.startsWith('..' + sep)
}

function history(h, from, to, at) {
  if (h === null) return null
  const { status, phase, rehearsal, outcome } = h
  const failed = status === 'failed', ended = failed || status === 'concluded'
  const index = HANDOFF_PHASES.indexOf(phase)
  if (!exact(h, ['status', 'phase', 'rehearsal', ...(failed ? ['outcome'] : [])]) ||
    typeof rehearsal !== 'boolean' || index < 0 || !['running', 'waiting', 'failed', 'concluded'].includes(status) ||
    (failed && !outcomes.includes(outcome)) || (status === 'concluded' && phase !== 'drain')) throw Error()
  const done = status === 'concluded' ? HANDOFF_PHASES.length : index
  const steps = HANDOFF_PHASES.map((p, i) => ({ phase: p, status: i < done ? 'done' : i === index ? status : 'pending' }))
  return { id: 'observed', from, to, status, rehearsal, steps, pct: Math.round(100 * done / steps.length),
    ...(failed && { outcome }), ...(ended && { endedAt: new Date(at).toISOString() }) }
}

export function bindObserver(dir, config, now) {
  let publisher, source, path
  const keys = ['project', 'run', 'from', 'to']
  try {
    if (!exact(config, ['dir', ...keys]) || !keys.every(k => label(config[k])) || config.from === config.to) throw Error()
    path = config.dir
    publisher = directory(dir)
    source = directory(path)
    if (publisher.key === source.key || !outside(source.name, publisher.name) || !outside(publisher.name, source.name))
      throw Error()
  } catch { throw Error('Invalid panel observer binding') }
  const binding = { project: config.project, run: config.run, from: config.from, to: config.to,
    publisher: publisher.name, source: source.name }
  const file = join(source.name, 'observation.json')
  let latest = -1, previous, disputed = false
  const read = roadmap => {
    try {
      const a = directory(dir), b = directory(path)
      if (a.key !== publisher.key || a.name !== publisher.name || b.key !== source.key || b.name !== source.name ||
        (roadmap?.projects !== undefined && (!Array.isArray(roadmap.projects) ||
          roadmap.projects.filter(p => p?.id === binding.project).length !== 1))) return rejected('mismatch')
      const info = lstatSync(file)
      if (!info.isFile() || info.nlink !== 1 || info.size > 16384) return rejected('invalid')
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
      const doc = JSON.parse(raw)
      // Require the host serializer. JSON.parse alone silently accepts duplicate keys.
      if (![JSON.stringify(doc), JSON.stringify(doc, null, 2) + '\n'].includes(raw) ||
        !exact(doc, [...Object.keys(binding), 'at', 'watcher', 'handoff', ...(Object.hasOwn(doc,'activity') ? ['activity'] : [])])) return rejected('invalid')
      if (Object.keys(binding).some(k => doc[k] !== binding[k])) return rejected('mismatch')
      const { at, watcher } = doc, time = now()
      if (!Number.isSafeInteger(time) || !Number.isSafeInteger(at) || at < 0 ||
        !['watching', 'silent', 'unknown'].includes(watcher)) return rejected('invalid')
      if (at > time || time - at > 10000 || at < latest) return rejected('stale')
      const handoff = history(doc.handoff, binding.from, binding.to, at)
      const activity = activityOf(doc, binding)
      const value = JSON.stringify({ watcher, handoff, ...activity })
      if (at === latest && (disputed || value !== previous)) {
        disputed = true
        return rejected('invalid')
      }
      latest = at
      previous = value
      disputed = false
      return { observer: { status: 'fresh', watcher, at, ...activity }, handoff }
    } catch (err) { return rejected(err.code === 'ENOENT' ? 'missing' : 'invalid') }
  }
  // Validate other reader roles before opening them, including files added later.
  function check(input, folder = false) {
    if (!input) return
    try {
      if (!outside(source.name, resolve(input))) throw Error()
      const name = realpathSync.native(input)
      if (!outside(source.name, name)) throw Error()
      const info = statSync(name)
      if (folder) {
        if (!info.isDirectory() || name === publisher.name) throw Error()
        for (const entry of readdirSync(input))
          if (entry.endsWith('.json')) check(join(input, entry))
      } else if (!info.isFile() || info.nlink !== 1) throw Error()
    } catch (err) {
      if (err.code !== 'ENOENT') throw Error('Conflicting panel observer input')
    }
  }
  return Object.assign(read, { check })
}

// A partial binding must never open the writable legacy panel.
export function observerOptions(args) {
  const flags = ['--observer', '--project', '--run', '--from', '--to']
  if (!args.some(arg => flags.includes(arg.split('=')[0]))) return undefined
  const options = {}
  const invalid = () => { throw Error('Expected one panel observer binding (--observer, --project, --run, --from, --to)') }
  if (!args[0] || args[0].startsWith('--')) invalid()
  for (let i = 1; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1]
    if (![...flags, '--port', '--roadmap', '--rituals'].includes(flag) || !value || value.startsWith('--') ||
      Object.hasOwn(options, flag)) invalid()
    options[flag] = value
  }
  if (!flags.every(flag => options[flag])) invalid()
  return { dir: options['--observer'], project: options['--project'], run: options['--run'],
    from: options['--from'], to: options['--to'] }
}
