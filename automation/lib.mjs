// automation/lib.mjs
// 共享库：M3U 解析 / 深度探活（HLS 清单+分片、裸流、RTMP 握手）/ 工具函数
// 探活逻辑移植自仓库 scripts/probe-m3u.mjs，只依赖 Node 内置模块，Node 18+ 可用。
// 供 healthcheck.mjs 与 refresh.mjs 复用。
import { readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { randomBytes, createHash } from 'node:crypto'

export const UA = process.env.PROBE_UA ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }

// ---------- M3U 解析 ----------
// 返回 { lines, items:[{extinfIdx,urlIdx,name,group,url,rawExtinf}] }
// 只把 http/https/rtmp 直链当作可探活条目，#EXTVLCOPT 等附加行原样保留在 lines 中。
export function parseM3u(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n')
  const items = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('#EXTINF')) continue
    let j = i + 1
    while (j < lines.length && (lines[j].trim() === '' || lines[j].trimStart().startsWith('#'))) j++
    if (j >= lines.length) continue
    const url = lines[j].trim()
    if (!/^(https?:|rtmp:|rtsp:)/i.test(url)) continue
    const extinf = lines[i]
    items.push({
      extinfIdx: i,
      urlIdx: j,
      name: (extinf.split(',').pop() || '').trim(),
      group: (extinf.match(/group-title="([^"]*)"/) || [, ''])[1],
      url,
      rawExtinf: extinf,
    })
  }
  return { lines, items }
}

// 归一化 URL 作为去重指纹：去协议大小写、去末尾斜杠、去常见临时签名参数
export function urlKey(url) {
  try {
    const u = new URL(url)
    const host = u.hostname.toLowerCase()
    let path = u.pathname.replace(/\/+$/, '')
    const drop = ['expire', 'sign', 'token', 't', 'timestamp', '_', 'ts', 'auth', 'key']
    const params = [...u.searchParams.entries()]
      .filter(([k]) => !drop.includes(k.toLowerCase()))
      .sort((a, b) => a[0].localeCompare(b[0]))
    const qs = params.map(([k, v]) => `${k}=${v}`).join('&')
    return `${host}${path}${qs ? '?' + qs : ''}`
  } catch {
    return String(url).trim().toLowerCase()
  }
}

export function nameKey(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, '')
}

export function hashOf(s) {
  return createHash('sha1').update(String(s)).digest('hex').slice(0, 12)
}

// ---------- HTTP ----------
export function createProber(opts = {}) {
  const TIMEOUT_MS = Number(opts.timeoutMs || 12000)
  const SEG_TIMEOUT_MS = Number(opts.segTimeoutMs || 10000)
  const RETRIES = Math.max(1, Number(opts.retries || 3))
  const RETRY_DELAY_MS = Number(opts.retryDelayMs || 1500)
  const HOST_CONCURRENCY = Number(opts.hostConcurrency || 2)
  const SEG_MIN_BYTES = Number(opts.segMinBytes || 2000)
  const DEEP = opts.deep !== false

  const gates = new Map()
  function hostOf(url) { try { return new URL(url).host } catch { return url } }
  async function withHostGate(url, fn) {
    const h = hostOf(url)
    let g = gates.get(h)
    if (!g) { g = { free: HOST_CONCURRENCY, queue: [] }; gates.set(h, g) }
    if (g.free <= 0) await new Promise((r) => g.queue.push(r))
    g.free--
    try { return await fn() } finally { g.free++; g.queue.shift()?.() }
  }

  async function httpGet(url, { timeoutMs = TIMEOUT_MS, maxBytes = 64 * 1024, referer, range } = {}) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    const t0 = performance.now()
    try {
      const headers = { 'User-Agent': UA }
      if (referer) headers.Referer = referer
      if (range) headers.Range = range
      const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers })
      let ttfb = (performance.now() - t0) / 1000
      const chunks = []
      let total = 0
      if (res.body) {
        const reader = res.body.getReader()
        let first = true
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (first) { ttfb = (performance.now() - t0) / 1000; first = false }
            chunks.push(Buffer.from(value)); total += value.length
            if (maxBytes && total >= maxBytes) break
          }
        } catch { /* 读到一半被 abort：已下到的字节仍算数 */ }
        reader.cancel().catch(() => {})
      }
      return {
        ok: res.status >= 200 && res.status < 400, code: res.status, finalUrl: res.url || url,
        ctype: res.headers.get('content-type') || '', ttfb, bytes: total, buf: Buffer.concat(chunks),
      }
    } catch (e) {
      const code = e?.name === 'AbortError' ? 'timeout' : (e?.cause?.code || e?.code || 'error')
      return { ok: false, code, finalUrl: url, ctype: '', ttfb: 0, bytes: 0, buf: Buffer.alloc(0) }
    } finally { clearTimeout(timer) }
  }

  const firstUri = (txt, base) => {
    for (const l of txt.split('\n')) {
      const s = l.trim()
      if (s && !s.startsWith('#')) { try { return new URL(s, base).href } catch { return null } }
    }
    return null
  }
  const lastUri = (txt, base) => {
    const ls = txt.split('\n')
    for (let i = ls.length - 1; i >= 0; i--) {
      const s = ls[i].trim()
      if (s && !s.startsWith('#')) { try { return new URL(s, base).href } catch { return null } }
    }
    return null
  }
  const variantUri = (txt, base) => {
    const ls = txt.split('\n')
    for (let i = 0; i < ls.length; i++) {
      if (!ls[i].trim().startsWith('#EXT-X-STREAM-INF')) continue
      for (const n of ls.slice(i + 1)) {
        const s = n.trim()
        if (s && !s.startsWith('#')) { try { return new URL(s, base).href } catch { return null } }
      }
    }
    return null
  }

  async function probeHttpOnce(url) {
    const r = await withHostGate(url, () => httpGet(url))
    if (!r.ok) return { status: 'dead', code: r.code, detail: `HTTP ${r.code}` }
    if (!DEEP) return { status: 'alive', code: r.code, ttfb: r.ttfb, detail: '仅状态码' }

    const text = r.buf.toString('utf8')
    if (text.slice(0, 200).includes('#EXTM3U')) {
      let txt = text, base = r.finalUrl, ttfb = r.ttfb
      for (let d = 0; d < 2 && txt.includes('#EXT-X-STREAM-INF'); d++) {
        const v = variantUri(txt, base)
        if (!v) break
        const rv = await withHostGate(v, () => httpGet(v, { referer: base }))
        if (!rv.ok || !rv.bytes) return { status: 'dead', code: 'variant', detail: `主清单通但子清单取不到 (${rv.code})` }
        txt = rv.buf.toString('utf8'); base = rv.finalUrl; ttfb += rv.ttfb
      }
      const live = !txt.includes('#EXT-X-ENDLIST')
      const candidates = [...new Set([live ? lastUri(txt, base) : firstUri(txt, base), firstUri(txt, base)].filter(Boolean))]
      if (!candidates.length) return { status: 'dead', code: 'empty', detail: '清单里没有分片（空播放列表）' }
      let rs
      for (const seg of candidates) {
        rs = await withHostGate(seg, () => httpGet(seg, {
          timeoutMs: SEG_TIMEOUT_MS, maxBytes: 400_000, range: 'bytes=0-400000', referer: base,
        }))
        if (rs.bytes >= SEG_MIN_BYTES) break
      }
      if (rs.bytes < SEG_MIN_BYTES) return { status: 'dead', code: 'segment', detail: `分片下不动 (${rs.code}, ${rs.bytes}B)` }
      return { status: 'alive', code: r.code, ttfb: ttfb + rs.ttfb, detail: 'hls' }
    }

    if (/^\s*<(!doctype|html)/i.test(text.slice(0, 200))) {
      const title = (text.match(/<title>([^<]*)<\/title>/i) || [, ''])[1].trim()
      return { status: 'dead', code: 'html', detail: `返回 HTML 而非流${title ? '：' + title : ''}` }
    }
    const rs = r.bytes >= SEG_MIN_BYTES ? r : await withHostGate(url, () => httpGet(url, {
      timeoutMs: SEG_TIMEOUT_MS, maxBytes: 400_000, range: 'bytes=0-400000',
    }))
    if (rs.bytes < SEG_MIN_BYTES) return { status: 'dead', code: 'nodata', detail: `非清单且无数据 (${rs.ctype || '?'}, ${rs.bytes}B)` }
    const kind = rs.buf[0] === 0x47 ? 'ts' : (rs.buf.subarray(0, 3).toString() === 'FLV' ? 'flv' : 'bin')
    return { status: 'alive', code: r.code, ttfb: rs.ttfb, detail: `裸流 ${kind}` }
  }

  // ---------- RTMP ----------
  const amfStr = (s) => { const b = Buffer.from(s, 'utf8'); const h = Buffer.alloc(3); h[0] = 0x02; h.writeUInt16BE(b.length, 1); return Buffer.concat([h, b]) }
  const amfKey = (s) => { const b = Buffer.from(s, 'utf8'); const h = Buffer.alloc(2); h.writeUInt16BE(b.length, 0); return Buffer.concat([h, b]) }
  const amfNum = (n) => { const b = Buffer.alloc(9); b.writeDoubleBE(n, 1); return b }
  const amfBool = (v) => Buffer.from([0x01, v ? 1 : 0])
  const amfNull = () => Buffer.from([0x05])
  const amfObj = (pairs) => Buffer.concat([
    Buffer.from([0x03]), ...pairs.flatMap(([k, v]) => [amfKey(k), v]), Buffer.from([0x00, 0x00, 0x09]),
  ])
  function rtmpChunk(csid, ts, mtype, msid, payload, chunkSize = 128) {
    const h = Buffer.alloc(12)
    h[0] = csid & 0x3f
    h.writeUIntBE(ts, 1, 3)
    h.writeUIntBE(payload.length, 4, 3)
    h[7] = mtype
    h.writeUInt32LE(msid, 8)
    const parts = [h, payload.subarray(0, chunkSize)]
    for (let o = chunkSize; o < payload.length; o += chunkSize) {
      parts.push(Buffer.from([0xc0 | (csid & 0x3f)]), payload.subarray(o, o + chunkSize))
    }
    return Buffer.concat(parts)
  }
  function probeRtmpOnce(url) {
    return new Promise((resolve) => {
      let u
      try { u = new URL(url) } catch { return resolve({ status: 'dead', code: 'badurl', detail: 'rtmp 地址无法解析' }) }
      const path = u.pathname.replace(/^\/+|\/+$/g, '')
      const app = path.split('/')[0]
      const stream = path.slice(app.length + 1)
      if (!app || !stream) return resolve({ status: 'dead', code: 'badurl', detail: 'rtmp 缺少 app/stream' })
      const t0 = performance.now()
      let phase = 'handshake', hs = Buffer.alloc(0), body = Buffer.alloc(0), settled = false
      const sock = net.createConnection({ host: u.hostname, port: Number(u.port) || 1935 })
      const done = (r) => { if (settled) return; settled = true; clearTimeout(timer); sock.destroy(); resolve(r) }
      const timer = setTimeout(() => done(verdict()), TIMEOUT_MS)
      function verdict() {
        const txt = body.toString('latin1')
        if (phase === 'handshake') return { status: 'dead', code: 'handshake', detail: `RTMP 握手无响应（收到 ${hs.length}B）` }
        if (/NetConnection\.Connect\.(Rejected|Failed)/.test(txt)) return { status: 'dead', code: 'rejected', detail: 'connect 被拒绝' }
        if (/NetStream\.Play\.(StreamNotFound|Failed)/.test(txt)) return { status: 'dead', code: 'notfound', detail: '流不存在' }
        if (!txt.includes('NetConnection.Connect.Success')) return { status: 'dead', code: 'noreply', detail: `握手过但 connect 无响应（${body.length}B）` }
        if (body.length < 60_000) return { status: 'dead', code: 'nomedia', detail: `connect 成功但拉不到音视频（仅 ${body.length}B）` }
        return { status: 'alive', code: 'rtmp', ttfb: (performance.now() - t0) / 1000, detail: `rtmp ${Math.round(body.length / 1024)}KB` }
      }
      sock.setTimeout(TIMEOUT_MS, () => done(verdict()))
      sock.on('error', (e) => done({ status: 'dead', code: e?.code || 'error', detail: `连不上：${e?.code || e?.message}` }))
      sock.on('close', () => done(verdict()))
      sock.on('connect', () => sock.write(Buffer.concat([Buffer.from([0x03]), Buffer.alloc(8), randomBytes(1528)])))
      sock.on('data', (d) => {
        if (phase === 'handshake') {
          hs = Buffer.concat([hs, d])
          if (hs.length < 1 + 1536 * 2) return
          sock.write(hs.subarray(1, 1537))
          const extra = hs.subarray(1 + 1536 * 2)
          phase = 'command'
          sock.write(rtmpChunk(3, 0, 20, 0, Buffer.concat([
            amfStr('connect'), amfNum(1), amfObj([
              ['app', amfStr(app)], ['flashVer', amfStr('LNX 9,0,124,2')],
              ['tcUrl', amfStr(`rtmp://${u.host}/${app}`)], ['fpad', amfBool(false)],
              ['capabilities', amfNum(15)], ['audioCodecs', amfNum(4071)],
              ['videoCodecs', amfNum(252)], ['videoFunction', amfNum(1)], ['objectEncoding', amfNum(0)],
            ]),
          ])))
          sock.write(rtmpChunk(3, 0, 20, 0, Buffer.concat([amfStr('createStream'), amfNum(2), amfNull()])))
          sock.write(rtmpChunk(8, 0, 20, 1, Buffer.concat([amfStr('play'), amfNum(3), amfNull(), amfStr(stream), amfNum(-2000)])))
          if (extra.length) body = Buffer.concat([body, extra])
          return
        }
        body = Buffer.concat([body, d])
        if (body.length > 120_000) done(verdict())
      })
    })
  }

  const probeOnce = (url) => (/^rtmp:/i.test(url) ? probeRtmpOnce(url) : probeHttpOnce(url))

  async function probe(url) {
    let last
    for (let attempt = 1; attempt <= RETRIES; attempt++) {
      last = await probeOnce(url)
      if (last.status === 'alive') return last
      if (attempt < RETRIES) await sleep(RETRY_DELAY_MS * attempt)
    }
    return last
  }

  return { probe }
}

// ---------- 并发池 ----------
export async function runPool(arr, n, fn) {
  const out = new Array(arr.length)
  let idx = 0
  await Promise.all(Array.from({ length: Math.min(n, arr.length) }, async () => {
    while (idx < arr.length) { const cur = idx++; out[cur] = await fn(arr[cur]) }
  }))
  return out
}

// ---------- 文件 / 报告 ----------
export function readConfig(path) {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

export function writeJson(path, obj) {
  writeFileSync(path, JSON.stringify(obj, null, 2) + '\n')
}

export function writeText(path, text) {
  writeFileSync(path, String(text).replace(/\n+$/, '\n') + '\n')
}

export function isMain(metaUrl) {
  if (!metaUrl) return true
  try { return import.meta.url === new URL(metaUrl, import.meta.url).href } catch { return true }
}
