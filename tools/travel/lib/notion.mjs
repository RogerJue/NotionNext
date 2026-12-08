/* Notion 客户端 + 初始化 + 读取
   只依赖 Node 内置 fetch。API 版本固定 2022-06-28。 */

const API_VERSION = '2022-06-28'

export class NotionError extends Error {
  constructor(message, status = 0, body = null) {
    super(message)
    this.name = 'NotionError'
    this.status = status
    this.body = body
  }
}

export class Notion {
  constructor({ token, baseUrl = 'https://api.notion.com/v1', timeout = 30000 } = {}) {
    if (!token) throw new NotionError('没有配置 Notion Integration Token')
    this.token = token
    this.baseUrl = String(baseUrl).replace(/\/+$/u, '')
    this.timeout = timeout
  }

  async request(pathname, { method = 'GET', body } = {}) {
    let lastError
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(this.baseUrl + pathname, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Notion-Version': API_VERSION,
            'Content-Type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeout),
        })
        const text = await response.text()
        let data = {}
        try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
        if (!response.ok) {
          const detail = data?.message || data?.raw || text.slice(0, 300)
          const error = new NotionError(`Notion API ${response.status}：${detail}`, response.status, data)
          if ((response.status === 429 || response.status >= 500) && attempt < 2) {
            lastError = error
            await sleep(600 * (attempt + 1))
            continue
          }
          throw error
        }
        return data
      } catch (error) {
        if (error instanceof NotionError) throw error
        lastError = error
        if (attempt < 2) { await sleep(400); continue }
        throw new NotionError(`连接 Notion 失败：${error.message}`)
      }
    }
    throw lastError
  }

  get(pathname) { return this.request(pathname) }
  post(pathname, body) { return this.request(pathname, { method: 'POST', body }) }
  patch(pathname, body) { return this.request(pathname, { method: 'PATCH', body }) }

  async me() { return this.get('/users/me') }

  async retrieveDatabase(id) { return this.get(`/databases/${id}`) }

  async retrievePage(id) { return this.get(`/pages/${id}`) }

  async queryAll(databaseId, { filter, sorts, pageSize = 100 } = {}) {
    const results = []
    let cursor
    do {
      const payload = { page_size: pageSize }
      if (filter) payload.filter = filter
      if (sorts) payload.sorts = sorts
      if (cursor) payload.start_cursor = cursor
      const data = await this.post(`/databases/${databaseId}/query`, payload)
      results.push(...(data.results || []))
      cursor = data.has_more ? data.next_cursor : null
    } while (cursor)
    return results
  }

  async children(blockId) {
    const results = []
    let cursor
    do {
      const query = new URLSearchParams({ page_size: '100' })
      if (cursor) query.set('start_cursor', cursor)
      const data = await this.get(`/blocks/${blockId}/children?${query}`)
      results.push(...(data.results || []))
      cursor = data.has_more ? data.next_cursor : null
    } while (cursor)
    return results
  }

  async createPage(parent, properties, children) {
    const body = { parent, properties }
    if (children && children.length) body.children = children.slice(0, 100)
    return this.post('/pages', body)
  }

  async appendBlocks(blockId, children) {
    const out = []
    for (let i = 0; i < children.length; i += 100) {
      const chunk = children.slice(i, i + 100)
      out.push(await this.patch(`/blocks/${blockId}/children`, { children: chunk }))
    }
    return out
  }
}

/* ---------------- 属性读取 ---------------- */

export function plainText(rich) {
  if (!Array.isArray(rich)) return ''
  return rich.map(item => item?.plain_text ?? item?.text?.content ?? '').join('')
}

export function prop(page, name) {
  return page?.properties?.[name]
}

export function readTitle(page, name) {
  const value = prop(page, name)
  return plainText(value?.title).trim()
}

export function readRich(page, name) {
  const value = prop(page, name)
  return plainText(value?.rich_text).trim()
}

export function readSelect(page, name) {
  const value = prop(page, name)
  if (!value) return ''
  if (value.type === 'select') return value.select?.name || ''
  if (value.type === 'status') return value.status?.name || ''
  return ''
}

export function readMulti(page, name) {
  const value = prop(page, name)
  return (value?.multi_select || []).map(item => item.name)
}

export function readDate(page, name) {
  const value = prop(page, name)
  return value?.date?.start || ''
}

export function readNumber(page, name) {
  const value = prop(page, name)
  return typeof value?.number === 'number' ? value.number : null
}

export function readRelation(page, name) {
  const value = prop(page, name)
  return (value?.relation || []).map(item => item.id)
}

export function readFiles(page, name) {
  const value = prop(page, name)
  return (value?.files || [])
    .map(item => {
      if (item.type === 'external') return { url: item.external?.url, name: item.name }
      return { url: item.file?.url, name: item.name, expiry: item.file?.expiry_time }
    })
    .filter(item => item.url)
}

export function pageTitle(page) {
  if (!page?.properties) return ''
  for (const value of Object.values(page.properties)) {
    if (value?.type === 'title') return plainText(value.title).trim()
  }
  return ''
}

/* ---------------- ID 工具 ---------------- */

export function normalizeId(input) {
  const raw = String(input || '').trim()
  if (!raw) return ''
  const hex = raw.replace(/-/gu, '')
  const match = hex.match(/[0-9a-fA-F]{32}/u)
  if (!match) return ''
  const value = match[0].toLowerCase()
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

export function parsePageId(input) {
  return normalizeId(input)
}

/* ---------------- 建库 ---------------- */

const TYPE_OPTIONS = [
  ['交通', 'blue'],
  ['景点', 'orange'],
  ['吃', 'red'],
  ['住', 'purple'],
  ['看', 'green'],
  ['坐坐', 'brown'],
  ['逛', 'yellow'],
]

function rt(content) {
  return [{ type: 'text', text: { content: String(content).slice(0, 1900) } }]
}

export async function createWorkspace(client, { parentPageId, log = () => {} } = {}) {
  const parent = { type: 'page_id', page_id: parentPageId }
  await client.retrievePage(parentPageId)
  log('父页面可访问，开始创建 4 个数据库')

  const tripDb = await client.post('/databases', {
    parent,
    icon: { type: 'emoji', emoji: '🧭' },
    title: rt('旅行 · 行程'),
    properties: {
      名称: { title: {} },
      副标题: { rich_text: {} },
      开始日期: { date: {} },
      结束日期: { date: {} },
      状态: { select: { options: [{ name: '计划中', color: 'blue' }, { name: '已完成', color: 'green' }] } },
      简介: { rich_text: {} },
      封面: { files: {} },
      里程: { number: { format: 'number' } },
      人均: { number: { format: 'number' } },
    },
  })
  log(`已创建「旅行 · 行程」`)

  const dayDb = await client.post('/databases', {
    parent,
    icon: { type: 'emoji', emoji: '📅' },
    title: rt('旅行 · 每日'),
    properties: {
      名称: { title: {} },
      所属旅行: { relation: { database_id: tripDb.id, type: 'single_property', single_property: {} } },
      日期: { date: {} },
      城市: { rich_text: {} },
      区域: { rich_text: {} },
      标题: { rich_text: {} },
      天气: { rich_text: {} },
      概述: { rich_text: {} },
      预算: { rich_text: {} },
      封面: { files: {} },
      排序: { number: { format: 'number' } },
      状态: { select: { options: [{ name: '已发布', color: 'green' }, { name: '待审核', color: 'yellow' }, { name: '已拒绝', color: 'red' }] } },
      提交人: { rich_text: {} },
    },
  })
  log(`已创建「旅行 · 每日」`)

  const stopDb = await client.post('/databases', {
    parent,
    icon: { type: 'emoji', emoji: '📍' },
    title: rt('旅行 · 地点'),
    properties: {
      名称: { title: {} },
      每日: { relation: { database_id: dayDb.id, type: 'single_property', single_property: {} } },
      时间: { rich_text: {} },
      类型: { select: { options: TYPE_OPTIONS.map(([name, color]) => ({ name, color })) } },
      一句话: { rich_text: {} },
      介绍: { rich_text: {} },
      贴士: { rich_text: {} },
      停留: { rich_text: {} },
      坐标: { rich_text: {} },
      地址: { rich_text: {} },
      照片: { files: {} },
      排序: { number: { format: 'number' } },
      状态: { select: { options: [{ name: '已发布', color: 'green' }, { name: '待审核', color: 'yellow' }, { name: '已拒绝', color: 'red' }] } },
      提交人: { rich_text: {} },
    },
  })
  log(`已创建「旅行 · 地点」`)

  const journalDb = await client.post('/databases', {
    parent,
    icon: { type: 'emoji', emoji: '📖' },
    title: rt('旅行 · 日志'),
    properties: {
      标题: { title: {} },
      所属旅行: { relation: { database_id: tripDb.id, type: 'single_property', single_property: {} } },
      日期: { date: {} },
      正文: { rich_text: {} },
      照片: { files: {} },
      标签: { multi_select: { options: [] } },
      排序: { number: { format: 'number' } },
    },
  })
  log(`已创建「旅行 · 日志」`)

  return {
    tripDbId: tripDb.id,
    dayDbId: dayDb.id,
    stopDbId: stopDb.id,
    journalDbId: journalDb.id,
  }
}

/* ---------------- 示例内容 ---------------- */

export async function seedSample(client, ids, { log = () => {} } = {}) {
  const today = new Date()
  const start = new Date(today.getTime() + 30 * 86400000)
  const iso = date => date.toISOString().slice(0, 10)
  const days = [0, 1, 2, 3, 4].map(offset => {
    const d = new Date(start.getTime() + offset * 86400000)
    return iso(d)
  })
  const photo = (id, name) => ({
    files: [{
      type: 'external',
      name,
      external: { url: `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=1600` },
    }],
  })
  const dayCovers = [34675317, 36552433, 38690155, 38329326, 6241959]

  const trip = await client.createPage(
    { database_id: ids.tripDbId },
    {
      名称: { title: rt('示例：风花雪月') },
      副标题: { rich_text: rt('大理 · 丽江 五日') },
      开始日期: { date: { start: days[0] } },
      结束日期: { date: { start: days[4] } },
      状态: { select: { name: '计划中' } },
      简介: { rich_text: rt('这是自动生成的示例。把这一行改成你自己的旅行，再按天填内容。') },
      封面: photo(36535752, 'cover.jpg'),
      里程: { number: 370 },
      人均: { number: 2880 },
    },
  )
  log('已创建示例旅行')

  const dayPages = []
  const daySamples = [
    { city: '大理', area: '古城 / 三塔', title: '落地大理，先去看三塔', weather: '晴 19° / 7°' },
    { city: '大理', area: '环洱海西线', title: '洱海的风，把话都吹散了', weather: '晴 20° / 8°' },
    { city: '丽江', area: '大理 → 丽江', title: '动车穿过山谷，去另一座古城', weather: '晴 18° / 5°' },
    { city: '丽江', area: '玉龙雪山', title: '4,506 米，走两步喘三步', weather: '晴 -3° / 12°' },
    { city: '丽江', area: '白沙 / 返程', title: '白沙的早晨，慢一点再走', weather: '晴 17° / 4°' },
  ]

  for (let i = 0; i < daySamples.length; i++) {
    const sample = daySamples[i]
    const page = await client.createPage(
      { database_id: ids.dayDbId },
      {
        名称: { title: rt(`D${i + 1} ${sample.city}`) },
        所属旅行: { relation: [{ id: trip.id }] },
        日期: { date: { start: days[i] } },
        城市: { rich_text: rt(sample.city) },
        区域: { rich_text: rt(sample.area) },
        标题: { rich_text: rt(sample.title) },
        天气: { rich_text: rt(sample.weather) },
        概述: { rich_text: rt('把这一天的安排写在这里。') },
        封面: photo(dayCovers[i], `day-${i + 1}.jpg`),
        排序: { number: i + 1 },
      },
    )
    dayPages.push(page)
  }
  log('已创建 5 天')

  const stops = [
    [0, '12:20', '大理凤仪机场', '交通', '机场很小，取完行李十分钟就能出门', '从机场到古城约 30 公里。', '出口右手边是网约车上车点', '大理凤仪机场'],
    [0, '16:00', '崇圣寺三塔', '景点', '倒影公园才是拍照的地方', '主塔千寻塔建于唐代。', '只想拍三塔可以只去倒影公园', '崇圣寺三塔'],
    [1, '08:30', '才村码头', '景点', '生态廊道从这里开始', '才村到喜洲约 18 公里。', '租车前拍一张车身照片', '才村码头'],
    [1, '12:00', '喜洲古镇', '吃', '破酥粑粑要趁热吃', '白族民居保存最好的村子。', '', '喜洲古镇'],
    [2, '16:30', '黑龙潭公园', '景点', '天气好时，潭水里有一整座玉龙雪山', '从古城北门步行 15 分钟。', '早上去光线最好', '黑龙潭公园 丽江'],
    [3, '09:30', '冰川公园大索道', '景点', '十五分钟，从森林到雪线', '上站海拔 4,506 米，慢慢走。', '氧气瓶山下买更便宜', '玉龙雪山冰川公园'],
    [4, '09:00', '白沙古镇', '景点', '丽江最安静的古镇', '从束河打车 15 分钟。', '', '白沙古镇'],
  ]

  for (let i = 0; i < stops.length; i++) {
    const [dayIndex, time, name, type, note, desc, tips, address] = stops[i]
    await client.createPage(
      { database_id: ids.stopDbId },
      {
        名称: { title: rt(name) },
        每日: { relation: [{ id: dayPages[dayIndex].id }] },
        时间: { rich_text: rt(time) },
        类型: { select: { name: type } },
        一句话: { rich_text: rt(note) },
        介绍: { rich_text: rt(desc) },
        贴士: { rich_text: rt(tips) },
        停留: { rich_text: rt('1 小时') },
        地址: { rich_text: rt(address) },
        排序: { number: i + 1 },
      },
    )
  }
  log('已创建 7 个地点')

  await client.createPage(
    { database_id: ids.journalDbId },
    {
      标题: { title: rt('示例日志：第一晚') },
      所属旅行: { relation: [{ id: trip.id }] },
      日期: { date: { start: days[0] } },
      正文: { rich_text: rt('飞机落地的时候，窗外的山是赭红色的。\n放下包就出门找吃的，街上灯笼已经亮了。') },
      照片: photo(36797803, 'journal-1.jpg'),
      标签: { multi_select: [{ name: '大理' }, { name: '第一晚' }] },
      排序: { number: 1 },
    },
  )
  log('已创建 1 篇日志')

  await client.appendBlocks(trip.id, [
    { object: 'block', type: 'heading_2', heading_2: { rich_text: rt('贴士') } },
    { object: 'block', type: 'toggle', toggle: { rich_text: rt('高反怎么办？'), children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: rt('提前一天别喝酒，上山慢走，氧气瓶山下买。') } }] } },
    { object: 'block', type: 'heading_2', heading_2: { rich_text: rt('打包清单') } },
    { object: 'block', type: 'to_do', to_do: { rich_text: rt('身份证 / 驾照'), checked: false } },
    { object: 'block', type: 'to_do', to_do: { rich_text: rt('充电宝'), checked: false } },
    { object: 'block', type: 'heading_2', heading_2: { rich_text: rt('预订') } },
    { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('去程航班 | 11/14 08:05 上海 → 12:05 大理 | 示例') } },
    { object: 'block', type: 'heading_2', heading_2: { rich_text: rt('花费') } },
    { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('机票 | 1100 | 往返') } },
    { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('住宿 | 800 | 4 晚') } },
  ])
  log('已写入示例贴士 / 清单 / 预订 / 花费')

  return { tripPageId: trip.id }
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
