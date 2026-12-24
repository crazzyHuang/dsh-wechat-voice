/**
 * Host half of @crazzyhuang/dsh-wechat-voice.
 *
 * The browser sends a durable file attachment plus a transcript in the normal
 * Session prompt. This route only serves the stored WAV back for playback, with
 * authentication supplied by the shared /api Fetch channel.
 */
export const name = 'wechat-voice'
export const inject = ['connection', 'attachments']

export const VOICE_ROUTE = '/api/plugins/crazzyhuang-wechat-voice/audio'
const VOICE_FILE = /^dsh-voice-([1-9][0-9]{0,2})s\.wav$/
const MAX_BYTES = 16 * 1024 * 1024

/**
 * Build safe, complete response headers for one audio representation.
 * @param {number} length - exact byte length of the response body.
 * @returns {Record<string, string>} response headers.
 */
function audioHeaders(length) {
  return {
    'Content-Type': 'audio/wav',
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'inline; filename="dsh-voice.wav"',
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  }
}

/**
 * Interpret one single-range HTTP Range header.
 * @param {string | null} header - raw Range request header.
 * @param {number} size - complete representation size.
 * @returns {{ start: number, end: number } | 'invalid' | undefined} byte range,
 *   `undefined` when absent, or `invalid` when unsatisfiable.
 */
function parseRange(header, size) {
  if (header === null || header.trim() === '') return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === '' && match[2] === '')) return 'invalid'
  let start
  let end
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Number(match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return 'invalid'
    if (end < start) return 'invalid'
    end = Math.min(end, size - 1)
  }
  if (start < 0 || start >= size || end < start) return 'invalid'
  return { start, end }
}

/**
 * Read and validate the file reference encoded in the query string.
 * @param {URLSearchParams} query - request query.
 * @returns {{ attachmentId: string, name: string, bytes: number } | undefined}
 */
function readReference(query) {
  const attachmentId = query.get('id') ?? ''
  const name = query.get('name') ?? ''
  const bytesText = query.get('bytes') ?? ''
  if (!/^[A-Za-z0-9._:-]{1,256}$/.test(attachmentId)) return undefined
  if (!VOICE_FILE.test(name)) return undefined
  if (!/^[1-9][0-9]{0,8}$/.test(bytesText)) return undefined
  const bytes = Number(bytesText)
  if (!Number.isSafeInteger(bytes) || bytes < 44 || bytes > MAX_BYTES) return undefined
  return { attachmentId, name, bytes }
}

/**
 * Handle one GET/HEAD request for a stored voice attachment.
 * @param {object} ctx - host context with the attachment service.
 * @param {Request} request - incoming Fetch request.
 * @returns {Promise<Response>} WAV bytes, a 206 slice, or an error status.
 */
async function handleAudio(ctx, request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const reference = readReference(new URL(request.url).searchParams)
  if (reference === undefined) return new Response('Invalid voice reference', { status: 400 })

  if (request.method === 'HEAD') {
    // Avoid an expensive read for metadata probes. GET performs full integrity
    // verification before it returns any bytes.
    return new Response(null, { status: 200, headers: audioHeaders(reference.bytes) })
  }

  let data
  try {
    const chunks = []
    let total = 0
    for await (const chunk of ctx.attachments.readFileStream(reference, request.signal)) {
      if (!(chunk instanceof Uint8Array)) throw new Error('Unexpected attachment chunk')
      total += chunk.byteLength
      if (total > reference.bytes || total > MAX_BYTES) throw new Error('Attachment size mismatch')
      chunks.push(chunk)
    }
    if (total !== reference.bytes) throw new Error('Attachment size mismatch')
    data = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      data.set(chunk, offset)
      offset += chunk.byteLength
    }
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 })
    return new Response('Voice not found', { status: 404 })
  }

  const range = parseRange(request.headers.get('range'), data.byteLength)
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${data.byteLength}`, 'Accept-Ranges': 'bytes' },
    })
  }
  if (range !== undefined) {
    const slice = data.subarray(range.start, range.end + 1)
    return new Response(slice, {
      status: 206,
      headers: {
        ...audioHeaders(slice.byteLength),
        'Content-Range': `bytes ${range.start}-${range.end}/${data.byteLength}`,
      },
    })
  }
  return new Response(data, { status: 200, headers: audioHeaders(data.byteLength) })
}

/**
 * Register the authenticated playback route for the lifetime of the plugin.
 * @param {object} ctx - Cordis host context.
 */
export function apply(ctx) {
  ctx.effect(
    () => ctx.connection.fetch.register({
      path: VOICE_ROUTE,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => handleAudio(ctx, request),
    }),
    'wechat-voice: voice audio playback route',
  )
}
