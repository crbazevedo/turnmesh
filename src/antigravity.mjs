/**
 * Hands a task to Antigravity through a local HTTP address that the user sets.
 * The protocol is TurnMesh's own, not an Antigravity API: the address must be
 * served by something that speaks it (see README, "Antigravity").
 * The address and the token are held here, and never written to a log or a prompt.
 */
import { writeFileSync } from 'node:fs'
import { request } from 'node:http'

export const URL_VAR = 'TURNMESH_ANTIGRAVITY_URL'
export const TOKEN_VAR = 'TURNMESH_ANTIGRAVITY_TOKEN'

const MAX_BYTES = 8 * 1024 * 1024
const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Reads the two variables and removes them from `env`, so that no program
 * started afterwards (another tool, a check, git) inherits them.
 */
export function takeConnection(env = process.env) {
  const { [URL_VAR]: url, [TOKEN_VAR]: token } = env
  delete env[URL_VAR]
  delete env[TOKEN_VAR]
  return { url, token }
}

/** The tool's way to start a task, or why the variables cannot be used. No error repeats their values. */
export function antigravityTool({ url, token } = {}) {
  if (!url) return { error: `set ${URL_VAR} to the local address that takes its tasks` }
  const address = URL.canParse(url) ? new URL(url) : null
  if (address?.protocol !== 'http:' || !LOCAL.has(address.hostname) || address.username || address.password) {
    return { error: `${URL_VAR} must be an http address on this computer (127.0.0.1, localhost or [::1]), without a user name or password` }
  }
  if (token && !/^[\x21-\x7e]{8,}$/.test(token)) return { error: `${TOKEN_VAR} must be at least 8 characters, without spaces` }
  // Longest first, so that no part of a longer secret is left behind.
  // The path whole and by segment. Route words are short: blanking them would blank the log.
  const segments = address.pathname.split('/').filter((part) => part.length >= 8)
  const parts = [...(address.pathname === '/' ? [] : [address.pathname, decode(address.pathname)]), ...segments.flatMap((part) => [part, decode(part)]), ...address.search.slice(1).split('&').flatMap((p) => { const value = p.slice(p.indexOf('=') + 1); return [value, decode(value)] })]
  const secrets = [url, address.href, token, address.host, address.search.slice(1), ...parts.filter((p) => p.length >= 4)].filter(Boolean).sort((a, b) => b.length - a.length)
  const redact = (text) => secrets.reduce((out, secret) => out.replaceAll(secret, '[hidden]'), text)
  return { start: (task) => startTask({ ...task, address, token, redact }) }
}

/** A query value as a server would read it, or as written when it is not valid encoding. */
const decode = (value) => { try { return decodeURIComponent(value) } catch { return value } }

const failed = (error, failureKind = null) => ({ ok: false, error, failureKind, stdout: '' })

/** What the answer means. Only `output` comes from the other side, and it goes to the log file alone. */
function read(status, body) {
  if (status === 401 || status === 403) return { result: failed(`Antigravity refused the connection: check ${TOKEN_VAR}`, 'auth_required') }
  if (status === 429) return { output: body, result: failed('Antigravity is out of quota', 'rate_limit') }
  if (status !== 200) return { output: body, result: failed(`Antigravity's address answered with HTTP status ${status}`) }
  let answer
  try { answer = JSON.parse(body) } catch { /* reported below */ }
  const output = typeof answer?.output === 'string' ? answer.output : ''
  if (answer?.status === 'done') return { output, result: { ok: true, error: null, failureKind: null } }
  if (answer?.status === 'quota') return { output, result: failed('Antigravity is out of quota', 'rate_limit') }
  if (answer?.status === 'failed') return { output, result: failed('Antigravity reported that the task failed') }
  return { output: body, result: failed('Antigravity\'s address gave an answer that could not be understood') }
}

/**
 * Sends one task and waits for its answer. Like `startCliAdapter`, returns
 * `{ done, stop }`. Stopping closes the connection, which cannot force the other side to stop.
 */
function startTask({ taskId, prompt, folder, timeoutMs, logPath, address, token, redact }) {
  const body = JSON.stringify({ taskId, prompt, folder })
  let settle
  const done = new Promise((resolve) => {
    let settled = false
    settle = ({ result, output = '' }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const said = redact(output)
      writeFileSync(logPath, said || `${result.error ?? 'done'}\n`, { flag: 'wx' })
      resolve(result.ok ? { ...result, stdout: said.slice(-2000).trim() } : result)
    }
  })
  let req
  const end = (result) => { settle({ result }); req?.destroy() }
  const timer = setTimeout(() => end(failed(`timeout: no answer from Antigravity after ${Math.round(timeoutMs / 1000)} seconds. It may still be working in the task folder`, 'timeout_unresponsive')), timeoutMs)
  // The system's message would name the address, so only its code is kept.
  const lost = (err) => end(failed(err?.code === 'ECONNREFUSED'
    ? 'Antigravity is closed: nothing answers at its address. Open it, then run this task again'
    : `the connection to Antigravity was lost (${/^[A-Z_\d]+$/.test(err?.code) ? err.code : 'no code'}). Check that it is open`))
  try {
    req = request(address, {
      method: 'POST',
      agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(token && { authorization: `Bearer ${token}` }) }
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        chunks.push(chunk)
        if ((size += chunk.length) > MAX_BYTES) end(failed('the answer from Antigravity was too large'))
      })
      res.on('end', () => settle(read(res.statusCode, Buffer.concat(chunks).toString('utf8'))))
      res.on('error', lost)
    })
    req.on('error', lost)
    req.end(body)
  } catch (err) {
    lost(err)
  }
  return { done, stop: () => end(failed('stopped by you')) }
}
