// IPTV 自动维护 · 单脚本双模式（GitHub Actions 海外节点优化版 v3）
//
//   node automation/aggregate.mjs refresh   # 12h：拉取多个公开源 → 探活 → 同名频道聚合成多线路 → 全量重建
//   node automation/aggregate.mjs health    # 6h ：对现有清单逐线路探活 → 剔除死线路（频道全死才删）
//
// 设计要点：
// 1. 远程源用 fetch 拉取（原 refresh.mjs 只读本地文件，所以只有 116 条）。
// 2. 多线路聚合：同一频道（归一化名相同）的多个可用 URL 合并到一个 #EXTINF 之下，
//    主流播放器（Tivimate / Perfect Player / IPTV Editor 等）会识别为可切换线路，第一条失败自动切下一条。
// 3. 项目原生分类：分组映射到 akiralereal/iptv 原生词表并按默认顺序排列（见 nativeCategories.mjs）。
// 4. 宽容探活：只剔除明确失效（HTTP 4xx/5xx、HTML 错误页）；超时/连接重置一律保留。
// 5. 结果写入 result-health.json / result-refresh.json，notify.mjs 直接复用。
import { readFileSync, existsSync } from 'node:fs'
import { urlKey, runPool, writeText, writeJson, readConfig, UA } from './lib.mjs'
import { normalizeChannelName, displayName } from './categories.mjs'
import { toNativeGroup, finalCategory, sortNativeGroups, sortChannelsInCategory, shouldDrop, PLATFORM_URL_MAP, PLATFORM_REPLACE_CATS } from './nativeCategories.mjs'
import { parsePlatformM3u } from './platformSources.mjs'

const cfg = readConfig(new URL('./config.json', import.meta.url))
const MODE = process.argv[2] || 'refresh'
const MANAGED = process.env.MANAGED_FILE || cfg.managedFile
const DRY_RUN = process.env.DRY_RUN === '1'
const CONCURRENCY = Number(process.env.CONCURRENCY || cfg.fastConcurrency || 16)
const TIMEOUT = Number(process.env.PROBE_TIMEOUT || cfg.fastTimeoutMs || 9000)
const MIN_KEEP = Number(process.env.MIN_KEEP_RATIO || cfg.minKeepRatio || 0.3)
const MAX_LINES = Number(process.env.MAX_LINES_PER_CHANNEL || cfg.maxLinesPerChannel || 8)

const REMOTE = process.env.REMOTE_SOURCES
  ? process.env.REMOTE_SOURCES.split(',')
  : (cfg.remoteSources || [])

function log(...a) { console.log('[aggregate]', ...a) }

// ---------- 解析 m3u，保留每个频道的多条 URL ----------
// 返回 [{ rawExtinf, name, group, urls:[...] }]，只收 URL 非空者（顺带修复空 EXTINF）
function parseMulti(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n')
  const channels = []
  let cur = null
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('#EXTINF')) {
      if (cur && cur.urls.length) channels.push(cur)
      cur = {
        rawExtinf: line,
        name: displayName(line),
        group: (line.match(/group-title="([^"]*)"/) || [, ''])[1],
        urls: [],
      }
    } else if (cur && /^(https?:|rtmp:|rtsp:)/i.test(line)) {
      cur.urls.push(line)
    }
  }
  if (cur && cur.urls.length) channels.push(cur)
  return channels
}

// ---------- 拉取远程源 ----------
async function fetchSource(url) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 25000)
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': UA } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const text = await res.text()
    const platformCat = PLATFORM_URL_MAP.get(url)
    const ch = platformCat
      ? parsePlatformM3u(text, platformCat).map((c) => ({ ...c, platform: platformCat }))
      : parseMulti(text)
    const urlCount = ch.reduce((s, c) => s + c.urls.length, 0)
    log(`  源 ${url} -> ${ch.length} 频道 / ${urlCount} 线路${platformCat ? ` [平台:${platformCat}]` : ''}`)
    return { url, channels: ch }
  } catch (e) {
    log(`  源 ${url} 失败：${e?.name === 'AbortError' ? 'timeout' : e.message}`)
    return { url, channels: [], error: true }
  } finally { clearTimeout(t) }
}

// ---------- 宽容探活 ----------
async function quickProbe(url) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT)
  const t0 = Date.now()
  try {
    const res = await fetch(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: { 'User-Agent': UA, Range: 'bytes=0-65536' },
    })
    const ms = Date.now() - t0
    if (res.status >= 400) return { status: 'dead', code: res.status, detail: `HTTP ${res.status}`, ms }
    let head = ''
    try {
      if (res.body) {
        const rd = res.body.getReader()
        const { value } = await Promise.race([
          rd.read(), new Promise((r) => setTimeout(() => r({ value: null }), 2500)),
        ])
        if (value) head = Buffer.from(value).toString('utf8', 0, 300)
        rd.cancel().catch(() => {})
      }
    } catch { /* ignore */ }
    if (/^\s*<(!doctype|html|head)/i.test(head)) return { status: 'dead', code: 'html', detail: 'HTML错误页', ms }
    return { status: 'alive', code: res.status, detail: 'live', ms }
  } catch (e) {
    const code = e?.name === 'AbortError' ? 'timeout' : (e?.cause?.code || e?.code || 'neterr')
    return { status: 'alive', code, detail: `保留(${code})`, ms: Date.now() - t0 }
  } finally { clearTimeout(t) }
}

// ---------- 读取现有清单（多线路感知） ----------
let managedRaw = ''
if (existsSync(MANAGED)) managedRaw = readFileSync(MANAGED, 'utf-8')
const managedChannels = parseMulti(managedRaw)
log(`现有清单 ${MANAGED}：${managedChannels.length} 频道`)

let channelList = []
let sourcesUsed = []

if (MODE === 'refresh') {
  log(`拉取 ${REMOTE.length} 个公开源…`)
  const fetched = await runPool(REMOTE, 4, fetchSource)
  sourcesUsed = fetched.filter((f) => !f.error).map((f) => f.url)
  // 合并所有频道（同名先不合并，探活后再按名聚合线路）
  const all = []
  for (const f of fetched) {
    for (const c of f.channels) all.push({ ...c, source: f.url, platform: c.platform || PLATFORM_URL_MAP.get(f.url) || '' })
  }
  for (const c of managedChannels) all.push({ ...c, source: 'managed', platform: '' })

  // 按归一化频道名聚合：把同名频道的所有 URL 收拢到一个频道的多线路里
  // 例外：直播平台新增订阅（虎牙/YY/斗鱼/B站）每个直播间独立成条、保持订阅源顺序，不参与按名合并与探活
  const grouped = new Map()
  for (const c of all) {
    const key = normalizeChannelName(c.name)
    if (!key) continue
    if (c.platform) {
      const pkey = `${c.platform}|${c.order ?? 0}|${key}`
      grouped.set(pkey, {
        name: c.name, group: c.platform, rawExtinf: c.rawExtinf,
        platform: c.platform, order: c.order ?? 0,
        urls: c.urls.map((u) => ({ url: u, source: c.source })),
      })
      continue
    }
    // 这 4 个平台分类完全由新增订阅填充，忽略普通源/旧清单里的旧内容
    if (PLATFORM_REPLACE_CATS.has(finalCategory(c.group, c.name))) continue
    if (!grouped.has(key)) grouped.set(key, { name: c.name, group: c.group, rawExtinf: c.rawExtinf, urls: [], sources: new Set() })
    const g = grouped.get(key)
    // 名称更"正规"的（较长、带 tvg- 属性）作为显示名
    if (c.rawExtinf.length > g.rawExtinf.length) g.rawExtinf = c.rawExtinf
    if (c.name.length > g.name.length) g.name = c.name
    if (!g.group && c.group) g.group = c.group
    for (const u of c.urls) g.urls.push({ url: u, source: c.source })
  }
  // 每条线路按 URL 去重
  for (const g of grouped.values()) {
    const seen = new Set()
    g.urls = g.urls.filter((u) => {
      const k = urlKey(u.url)
      if (seen.has(k)) return false
      seen.add(k); return true
    })
  }
  channelList = [...grouped.values()]
  const urlTotal = channelChannels(channelList)
  log(`聚合后 ${channelList.length} 个频道 / ${urlTotal} 条线路，开始逐线路探活（并发 ${CONCURRENCY}）…`)
} else if (MODE === 'health') {
  channelList = managedParsedChannels()
  sourcesUsed = [MANAGED]
  const urlCount = channelList.reduce((s, c) => s + c.urls.length, 0)
  log(`现有清单 ${channelList.length} 频道 / ${urlCount} 线路，逐线路探活（并发 ${CONCURRENCY}）…`)
} else {
  console.error('用法：node automation/aggregate.mjs refresh|health')
  process.exit(2)
}

function managedParsedChannels() {
  if (!existsSync(MANAGED)) return []
  const list = parseMulti(readFileSync(MANAGED, 'utf-8'))
  // 恢复平台频道的标记与源内顺序，使 health 模式也跳过直播间探活并保持订阅顺序
  const counters = new Map()
  for (const c of list) {
    const g = String(c.group || '').trim()
    const p = PLATFORM_REPLACE_CATS.has(g) ? g
      : (PLATFORM_REPLACE_CATS.has(finalCategory(g, c.name)) ? finalCategory(g, c.name) : '')
    if (p) {
      c.platform = p
      c.order = counters.get(p) || 0
      counters.set(p, c.order + 1)
    }
  }
  return list
}
function channelChannels(list) { return list.reduce((s, c) => s + c.urls.length, 0) }

// ---------- 逐线路探活 ----------
// 构造扁平任务：{ chIdx, url, ... }；平台新增订阅为实时直播间，跳过探活以免误删且拖慢
const tasks = []
channelList.forEach((c, ci) => {
  if (c.platform) {
    c.keptUrls = c.urls.map((u) => (typeof u === 'string' ? u : u.url))
    return
  }
  c.urls.forEach((u) => tasks.push({ ci, url: typeof u === 'string' ? u : u.url, src: typeof u === 'string' ? '' : u.source }))
})

let done = 0
const results = await runPool(tasks, CONCURRENCY, async (t) => {
  const r = { ...t, ...(await quickProbe(t.url)) }
  if (++done % 500 === 0) log(`  探活进度 ${done}/${tasks.length}`)
  return r
})

// 回填：每个频道保留 alive 的线路，按响应时间排序，最多 MAX_LINES 条
const deadLines = []
channelList.forEach((c, ci) => {
  if (c.platform) return
  const mine = results.filter((r) => r.ci === ci)
  const aliveLines = mine.filter((r) => r.status === 'alive')
    .sort((a, b) => (a.ms || 9999) - (b.ms || 9999))
    .slice(0, MAX_LINES)
  for (const r of mine.filter((r) => r.status === 'dead')) deadLines.push(r)
  c.keptUrls = aliveLines.map((r) => r.url)
  c.deadUrls = mine.filter((r) => r.status === 'dead').map((r) => r.url)
})

const channelsWithLines = channelList.filter((c) => c.keptUrls && c.keptUrls.length)
const channelsRemoved = channelList.filter((c) => !c.keptUrls || !c.keptUrls.length)
log(`探活完成：${channelList.length} 频道 → 保留 ${channelsWithLines.length}，删除 ${channelsRemoved.length}（死线路 ${deadLines.length} 条）`)

// ---------- 报告 ----------
const isRefresh = MODE === 'refresh'
const report = isRefresh ? {
  type: 'refresh', time: new Date().toISOString(), sources: sourcesUsed,
  total: tasks.length, usable: tasks.length - deadLines.length, added: channelsWithLines.length,
  skippedDedup: 0, dryRun: DRY_RUN, dead: deadLines.length,
  channels: channelsWithLines.length, lines: channelChannels(channelsWithLines),
  addedList: channelsWithLines.slice(0, 60).map((c) => ({ name: c.name, group: c.platform || finalCategory(c.group, c.name), url: c.keptUrls[0], source: 'public' })),
} : {
  type: 'healthcheck', time: new Date().toISOString(), file: MANAGED,
  total: tasks.length, alive: tasks.length - deadLines.length, dead: deadLines.length,
  keepRatio: tasks.length ? Number(((tasks.length - deadLines.length) / tasks.length).toFixed(3)) : 1,
  dryRun: DRY_RUN, skippedWriteBack: false,
  channels: channelsWithLines.length,
  deadList: deadLines.slice(0, 60).map((d) => ({ name: channelList[d.ci]?.name || '', group: channelList[d.ci]?.group || '', url: d.url, code: d.code, detail: d.detail })),
}
const keepRatio = report.keepRatio ?? (tasks.length ? (tasks.length - deadLines.length) / tasks.length : 1)

writeJson(new URL(isRefresh ? './result-refresh.json' : './result-health.json', import.meta.url), report)

// ---------- 写回（多线路 + 项目原生分类） ----------
function renderPlaylist(channels) {
  const byCat = new Map()
  for (const c of channels) {
    // 删公告/教程等无意义项
    if (shouldDrop(c.group, c.name)) continue
    const cat = c.platform || finalCategory(c.group, c.name)
    if (!byCat.has(cat)) byCat.set(cat, [])
    byCat.get(cat).push(c)
  }
  // 按项目默认顺序排列：内容类固定顺序 → 其他 → 地方台 → 景观置底
  const cats = sortNativeGroups([...byCat.keys()])
  const out = [
    '#EXTM3U',
    `# === 自动生成 ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${sourcesUsed.length} 源 · ${channels.length} 频道 · 多线路可切换 · 项目原生分类 ===`,
  ]
  for (const cat of cats) {
    const list = sortChannelsInCategory(cat, byCat.get(cat))
    out.push('', `# === 分组：${cat} (${list.length}) ===`)
    for (const c of list) {
      // 重写 group-title 为项目原生分类名（播放器按这个显示分类）
      const extinf = /group-title="[^"]*"/.test(c.rawExtinf)
        ? c.rawExtinf.replace(/group-title="[^"]*"/, `group-title="${cat}"`)
        : c.rawExtinf.replace(/^(#EXTINF:[^,]*)?,/, `$1 tvg-name="${c.name}" group-title="${cat}",`)
      out.push(extinf, ...c.keptUrls)
    }
  }
  return { text: out.join('\n'), catCount: cats.length }
}

if (DRY_RUN) {
  log('DRY_RUN=1，未写文件。')
} else if (isRefresh) {
  const { text, catCount } = renderPlaylist(channelsWithLines)
  writeText(MANAGED, text)
  log(`已重建 ${MANAGED}：${channelsWithLines.length} 频道 / ${catCount} 项目原生分类 / ${channelChannels(channelsWithLines)} 条线路。`)
} else {
  if (tasks.length && keepRatio < MIN_KEEP) {
    report.skippedWriteBack = true
    writeJson(new URL('./result-health.json', import.meta.url), report)
    log(`存活率 ${(keepRatio * 100).toFixed(1)}% < 阈值 ${(MIN_KEEP * 100).toFixed(0)}%，疑似网络异常，跳过写回以免误删。`)
  } else if (deadLines.length) {
    const { text } = renderPlaylist(channelList.filter((c) => c.keptUrls && c.keptUrls.length))
    writeText(MANAGED, text)
    log(`已写回 ${MANAGED}：剔除 ${deadLines.length} 条死线路，保留 ${channelsWithLines.length} 频道。`)
  } else {
    log('无失效线路，文件未改动。')
  }
}

console.log(`SUMMARY mode=${MODE} channels=${channelsWithLines.length} lines=${channelChannels(channelsWithLines)} deadLines=${deadLines.length} keepRatio=${keepRatio.toFixed(3)}`)
