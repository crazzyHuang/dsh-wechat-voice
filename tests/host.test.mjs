import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { apply, inject, VOICE_ROUTE } from '../lib/index.js'

const DEFAULT_ID = 'sha256:0123456789abcdef'
const DEFAULT_NAME = 'dsh-voice-5s.wav'

function makeHarness(options = {}) {
  const bytes = options.bytes ?? new Uint8Array(64).fill(7)
  const calls = []
  let route
  let dispose
  const ctx = {
    attachments: {
      async *readFileStream(reference) {
        calls.push(reference)
        if (options.failRead) throw new Error('missing attachment')
        const split = options.splitAt
        if (split === undefined) {
          yield bytes
          return
        }
        yield bytes.subarray(0, split)
        yield bytes.subarray(split)
      },
    },
    connection: {
      fetch: {
        register(value) {
          route = value
          return () => {
            route = undefined
          }
        },
      },
    },
    effect(callback) {
      dispose = callback()
    },
  }
  apply(ctx)
  assert.ok(route, 'apply() registers the playback route')
  assert.equal(typeof dispose, 'function')
  return {
    route,
    calls,
    dispose() {
      dispose()
      assert.equal(route, undefined)
    },
  }
}

function reference(overrides = {}) {
  const params = new URLSearchParams({
    id: DEFAULT_ID,
    name: DEFAULT_NAME,
    bytes: '64',
    ...overrides,
  })
  return `${VOICE_ROUTE}?${params}`
}

function get(route, url, init) {
  return route.fetch(new Request(`http://localhost${url}`, init))
}

test('declares the host services and routes GET/HEAD through the effect scope', () => {
  assert.deepEqual(inject, ['connection', 'attachments'])
  const harness = makeHarness()
  assert.equal(harness.route.path, VOICE_ROUTE)
  assert.deepEqual(harness.route.methods, ['GET', 'HEAD'])
  assert.equal(harness.route.requestBody, 'buffered')
  harness.dispose()
})

test('keeps the published package, client module and playback route aligned', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(pkg.name, '@crazzyhuang/dsh-wechat-voice')
  assert.ok(client.includes(`id: '${pkg.name}'`), 'client module id matches the package name')
  assert.ok(client.includes(`const VOICE_ROUTE = '${VOICE_ROUTE}'`), 'client route matches the host route')
})

test('rejects invalid method and reference before touching attachment storage', async () => {
  const harness = makeHarness()
  const post = await get(harness.route, reference(), { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET, HEAD')

  for (const bad of [
    reference({ id: '../secret' }),
    reference({ name: 'note.txt' }),
    reference({ bytes: '10' }),
    reference({ bytes: '999999999' }),
  ]) {
    const response = await get(harness.route, bad)
    assert.equal(response.status, 400)
  }
  assert.equal(harness.calls.length, 0)
})

test('HEAD returns metadata without reading attachment storage', async () => {
  const harness = makeHarness()
  const response = await get(harness.route, reference(), { method: 'HEAD' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'audio/wav')
  assert.equal(response.headers.get('content-length'), '64')
  assert.equal(response.headers.get('accept-ranges'), 'bytes')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await response.arrayBuffer()).byteLength, 0)
  assert.equal(harness.calls.length, 0)
})

test('GET reassembles chunks and serves the complete WAV', async () => {
  const harness = makeHarness({ splitAt: 17 })
  const response = await get(harness.route, reference())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-length'), '64')
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array(64).fill(7))
  assert.deepEqual(harness.calls, [{ attachmentId: DEFAULT_ID, name: DEFAULT_NAME, bytes: 64 }])
})

test('GET serves bounded, open-ended and suffix byte ranges', async () => {
  const harness = makeHarness()

  const bounded = await get(harness.route, reference(), { headers: { range: 'bytes=2-5' } })
  assert.equal(bounded.status, 206)
  assert.equal(bounded.headers.get('content-range'), 'bytes 2-5/64')
  assert.equal(bounded.headers.get('content-length'), '4')
  assert.deepEqual(new Uint8Array(await bounded.arrayBuffer()), new Uint8Array(4).fill(7))

  const open = await get(harness.route, reference(), { headers: { range: 'bytes=60-' } })
  assert.equal(open.status, 206)
  assert.equal(open.headers.get('content-range'), 'bytes 60-63/64')
  assert.equal((await open.arrayBuffer()).byteLength, 4)

  const suffix = await get(harness.route, reference(), { headers: { range: 'bytes=-3' } })
  assert.equal(suffix.status, 206)
  assert.equal(suffix.headers.get('content-range'), 'bytes 61-63/64')
  assert.equal((await suffix.arrayBuffer()).byteLength, 3)
})

test('unsatisfiable and malformed ranges return 416', async () => {
  const harness = makeHarness()
  for (const range of ['bytes=64-', 'bytes=10-2', 'bytes=-0', 'bytes=-', 'items=0-1']) {
    const response = await get(harness.route, reference(), { headers: { range } })
    assert.equal(response.status, 416, range)
    assert.equal(response.headers.get('content-range'), 'bytes */64', range)
  }
})

test('missing, short or oversized stored data returns 404', async () => {
  const missing = await get(makeHarness({ failRead: true }).route, reference())
  assert.equal(missing.status, 404)

  const short = await get(makeHarness({ bytes: new Uint8Array(63) }).route, reference())
  assert.equal(short.status, 404)

  const oversized = await get(makeHarness({ bytes: new Uint8Array(65) }).route, reference())
  assert.equal(oversized.status, 404)
})
