// 主流 IPTV 分类归并：把 143 个杂乱分组（省份 + 国家 + 语言）压成 ~14 个主流分类。
// 目标：和 Tivimate / IPTV Editor / 主流中文订阅一致的分类习惯。

// 最终输出分类（顺序即清单里的排列顺序）
export const CATEGORIES = [
  '📺 央视',
  '🛰️ 卫视',
  '🏙️ 地方台',
  '🏀 体育',
  '🧒 少儿',
  '📰 新闻',
  '🎬 影视剧集',
  '💰 财经',
  '📖 纪录科教',
  '🎵 音乐',
  '📡 4K超清',
  '🌏 国际',
  '🇭🇰 港澳台',
  '🔧 其他',
]

const CN_PROVINCES = [
  '安徽', '北京', '重庆', '福建', '甘肃', '广东', '广西', '贵州', '海南', '河北',
  '河南', '黑龙江', '湖北', '湖南', '吉林', '江苏', '江西', '辽宁', '内蒙古', '宁夏',
  '青海', '山东', '山西', '陕西', '上海', '四川', '天津', '西藏', '新疆', '云南', '浙江',
  '深圳', '广州', '南京', '杭州', '成都', '武汉', '西安', '苏州', '无锡', '东莞', '佛山',
]

//  contains 匹配：group 包含任一关键词即归到该类
const RULES = [
  ['📡 4K超清', ['4K', '8K', '4k', 'UHD', '2160']],
  ['🏀 体育', ['体育', 'Sport', 'sport', '足球', '篮球', '赛事', '奥运', '世界杯', '高尔夫', '赛车']],
  ['🧒 少儿', ['少儿', '儿童', '卡通', '动漫', '动画', 'Kids', 'Cartoon']],
  ['📰 新闻', ['新闻', 'News', '资讯', '直播新闻']],
  ['🎬 影视剧集', ['影视', '电影', '剧集', '电视剧', '影院', 'Movies', 'Movie', '剧场', '历年春晚', '轮播点播', 'VOD']],
  ['💰 财经', ['财经', '经济', 'Business', '证券', '股市']],
  ['📖 纪录科教', ['纪录', '科教', '纪录片', 'Documentar', '科普', '教育', '文旅', '美食']],
  ['🎵 音乐', ['音乐', 'Music', 'MV', 'Channel V']],
  ['📺 央视', ['央视', 'CCTV', '中央']],
  ['🛰️ 卫视', ['卫视', 'Satellite']],
  ['🇭🇰 港澳台', ['香港', 'Hong Kong', '澳门', 'Macau', '台湾', 'Taiwan', '中视', '华视', '台视', '民视', '三立', '东森', 'TVBS']],
]

// 归一化为「主流分类」。输入 group-title，输出 CATEGORIES 之一。
export function classify(group, name = '') {
  const g = String(group || '').trim()
  const n = String(name || '').trim()
  const hay = g + ' ' + n

  // 1) 国内省份优先（省级卫视/地方台都归地方台，除非组名就是"卫视"这种全国汇总组）
  const isProvince = CN_PROVINCES.some((p) => g.includes(p))
  if (isProvince) return '🏙️ 地方台'

  // 2) 4K 特例（组名明确是 4K 频道的）
  if (/4K|8K|UHD|2160/i.test(g)) return '📡 4K超清'

  // 3) 其余主题规则
  for (const [cat, keys] of RULES) {
    if (cat === '📡 4K超清') continue
    if (keys.some((k) => g.includes(k) || n.includes(k))) return cat
  }

  // 纯"卫视"汇总组（无省份）-> 卫视
  if (/^卫视/.test(g)) return '🛰️ 卫视'

  // 全国频道 / 国内其他 -> 央视
  if (/全国|国内|中国|China|CCTV/.test(hay)) return '📺 央视'

  // 英文国家名或明确的国际组 -> 国际
  if (/^(国际|境外)/.test(g)) return '🌏 国际'
  if (/[A-Za-z]{3,}/.test(g) && !/CCTV|IPV4|VOD/i.test(g)) return '🌏 国际'

  return '🔧 其他'
}

// 频道名归一化：用于聚合同一频道的多条线路。
// 去掉 4K/高清/线路标记/空格/全半角差异，保留核心识别信息。
export function normalizeChannelName(name) {
  let s = String(name || '').trim()
  // 去掉线路/清晰度/版本标记
  s = s.replace(/[（(【\[「『]?\s*(线路\d+|高清|超清|标清|蓝光|SD|HD|FHD|UHD|4K|8K|IPV4|IPV6|完整版|official)\s*[)）】\]」』]?/gi, '')
  s = s.replace(/[Ⓨ⭐★✪•·『』\[\]【】]/g, '')
  // CCTV5+ / CCTV5+体育赛事 是独立频道，先打上 plus 标记，避免与 CCTV5 合并成同一频道的多线路
  s = s.replace(/\bcctv[\s\-—_.]*(\d+)\s*\+/gi, 'cctv$1plus')
  s = s.replace(/\b(中央|央视)[\s]*(\d+)\s*\+/g, 'cctv$2plus')
  // CCTV 归一化：CCTV-1 / CCTV1 / CCTV 1 / 央视一套 / CCTV-1 综合 -> cctv1
  s = s.replace(/\bcctv[\s\-—_.]*(\d+)/gi, 'cctv$1')
  s = s.replace(/\b(中央|央视)[\s]*(\d+)/g, 'cctv$2')
  // 央视中文套数
  const cnNum = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
  s = s.replace(/(中央|央视)([一二三四五六七八九十])(套|频道)?/g, (_, _p, d) => `cctv${cnNum[d] || d}`)
  // CCTV1 后面的中文描述词(综合/财经/科教...)全去掉，只留编号；保留 CCTV5+ 的 plus 标记
  s = s.replace(/(cctv\d+plus|cctv\d+).*$/i, '$1')
  // 其他频道：去掉常见后缀词和尾部描述
  s = s.replace(/(卫星频道|高清频道|卫视频道|频道|直播|官方|电视台)$/gi, '')
  // 全角空格/标点统一，去所有空白和常见分隔
  s = s.replace(/[\s\u3000\-—_.]+/g, '').toLowerCase()
  return s
}

// 从 EXTINF 中提取一个稳定的显示名（用 nameKey 逻辑，取逗号后的显示名）
export function displayName(rawExtinf) {
  return (String(rawExtinf || '').split(',').pop() || '').trim()
}
