// 项目原生分类规则（akiralereal/iptv 习惯）
// 权威来源：utils/playlistConfig.js 的 DEFAULT_GROUP_ORDER / LOCAL_GROUP_NAMES / isScenicGroup / sortGroupsByDefault。
// 这里把规则抽成零依赖模块，供 GitHub 静态清单(aggregate.mjs) 与云端后处理(cloudPlaylistAggregator.js) 共用，
// 避免 import 整份 playlistConfig.js 带来的 config/fileUtil 副作用。
//
// 原生分类是「内容来源导向」：央视频 / 体育-今天 / iPanda / B站 / 省份 / 央视景观…
// 与之前自造的 14 主流分类（新闻/财经/音乐/纪录科教…）不同——项目本身没有这些题材类。

// 内容类固定顺序（照搬 playlistConfig.js:43-50）
const SPORTS_GROUPS = ['体育', '体育-昨天', '体育-今天', '体育-明天']
export const DEFAULT_GROUP_ORDER = [
  '公告',
  ...SPORTS_GROUPS,
  '赛事直播',
  '央视', '卫视', '央视频', '亚太', '国际', '影视', '少儿', '教育', '娱乐时尚', '文旅', 'iPanda',
  '虎牙', 'YY', '斗鱼', 'B站', '抖音',
]

// 直播平台分类顺序（用户指定）：按新增订阅方式填充虎牙/YY/斗鱼/B站，抖音沿用项目原生
export const PLATFORM_ORDER = ['虎牙', 'YY', '斗鱼', 'B站', '抖音']
export const PLATFORM_SUBSCRIPTIONS = [
  { cat: '虎牙', url: 'https://sub.ottiptv.cc/huyayqk.m3u' },
  { cat: 'YY', url: 'https://sub.ottiptv.cc/yylunbo.m3u' },
  { cat: '斗鱼', url: 'https://sub.ottiptv.cc/douyuyqk.m3u' },
  { cat: 'B站', url: 'https://sub.ottiptv.cc/bililive.m3u' },
]
export const PLATFORM_REPLACE_CATS = new Set(PLATFORM_SUBSCRIPTIONS.map((x) => x.cat))
export const PLATFORM_URL_MAP = new Map(PLATFORM_SUBSCRIPTIONS.map((x) => [x.url, x.cat]))

// 央视分类内置底频道（用户要求放到最后）
export const CCTV_TAIL_ORDER = ['发现之旅', '国学频道', '老故事']

// 地方台行政区全称（照搬 playlistConfig.js:52-63）
export const LOCAL_GROUP_NAMES = new Set([
  '北京', '天津', '上海', '重庆',
  '河北', '山西', '辽宁', '吉林', '黑龙江',
  '江苏', '浙江', '安徽', '福建', '江西', '山东',
  '河南', '湖北', '湖南', '广东', '海南',
  '四川', '贵州', '云南', '陕西', '甘肃', '青海',
  '内蒙古', '广西', '西藏', '宁夏', '新疆',
  '香港', '澳门', '台湾',
  '地方',
  '沈阳', '南京', '青岛', '广州', '深圳', '福州', '厦门',
])

// 卫视置顶顺序（用户要求）：整合后这几个排「卫视」分类前 5，其余按名称排序
export const TOP_SATELLITE_ORDER = ['安徽卫视', '浙江卫视', '东方卫视', '江苏卫视', '辽宁卫视']

// 城市台 → 所属省（项目规范：城市并入省，仅历史遗留识别用，归组时统一到省名）
const CITY_TO_PROVINCE = {
  沈阳: '辽宁', 南京: '江苏', 青岛: '山东', 广州: '广东',
  深圳: '广东', 福州: '福建', 厦门: '福建',
}

// 无意义分组：项目自带的教程/公告视频，订阅里没有观看价值，删掉
const DROP_GROUPS = /^(公告|教程|说明|帮助|使用说明)$/
const DROP_NAME = /(登录教程|频道添加教程|欢迎使用|使用说明|会员频道登录)/

export function isScenicGroup(name) {
  return /景观|风景|慢直播/.test(String(name || ''))
}

function provinceOfSubgroup(name) {
  const m = /^([^-]+)-./.exec(String(name || '').trim())
  return m && LOCAL_GROUP_NAMES.has(m[1]) ? m[1] : ''
}

export function isLocalGroup(name) {
  const text = String(name || '').trim()
  if (/(?:电视台|地市台)$/.test(text)) return true
  if (provinceOfSubgroup(text)) return true
  const bare = text.replace(/(?:电视台|地市台|频道)$/, '')
  return LOCAL_GROUP_NAMES.has(bare)
}

// 是否丢弃该频道（公告/教程等无意义项）
export function shouldDrop(group, name) {
  return DROP_GROUPS.test(String(group || '').trim()) || DROP_NAME.test(String(name || ''))
}

// 判断 group 是否已是「项目原生分类名」（原生分组原样保留，不再改写）
export function isNativeGroup(group) {
  const g = String(group || '').trim()
  if (DEFAULT_GROUP_ORDER.includes(g)) return true
  if (LOCAL_GROUP_NAMES.has(g)) return true
  if (isScenicGroup(g)) return true
  if (/^体育-(昨天|今天|明天)$/.test(g)) return true
  if (provinceOfSubgroup(g)) return true
  return false
}

// 第三方题材分类 → 项目原生词表的映射（用于 GitHub 静态清单，源里带的是新闻/财经/港澳台等第三方分类）
// 原则：项目原生没有的题材类，归到最接近的原生内容类；实在没有的归「其他」。
const THIRD_PARTY_MAP = {
  '新闻': '国际', '资讯': '国际', '直播新闻': '国际', 'News': '国际',
  '财经': '其他', '经济': '其他', '证券': '其他', '股市': '其他', 'Business': '其他',
  '音乐': '娱乐时尚', 'Music': '娱乐时尚', 'MV': '娱乐时尚',
  '纪录科教': '文旅', '纪录': '文旅', 'Documentary': '文旅', '科普': '文旅', '教育': '教育',
  '影视剧集': '影视', '电影': '影视', '剧集': '影视', '电视剧': '影视', '影院': '影视', 'Movies': '影视',
  '4K超清': '其他', '4K': '其他', '8K': '其他',
  '港澳台': '香港', '国际': '国际', '境外': '国际',
  '央视': '央视', 'CCTV': '央视', '卫视': '卫视', '体育': '体育', '少儿': '少儿',
  '央视频': '央视频', '影视': '影视', '文旅': '文旅', 'iPanda': 'iPanda',
  'B站': 'B站', '抖音': '抖音', '虎牙': '虎牙', '斗鱼': '斗鱼', 'YY': 'YY', 'YY直播': 'YY',
  '赛事直播': '赛事直播', '亚太': '亚太', '娱乐时尚': '娱乐时尚', '教育': '教育',
}

/**
 * 把任意 group-title 归一到项目原生分类名。
 * - 原生分组（云端来源）原样保留
 * - 第三方题材类（GitHub 静态来源）映射到原生词表
 * - 城市台并入所属省；省份/景观/体育-日期原样保留
 */
export function toNativeGroup(group, name = '') {
  let g = String(group || '').trim()
  const n = String(name || '').trim()
  if (!g) g = '其他'

  // 港澳台细分：能从频道名/组名判断具体地区就拆开
  if (/港澳台/.test(g)) {
    if (/澳门|Macau/i.test(n)) return '澳门'
    if (/台湾|Taiwan|中视|华视|台视|民视|三立|东森|TVBS/i.test(n)) return '台湾'
    return '香港'
  }
  // 城市台 → 省
  if (CITY_TO_PROVINCE[g]) return CITY_TO_PROVINCE[g]
  // 已是原生 → 原样
  if (isNativeGroup(g)) return g
  // 第三方题材 → 原生映射（精确）
  if (THIRD_PARTY_MAP[g]) return THIRD_PARTY_MAP[g]

  // 英文国家名 / 地区名（Free-TV 等海外源习惯）：China 按频道名细分，其余归国际
  if (/^China$/i.test(g)) {
    if (/卫视/.test(n)) return '卫视'
    if (/CCTV|中央|央视/i.test(n)) return '央视'
    for (const p of LOCAL_GROUP_NAMES) {
      if (p !== '地方' && n.includes(p)) return CITY_TO_PROVINCE[p] || p
    }
    return '央视'
  }
  if (/^News$/i.test(g)) return '国际'
  if (/^VOD/i.test(g)) return '影视'
  // 常见英文国家/地区名 → 国际（项目原生只有「国际」一个大类，不再细分国家）
  if (/^[A-Za-z][A-Za-z .'-]{2,}$/.test(g) && !/CCTV|IPV4|VOD|HD|SD|UHD/i.test(g)) return '国际'

  // 去掉线路协议/画质后缀后再精确匹配：央视IPV4→央视、卫视IPV6→卫视、4K8K频道→4K
  const stripped = g.replace(/(IPV4|IPV6|高清|超清|标清|蓝光|频道|台)/gi, '').trim()
  if (THIRD_PARTY_MAP[stripped]) return THIRD_PARTY_MAP[stripped]
  if (DEFAULT_GROUP_ORDER.includes(stripped)) return stripped

  // 关键词模糊匹配（按优先级，先内容类后地方）
  // 春晚/影视轮播 → 影视；央视套数 → 央视；卫视 → 卫视
  if (/春晚|历年/.test(g)) return '影视'
  if (/央视|CCTV|中央/i.test(g)) return '央视'
  if (/卫视/.test(g)) return '卫视'
  if (/4K|8K|UHD/i.test(g)) return '其他'
  if (/体育|赛事|足球|篮球/i.test(g)) return '体育'
  if (/少儿|儿童|卡通|动画/i.test(g)) return '少儿'
  if (/电影|剧集|影视|电视剧|影院/i.test(g)) return '影视'
  if (/新闻|资讯/i.test(g)) return '国际'
  if (/纪录|科教|文旅|美食|教育/i.test(g)) return '文旅'

  // 组名含省份关键词（如"浙江卫视"组、英文+省名）
  for (const p of LOCAL_GROUP_NAMES) {
    if (g.includes(p)) return CITY_TO_PROVINCE[p] || p
  }
  // 名称含省份关键词兜底
  for (const p of LOCAL_GROUP_NAMES) {
    if (p !== '地方' && n.includes(p)) return CITY_TO_PROVINCE[p] || p
  }
  return '其他'
}

/**
 * 按项目默认顺序排列分组名（四桶：内容类固定顺序 → 其他 → 地方台 → 景观慢直播置底）。
 * 景观慢直播放在地方台之后；同桶内（含地方台）统一按名称中文排序。
 * 返回排序后的分组名数组。
 */
export function sortNativeGroups(groupNames) {
  const priority = new Map(DEFAULT_GROUP_ORDER.map((name, i) => [name, i]))
  const bucket = (name) => {
    const exact = priority.get(name)
    if (exact !== undefined) return 0
    if (isLocalGroup(name)) return 2
    if (isScenicGroup(name)) return 3
    return 1
  }
  return [...groupNames].sort((a, b) => {
    const ba = bucket(a), bb = bucket(b)
    if (ba !== bb) return ba - bb
    if (ba === 0) {
      const pa = priority.get(a), pb = priority.get(b)
      return pa - pb
    }
    // 同桶内（含地方台、景观）统一按名称中文排序
    if (ba === 2 || ba === 3) return a.localeCompare(b, 'zh-CN')
    return 0
  })
}

/**
 * 频道级最终分类：在 toNativeGroup 基础上，按用户要求拆分「央视频 / 央视 / 卫视」：
 *  - 名称含「卫视」字样 → 卫视（不管原来归在哪个组）
 *  - 其余央视频道（含 CCTV / CETV / CGTN 字样，或「央视频」组里不带「卫视」字样的频道）→ 央视
 *  - 其余保持 toNativeGroup 的结果
 */
export function finalCategory(group, name = '') {
  const n = String(name || '').trim()
  const base = toNativeGroup(group, name)
  if (/卫视/.test(n)) return '卫视'
  if (/CCTV|CETV|CGTN/i.test(n)) return '央视'
  if (base === '央视频') return '央视'
  return base
}

// 名称+数字自然排序（CCTV1 < CCTV2 < ... < CCTV10，避免字符串序把 CCTV10 排在 CCTV2 前）
function naturalCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'zh-CN', { numeric: true })
}

/**
 * 分类内频道排序：
 *  - 央视：名称和数字综合排序（自然排序），发现之旅/国学频道/老故事置底
 *  - 卫视：TOP_SATELLITE_ORDER 前 5 优先，其余按名称排序
 *  - 直播平台（虎牙/YY/斗鱼/B站/抖音）：按新增订阅源里的原始顺序（order 字段）
 *  - 其他（含地方台）：按名称排序
 * 入参为含 name 字段的对象数组，就地排序并返回。
 */
export function sortChannelsInCategory(cat, list) {
  if (cat === '央视') {
    const tailIndex = (name) => {
      const s = String(name || '')
      return CCTV_TAIL_ORDER.findIndex((t) => s.includes(t))
    }
    return list.sort((a, b) => {
      const ia = tailIndex(a.name), ib = tailIndex(b.name)
      // 不在置底名单的排前面；在名单内的按 CCTV_TAIL_ORDER 顺序排最后
      if (ia < 0 && ib >= 0) return -1
      if (ia >= 0 && ib < 0) return 1
      if (ia >= 0 && ib >= 0 && ia !== ib) return ia - ib
      return naturalCompare(a.name, b.name)
    })
  }
  if (cat === '卫视') {
    const topIndex = (name) => {
      const i = TOP_SATELLITE_ORDER.findIndex((t) => String(name || '').startsWith(t))
      return i < 0 ? Infinity : i
    }
    return list.sort((a, b) => {
      const ia = topIndex(a.name), ib = topIndex(b.name)
      if (ia !== ib) return ia - ib
      return naturalCompare(a.name, b.name)
    })
  }
  if (PLATFORM_ORDER.includes(cat)) {
    return list.sort((a, b) => {
      const oa = a.order ?? Infinity, ob = b.order ?? Infinity
      if (oa !== ob) return oa - ob
      return naturalCompare(a.name, b.name)
    })
  }
  return list.sort((a, b) => naturalCompare(a.name, b.name))
}
