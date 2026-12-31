import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  isControlRequestAuthorized,
  isPublicControlPath,
  ControlServer,
} from './control-server'

type RequestOverrides = {
  method?: string
  origin?: string
  authorization?: string
  controlHeader?: string
  remoteAddress?: string
}

const makeRequest = (overrides: RequestOverrides = {}): Parameters<typeof isControlRequestAuthorized>[0] => ({
  method: overrides.method ?? 'GET',
  headers: {
    ...(overrides.origin ? { origin: overrides.origin } : {}),
    ...(overrides.authorization ? { authorization: overrides.authorization } : {}),
    ...(overrides.controlHeader ? { 'x-yuizaki-backend-token': overrides.controlHeader } : {}),
  },
  socket: { remoteAddress: overrides.remoteAddress ?? '127.0.0.1' },
}) as Parameters<typeof isControlRequestAuthorized>[0]

describe('control-server token helper', () => {
  // The control server no longer enforces this check: it binds to loopback and the
  // Origin allow-list rejects foreign pages, which is the boundary this local app
  // needs. The helper stays exported (and tested) so a caller that still wants to
  // prove token possession can, and so a stricter mode could be restored in one line.
  const token = 'control-secret'

  it('rejects a no-Origin request without a token', () => {
    expect(isControlRequestAuthorized(makeRequest(), new URL('http://localhost/api/ping'), token)).toBe(false)
  })

  it('rejects a wrong bearer token', () => {
    expect(isControlRequestAuthorized(
      makeRequest({ authorization: 'Bearer wrong-token' }),
      new URL('http://localhost/api/ping'),
      token,
    )).toBe(false)
  })

  it('accepts the expected bearer token without an Origin header', () => {
    expect(isControlRequestAuthorized(
      makeRequest({ authorization: `Bearer ${token}` }),
      new URL('http://localhost/api/ping'),
      token,
    )).toBe(true)
  })

  it('accepts the legacy query bootstrap token only for local no-Origin GETs', () => {
    expect(isControlRequestAuthorized(
      makeRequest(),
      new URL(`http://localhost/api/ping?control_token=${token}`),
      token,
    )).toBe(true)
    expect(isControlRequestAuthorized(
      makeRequest({ origin: 'http://localhost:38945' }),
      new URL(`http://localhost/api/ping?control_token=${token}`),
      token,
    )).toBe(false)
    expect(isControlRequestAuthorized(
      makeRequest({ method: 'POST' }),
      new URL(`http://localhost/api/ping?control_token=${token}`),
      token,
    )).toBe(false)
  })

  it('accepts the existing backend token header', () => {
    expect(isControlRequestAuthorized(
      makeRequest({ controlHeader: token }),
      new URL('http://localhost/api/ping'),
      token,
    )).toBe(true)
  })
})

describe('control-server public routes', () => {
  it('keeps health and pet assets public while protecting other API paths', () => {
    expect(isPublicControlPath('GET', '/health', false)).toBe(true)
    expect(isPublicControlPath('GET', '/api/health', false)).toBe(true)
    expect(isPublicControlPath('GET', '/api/pet/assets/live2d/model.json', true)).toBe(true)
    expect(isPublicControlPath('POST', '/api/health', false)).toBe(false)
    expect(isPublicControlPath('GET', '/api/ping', false)).toBe(false)
  })
})

describe('renderer asset caching', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuizaki-static-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<html><head></head><body>app</body></html>')
  writeFileSync(join(dir, 'assets', 'main-Ab12_cd3.js'), 'export {}')
  writeFileSync(join(dir, 'assets', 'custom.js'), 'export {}')
  const control = new ControlServer({} as never, {} as never, {} as never, {} as never,
    {} as never, dir, undefined, {} as never, { getBackendApiToken: () => 'test' } as never)
  const entry = control as unknown as { handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> }
  const server = createServer((req, res) => { void entry.handleRequest(req, res) })
  let origin = ''

  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('caches content-hashed assets for repeated visits', async () => {
    const response = await fetch(`${origin}/assets/main-Ab12_cd3.js`)
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await response.text()).toBe('export {}')
  })

  it('does not cache mutable assets or the runtime metadata bootstrap', async () => {
    expect((await fetch(`${origin}/assets/custom.js`)).headers.get('cache-control')).toBeNull()
    expect((await fetch(`${origin}/`)).headers.get('cache-control')).toBe('no-store')
    expect((await fetch(`${origin}/assets/missing-Ab12_cd3.js`)).headers.get('cache-control')).toBe('no-store')
  })
})
