// 直播平台订阅源（虎牙 / YY / 斗鱼 / B站）：按新增订阅内容填充对应分类，并保持订阅源内原始顺序。
// 抖音无新增订阅，沿用项目原生动态抓取的频道。
// 供 GitHub 静态聚合(aggregate.mjs) 与云端后处理(cloudPlaylistAggregator.js) 共用。
import { readFileSync, writeFileSync } from 'node:fs'
export { PLATFORM_ORDER, PLATFORM_SUBSCRIPTIONS, PLATFORM_REPLACE_CATS, PLATFORM_URL_MAP } from './nativeCategories.mjs'
import { PLATFORM_SUBSCRIPTIONS } from './nativeCategories.mjs'

// 四个订阅源共有的模板头噪声（列表更新时间 / 4K 测试频道），一律剔除
const NOISE_GROUPS = /^(列表更新时间|4K频道)$/
const NOISE_URL = /cdn\.jsdelivr\.net\/gh\/feiyang666999\/testvideo\//i
const NOISE_NAME = /(4K60P|列表更新时间|测试视频)/i

export function isPlatformNoise(group, name, firstUrl = '') {
  return NOISE_GROUPS.test(String(group || '').trim())
    || NOISE_NAME.test(String(name || ''))
    || NOISE_URL.test(String(firstUrl || ''))
}

// 从 EXTINF 行取显示名（逗号后最后一段），兼容逗号后有空格的写法
function nameOf(extinf) {
  const i = String(extinf || '').lastIndexOf(',')
  return i >= 0 ? String(extinf).slice(i + 1).trim() : ''
}

/**
 * 解析单个平台订阅源，保持源内原始顺序。
 * 返回 [{ cat, order, name, rawExtinf, urls }]
 * 每个直播间独立成条（不按名称合并，避免同名主播/「YY用户」被误聚合）。
 */
export function parsePlatformM3u(text, cat) {
  const lines = String(text || '').replace(/\r/g, '').split('\n')
  const out = []
  let cur = null
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('#EXTINF')) {
      if (cur && cur.urls.length) {
        if (!isPlatformNoise(cur.group, cur.name, cur.urls[0])) out.push(cur)
      }
      const group = (line.match(/group-title="([^"]*)"/) || [, ''])[1]
      cur = {
        cat,
        order: out.length,
        name: nameOf(line),
        group,
        rawExtinf: line,
        urls: [],
      }
    } else if (cur && /^(https?:|rtmp:|rtsp:)/i.test(line)) {
      cur.urls.push(line)
    }
  }
  if (cur && cur.urls.length && !isPlatformNoise(cur.group, cur.name, cur.urls[0])) out.push(cur)
  // 重排 order（剔除噪声后保持连续）
  out.forEach((c, i) => { c.order = i })
  return out
}

// ---------- 云端同步读取 + 异步预热缓存 ----------
// 云端 interfaceStr() 是同步函数，故这里用「内存/文件缓存 + 后台定时刷新」提供同步读取，
// server.mjs 启动时 await preloadPlatformSources() 预热，保证首次请求就有内容。
const CACHE_FILE = new URL('./platform-cache.json', import.meta.url)
const CACHE_TTL_MS = 20 * 60 * 1000
let memCache = null
let timerStarted = false

export function getPlatformChannels() {
  if (memCache && memCache.length) return memCache
  try {
    const data = JSON.parse(readFileSync(CACHE_FILE, 'utf8'))
    if (Array.isArray(data?.channels) && data.channels.length) {
      memCache = data.channels
      return memCache
    }
  } catch { /* 无缓存文件 */ }
  return []
}

async function fetchOne({ cat, url }) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 20000)
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const text = await res.text()
    const ch = parsePlatformM3u(text, cat)
    console.log(`[platformSources] ${cat} ${url} -> ${ch.length} 频道`)
    return ch
  } catch (e) {
    console.warn(`[platformSources] ${cat} 拉取失败: ${e?.name === 'AbortError' ? 'timeout' : e.message}`)
    return []
  } finally { clearTimeout(t) }
}

export async function preloadPlatformSources(force = false) {
  if (!force && memCache && memCache.length) return memCache
  const batches = await Promise.all(PLATFORM_SUBSCRIPTIONS.map(fetchOne))
  const channels = batches.flat()
  if (channels.length) {
    memCache = channels
    try { writeFileSync(CACHE_FILE, JSON.stringify({ time: Date.now(), channels }), 'utf8') } catch { /* 只读文件系统时仅用内存 */ }
  }
  if (!timerStarted) {
    timerStarted = true
    setInterval(() => { preloadPlatformSources(true).catch(() => {}) }, CACHE_TTL_MS).unref?.()
  }
  return channels
}
