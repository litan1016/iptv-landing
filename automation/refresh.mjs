// IPTV 自动维护 · 12 小时资源站爬取
// 读取 sources[]（默认 from-the-web/from-the-web.m3u），逐条深度探活，
// 把可用频道合并进 managed.m3u（自动维护清单），按 URL 指纹 + 名称去重。
// 保留 managed 里既有条目（哪怕本次探活失败也不在这里删——剔除交给 6h healthcheck），
// 只做“新增可用频道”。结果写入 automation/result-refresh.json 供微信通知。
// 仅用 Node 内置能力，无 npm 依赖。
import { readFileSync, existsSync } from 'node:fs'
import { parseM3u, createProber, runPool, writeText, writeJson, readConfig, urlKey, nameKey } from './lib.mjs'

const cfg = readConfig(new URL('./config.json', import.meta.url))
const MANAGED = process.env.MANAGED_FILE || cfg.managedFile
const SOURCES = process.env.SOURCES ? process.env.SOURCES.split(',') : cfg.sources
const DRY_RUN = process.env.DRY_RUN === '1'
const CONCURRENCY = Number(process.env.CONCURRENCY || cfg.concurrency || 8)

// 读取已有清单，建立去重集合
let managedRaw = ''
if (existsSync(MANAGED)) managedRaw = readFileSync(MANAGED, 'utf-8')
else managedRaw = '#EXTM3U\n# 自动维护清单（由 automation/refresh.mjs 生成，勿手工编辑本区块）\n\n'
const managedParsed = parseM3u(managedRaw)
const seenUrl = new Set(managedParsed.items.map((i) => urlKey(i.url)))
const seenName = new Set(managedParsed.items.map((i) => nameKey(i.name)))

// 汇总所有来源条目（同名/同址在来源内部也去重）
const sourceItems = []
const srcSeenUrl = new Set()
for (const src of SOURCES) {
  if (!existsSync(src)) { console.warn(`[refresh] 来源不存在，跳过：${src}`); continue }
  const { items } = parseM3u(readFileSync(src, 'utf-8'))
  for (const it of items) {
    const uk = urlKey(it.url)
    if (srcSeenUrl.has(uk)) continue
    srcSeenUrl.add(uk)
    sourceItems.push({ ...it, source: src })
  }
}

console.log(`[refresh] 来源 ${SOURCES.length} 个，去重后 ${sourceItems.length} 条待探活（并发 ${CONCURRENCY}）…`)
const { probe } = createProber(cfg.probe || {})
let done = 0
const probed = await runPool(sourceItems, CONCURRENCY, async (it) => {
  const r = { ...it, ...(await probe(it.url)) }
  done++
  process.stderr.write(`[${done}/${sourceItems.length}] ${r.status === 'alive' ? 'OK  ' : 'DEAD'} ${r.name} ${r.detail || ''}\n`)
  return r
})

const usable = probed.filter((r) => r.status === 'alive')
const added = []
for (const r of usable) {
  const uk = urlKey(r.url), nk = nameKey(r.name)
  if (seenUrl.has(uk) || seenName.has(nk)) continue
  seenUrl.add(uk); seenName.add(nk)
  added.push(r)
}

const result = {
  type: 'refresh',
  time: new Date().toISOString(),
  sources: SOURCES,
  total: sourceItems.length,
  usable: usable.length,
  added: added.length,
  skippedDedup: usable.length - added.length,
  dryRun: DRY_RUN,
  addedList: added.map((a) => ({ name: a.name, group: a.group, url: a.url, source: a.source })),
}
writeJson(new URL('./result-refresh.json', import.meta.url), result)

if (!DRY_RUN && added.length) {
  // 追加到文件末尾（若末尾没换行先补），块标记便于人工识别
  const sep = managedRaw.endsWith('\n') ? '' : '\n'
  const block = [
    '',
    `# === 自动追加 ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC ===`,
    ...added.flatMap((a) => [a.rawExtinf, a.url]),
    '',
  ].join('\n')
  writeText(MANAGED, managedRaw + sep + block)
  console.log(`[refresh] 已写入 ${MANAGED}：新增 ${added.length} 条可用频道。`)
} else if (DRY_RUN) {
  console.log(`[refresh] DRY_RUN=1，可用 ${usable.length} 条、可新增 ${added.length} 条，未写文件。`)
} else {
  console.log(`[refresh] 无新增频道（可用 ${usable.length} 条均已在清单中）。`)
}

console.log(`SUMMARY total=${sourceItems.length} usable=${usable.length} added=${added.length}`)
