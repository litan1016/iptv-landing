// IPTV 自动维护 · 微信通知
// 读取 automation/result-health.json 或 result-refresh.json，生成 Markdown 摘要，
// 支持多渠道：企业微信群机器人（免费无限量，推荐）、WxPusher（免费推个人微信）、
//            PushPlus / Server酱（可能需实名或额度有限）。
// 环境变量（GitHub 仓库 Settings → Secrets and variables → Actions 里配置，配哪个发哪个）：
//   WECOM_WEBHOOK    —— 企业微信群机器人 Webhook 完整 URL（免费，推荐）
//   WXPUSHER_SPT     —— WxPusher 极简推送 SPT（扫码即得，最简单，推荐）
//   WXPUSHER_TOKEN   —— WxPusher 标准推送应用 appToken（wxpusher.zjiecode.com）
//   WXPUSHER_UIDS    —— WxPusher 标准推送接收 UID，多个用英文逗号分隔
//   PUSHPLUS_TOKEN   —— PushPlus token（www.pushplus.plus）
//   SERVERCHAN_KEY   —— Server酱 SendKey（sct.ftqq.com，SCT 开头）
//   WECHAT_TOPIC     ——（可选）PushPlus 群组 topic
// 无 npm 依赖，仅用全局 fetch。
import { readFileSync, existsSync } from 'node:fs'

const wecomWebhook = process.env.WECOM_WEBHOOK || ''
const wxpusherSpt = process.env.WXPUSHER_SPT || ''
const wxpusherToken = process.env.WXPUSHER_TOKEN || ''
const wxpusherUids = process.env.WXPUSHER_UIDS || ''
const pushplusToken = process.env.PUSHPLUS_TOKEN || ''
const serverchanKey = process.env.SERVERCHAN_KEY || ''
const topic = process.env.WECHAT_TOPIC || ''

if (!wecomWebhook && !wxpusherSpt && !wxpusherToken && !pushplusToken && !serverchanKey) {
  console.error('[notify] 未配置任何推送渠道（WXPUSHER_SPT / WECOM_WEBHOOK / WXPUSHER_TOKEN / PUSHPLUS_TOKEN / SERVERCHAN_KEY），跳过推送。')
  process.exit(0)
}

function load(kind) {
  const p = new URL(`./result-${kind}.json`, import.meta.url)
  if (!existsSync(p)) return null
  try { return JSON.parse(readFileSync(p, 'utf-8')) } catch { return null }
}

function buildMarkdown(r) {
  if (!r) return '⚠️ 未找到检测结果文件，可能任务未完成。'
  const t = r.time ? new Date(r.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '-'
  const lines = []
  if (r.type === 'healthcheck') {
    lines.push(`### IPTV 6 小时探活报告`)
    lines.push(`- 时间：${t}（北京时间）`)
    lines.push(`- 清单：\`${r.file}\``)
    lines.push(`- 总数：**${r.total}** ｜ 存活：**${r.alive}** ｜ 失效：**${r.dead}**`)
    if (r.skippedWriteBack) lines.push(`- ⚠️ 存活率仅 ${(r.keepRatio * 100).toFixed(1)}%，低于安全阈值，**未写回**（疑似网络异常）`)
    else if (r.dryRun) lines.push(`- 🧪 试运行，未写回`)
    else lines.push(`- ✅ 已剔除 ${r.dead} 条失效频道`)
    if (r.deadList?.length) {
      lines.push('', '**失效明细：**')
      for (const d of r.deadList.slice(0, 30)) {
        lines.push(`- \`[${d.code}]\` ${d.group ? d.group + ' · ' : ''}${d.name}`)
      }
      if (r.deadList.length > 30) lines.push(`- …另有 ${r.deadList.length - 30} 条`)
    }
  } else if (r.type === 'refresh') {
    lines.push(`### IPTV 12 小时资源站更新`)
    lines.push(`- 时间：${t}（北京时间）`)
    lines.push(`- 来源：${(r.sources || []).map((s) => `\`${s}\``).join('、')}`)
    lines.push(`- 探活：**${r.total}** ｜ 可用：**${r.usable}** ｜ 新增写入：**${r.added}** ｜ 去重跳过：${r.skippedDedup}`)
    if (r.dryRun) lines.push('- 🧪 试运行，未写入')
    if (r.addedList?.length) {
      lines.push('', '**新增频道：**')
      for (const a of r.addedList.slice(0, 30)) lines.push(`- ${a.group ? a.group + ' · ' : ''}${a.name}`)
      if (r.addedList.length > 30) lines.push(`- …另有 ${r.addedList.length - 30} 条`)
    }
  } else {
    lines.push('未知报告类型。')
  }
  lines.push('', '---', '_由 GitHub Actions 自动发送_')
  return lines.join('\n')
}

const kind = process.argv[2] || 'healthcheck'
const report = load(kind)
const content = buildMarkdown(report)
const title = kind === 'refresh' ? 'IPTV 资源站更新' : 'IPTV 探活报告'

// 返回 true 仅当 HTTP 成功且业务码也成功。PushPlus / Server酱 业务失败时仍回 HTTP 200，
// 必须解析 body 里的 code，否则会误报「推送完成」。
async function post(url, options, check) {
  try {
    const res = await fetch(url, options)
    const txt = await res.text()
    console.log(`[notify] HTTP ${res.status} ${txt.slice(0, 300)}`)
    if (!res.ok) return false
    return check(txt)
  } catch (e) {
    console.error(`[notify] 请求失败：${e?.message || e}`)
    return false
  }
}

let sent = false

// 企业微信群机器人：免费、无实名、无条数上限（20 条/分钟）。标题并入正文。
if (wecomWebhook) {
  const md = `### ${title}\n\n${content}`.slice(0, 4000) // 企业微信 markdown 单条上限 4096 字节
  sent = (await post(wecomWebhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgtype: 'markdown', markdown: { content: md } }),
  }, (txt) => {
    try {
      const j = JSON.parse(txt)
      if (j.errcode === 0) return true
      console.error(`[notify] 企业微信机器人失败 errcode=${j.errcode}：${j.errmsg || ''}`)
    } catch { console.error('[notify] 企业微信返回非 JSON') }
    return false
  })) || sent
}

// WxPusher 极简推送：扫一次码拿 SPT，无需注册/建应用/UID，最简单。contentType=3 为 Markdown。
if (wxpusherSpt) {
  const spts = wxpusherSpt.split(',').map((s) => s.trim()).filter(Boolean)
  const body = {
    content: `### ${title}\n\n${content}`,
    summary: title,
    contentType: 3,
  }
  if (spts.length === 1) body.spt = spts[0]
  else body.sptList = spts.slice(0, 10)
  sent = (await post('https://wxpusher.zjiecode.com/api/send/message/simple-push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, (txt) => {
    try {
      const j = JSON.parse(txt)
      if (j.code === 1000) return true
      console.error(`[notify] WxPusher 极简推送失败 code=${j.code}：${j.msg || ''}`)
    } catch { console.error('[notify] WxPusher 极简推送返回非 JSON') }
    return false
  })) || sent
}

// WxPusher 标准推送：关注应用后拿 UID（备选方案）。contentType=3 为 Markdown。
if (wxpusherToken) {
  const uids = wxpusherUids.split(',').map((s) => s.trim()).filter(Boolean)
  const body = {
    appToken: wxpusherToken,
    content: `### ${title}\n\n${content}`,
    contentType: 3,
    uids,
    verifyPay: false,
  }
  sent = (await post('https://wxpusher.zjiecode.com/api/send/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, (txt) => {
    try {
      const j = JSON.parse(txt)
      if (j.code === 1000) return true
      console.error(`[notify] WxPusher 失败 code=${j.code}：${j.msg || ''}`)
    } catch { console.error('[notify] WxPusher 返回非 JSON') }
    return false
  })) || sent
}

if (pushplusToken) {
  const body = { token: pushplusToken, title, content, template: 'markdown' }
  if (topic) body.topic = topic
  sent = (await post('https://www.pushplus.plus/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, (txt) => {
    try {
      const j = JSON.parse(txt)
      if (j.code === 200) return true
      console.error(`[notify] PushPlus 业务失败 code=${j.code}：${j.msg || j.data || ''}`)
      if (j.code === 905) console.error('[notify] PushPlus 账号未实名认证，请到 https://verify.pushplus.plus 完成实名后重试。')
    } catch { console.error('[notify] PushPlus 返回非 JSON') }
    return false
  })) || sent
}
if (serverchanKey) {
  const body = new URLSearchParams({ title, desp: content })
  sent = (await post(`https://sctapi.ftqq.com/${serverchanKey}.send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  }, (txt) => {
    try {
      const j = JSON.parse(txt)
      if (j.code === 0) return true
      console.error(`[notify] Server酱业务失败 code=${j.code}：${j.message || ''}`)
    } catch { console.error('[notify] Server酱返回非 JSON') }
    return false
  })) || sent
}

if (!sent) {
  console.error('[notify] 所有推送渠道均失败。')
  process.exit(1)
}
console.log('[notify] 推送完成。')
