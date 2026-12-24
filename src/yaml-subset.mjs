/**
 * Reads the part of YAML that the files in `workflows/` use: nested mappings and
 * `- ` lists, inline `[a, b]` and `{ a: b }`, quotes, comments, and plain text,
 * whole numbers, true, false and null. Anything else is an error with its line
 * number, so a line is never silently dropped.
 */
const QUOTED = /^(?:"([^"\\]*)"|'([^']*)')$/

function plainValue(text) {
  const quoted = QUOTED.exec(text)
  if (quoted) return quoted[1] ?? quoted[2]
  if (!text || /^["'&*!|>%@`\]},]|:(?:\s|$)/.test(text)) throw new Error(`cannot read "${text}"`)
  if (text === 'true' || text === 'false') return text === 'true'
  if (text === 'null' || text === '~') return null
  return /^-?\d+$/.test(text) ? Number(text) : text
}

/** Calls `visit` for each character outside quotes. A quote opens only where a value can start. */
function outsideQuotes(text, visit) {
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (quote) { if (c === quote) quote = null; continue }
    if ((c === '"' || c === "'") && /(?:^|[[{,]|[:-]\s)\s*$/.test(text.slice(Math.max(0, i - 20), i))) { quote = c; continue }
    if (visit(c, i) === false) return
  }
}

function withoutComment(text) {
  let end = text.length
  outsideQuotes(text, (c, i) => { if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) { end = i; return false } })
  return text.slice(0, end).trimEnd()
}

function splitItems(inner) {
  const items = []
  let depth = 0
  let from = 0
  outsideQuotes(inner, (c, i) => {
    if (c === '[' || c === '{') depth += 1
    else if (c === ']' || c === '}') depth -= 1
    else if (c === ',' && depth === 0) { items.push(inner.slice(from, i).trim()); from = i + 1 }
    if (depth < 0) throw new Error(`unbalanced brackets in "${inner}"`)
  })
  if (depth) throw new Error(`unbalanced brackets in "${inner}"`)
  const last = inner.slice(from).trim()
  return last ? [...items, last] : items
}

const keyValue = (text) => {
  const m = /^("[^"\\]*"|'[^']*'|[^\s:"'[{\]},&*!|>%@`#-][^:]*?)\s*:(?:\s+(.*))?$/.exec(text)
  return m && [String(QUOTED.test(m[1]) ? plainValue(m[1]) : m[1]), (m[2] ?? '').trim()]
}

function put(map, key, value) {
  if (Object.hasOwn(map, key) || key === '__proto__') throw new Error(`key "${key}" appears twice or is not allowed`)
  map[key] = value
}

function inline(text) {
  if (text.startsWith('[') && text.endsWith(']')) return splitItems(text.slice(1, -1)).map(inline)
  if (text.startsWith('{') && text.endsWith('}')) {
    const map = {}
    for (const item of splitItems(text.slice(1, -1))) {
      const kv = keyValue(item)
      if (!kv) throw new Error(`cannot read "${item}"`)
      put(map, kv[0], kv[1] ? inline(kv[1]) : null)
    }
    return map
  }
  if (/^[[{]/.test(text)) throw new Error(`cannot read "${text}"`)
  return plainValue(text)
}

const isItem = (line) => /^-(?:\s|$)/.test(line.text)

export function parseYamlSubset(source) {
  const lines = String(source ?? '').split(/\r?\n/).map((raw, i) => ({ no: i + 1, indent: raw.search(/\S|$/), text: withoutComment(raw.trim()), tab: /^ *\t/.test(raw) })).filter((l) => l.text)
  let at = 0
  let no = 0

  /** The block under a key or a dash: whatever is indented deeper than `parent`. */
  const nested = (parent, listAtSameLevel) => {
    const next = lines[at]
    if (next && (next.indent > parent || (listAtSameLevel && next.indent === parent && isItem(next)))) return block(next.indent)
    return null
  }
  const block = (indent) => {
    const list = isItem(lines[at])
    const out = list ? [] : {}
    while (at < lines.length && lines[at].indent === indent && isItem(lines[at]) === list) {
      const line = lines[at]
      no = line.no
      if (line.tab) throw new Error('indented with a tab')
      if (list) {
        const rest = line.text.slice(1).trimStart()
        if (rest && (keyValue(rest) || isItem({ text: rest }))) {
          // `- id: x` opens a mapping whose other keys line up with `id`.
          lines[at] = { ...line, indent: indent + line.text.length - rest.length, text: rest }
          out.push(block(lines[at].indent))
        } else {
          at += 1
          out.push(rest ? inline(rest) : nested(indent, false))
        }
      } else {
        const kv = keyValue(line.text)
        if (!kv) throw new Error(`cannot read "${line.text}"`)
        at += 1
        put(out, kv[0], kv[1] ? inline(kv[1]) : nested(indent, true))
      }
      if (lines[at]?.indent > indent) { no = lines[at].no; throw new Error('unexpected indentation') }
    }
    return out
  }

  try {
    if (!lines.length) return {}
    const out = block(lines[0].indent)
    if (at < lines.length) { no = lines[at].no; throw new Error('unexpected indentation') }
    return out
  } catch (err) {
    throw new Error(`YAML line ${no}: ${err.message}`)
  }
}
