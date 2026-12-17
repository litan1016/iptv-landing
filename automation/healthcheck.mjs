// IPTV 自动维护 · 6 小时探活
// 读取 managed.m3u（自动维护清单），逐条深度探活，剔除失效频道，写回文件。
// 结果写入 automation/result-health.json，供 notify.mjs 发微信通知。
// 安全阀：存活比例低于 MIN_KEEP_RATIO 时不写回，避免 runner 网络异常导致整单被清空。
// 仅用 Node 内置能力，无 npm 依赖。
import { readFileSync, writeFileSync } from 'node:fs'
import { parseM3u, createProber, runPool, writeText, writeJson, readConfig } from './lib.mjs'

const cfg = readConfig(new URL('./config.json', import.meta.url))
const FILE = process.env.MANAGED_FILE || cfg.managedFile
const DRY_RUN = process.env.DRY_RUN === '1'
const CONCURRENCY = Number(process.env.CONCURRENCY || cfg.concurrency || 8)
const MIN_KEEP_RATIO = Number(process.env.MIN_KEEP_RATIO || cfg.minKeepRatio || 0.5)

const raw = readFileSync(FILE, 'utf-8')
const { lines, items } = parseM3u(raw)
const { probe } = createProber(cfg.probe || {})

console.log(`[healthcheck] ${FILE} 共 ${items.length} 条，深度探活（并发 ${CONCURRENCY}）…`)

let done = 0
const results = await runPool(items, CONCURRENCY, async (it) => {
  const r = { ...it, ...(await probe(it.url)) }
  done++
  process.stderr.write(`[${done}/${items.length}] ${r.status === 'alive' ? 'OK  ' : 'DEAD'} ${r.name} ${r.detail || ''}\n`)
  return r
})

const alive = results.filter((r) => r.status === 'alive')
const dead = results.filter((r) => r.status === 'dead')
const keepRatio = items.length ? alive.length / items.length : 1

const result = {
  type: 'healthcheck',
  time: new Date().toISOString(),
  file: FILE,
  total: items.length,
  alive: alive.length,
  dead: dead.length,
  keepRatio: Number(keepRatio.toFixed(3)),
  dryRun: DRY_RUN,
  skippedWriteBack: false,
  deadList: dead.map((d) => ({ name: d.name, group: d.group, url: d.url, code: d.code, detail: d.detail })),
}
writeJson(new URL('./result-health.json', import.meta.url), result)

if (!DRY_RUN) {
  if (items.length > 0 && keepRatio < MIN_KEEP_RATIO) {
    result.skippedWriteBack = true
    writeJson(new URL('./result-health.json', import.meta.url), result)
    console.warn(`[healthcheck] 存活比例 ${(keepRatio * 100).toFixed(1)}% < 阈值 ${(MIN_KEEP_RATIO * 100).toFixed(0)}%，疑似 runner 网络异常，跳过写回以免误删。`)
  } else if (dead.length) {
    const drop = new Set()
    for (const d of dead) { drop.add(d.extinfIdx); drop.add(d.urlIdx) }
    const kept = lines.filter((_, i) => !drop.has(i))
    const clean = []
    for (const l of kept) {
      if (l.trim() === '' && clean.length && clean[clean.length - 1].trim() === '') continue
      clean.push(l)
    }
    writeText(FILE, clean.join('\n'))
    console.log(`[healthcheck] 已写回 ${FILE}：剔除 ${dead.length} 条，保留 ${alive.length} 条。`)
  } else {
    console.log('[healthcheck] 无失效频道，文件未改动。')
  }
} else {
  console.log('[healthcheck] DRY_RUN=1，仅生成报告，未修改文件。')
}

console.log(`SUMMARY total=${items.length} alive=${alive.length} dead=${dead.length} keepRatio=${result.keepRatio}`)
