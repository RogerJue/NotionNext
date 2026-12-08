/* 从 Notion 读取 → 处理图片 / 坐标 → 生成静态页 → 发布到站点 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  Notion,
  readDate, readFiles, readNumber, readRelation, readRich, readSelect, readTitle,
  pageTitle, plainText,
} from './notion.mjs'
import { geocode, haversine } from './amap.mjs'

const execFileAsync = promisify(execFile)

const TYPE_MAP = {
  交通: 'transport', 景点: 'sight', 吃: 'food', 住: 'hotel', 看: 'view', 坐坐: 'cafe', 逛: 'market',
}

const DAY_COLORS = ['#b8442a', '#2c6a68', '#8a5a3b', '#3c5a78', '#6e7a4f']

/* ---------------- 小工具 ---------------- */

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function toIsoDate(value) {
  if (!value) return ''
  return String(value).slice(0, 10)
}

function splitLines(text) {
  return String(text || '')
    .split(/\r?\n/u)
    .map(line => line.replace(/^[-•·]\s*/u, '').trim())
    .filter(Boolean)
}

function formatDateRange(start, end) {
  if (!start) return ''
  const a = start.replace(/-/gu, '.')
  if (!end || end === start) return a
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  const b = sameYear ? end.slice(5).replace(/-/gu, '.') : end.replace(/-/gu, '.')
  return `${a} — ${b}`
}

async function readTripPage(client, ids, preferredId) {
  let trips = []
  try {
    trips = await client.queryAll(ids.tripDbId, {
      sorts: [{ property: '开始日期', direction: 'ascending' }],
    })
  } catch {
    trips = await client.queryAll(ids.tripDbId)
  }
  if (!trips.length) throw new Error('「旅行 · 行程」数据库是空的，先在 Notion 里建一行')
  const page = (preferredId && trips.find(item => item.id === preferredId)) || trips[0]
  return page
}

async function readDays(client, ids, tripPageId, warnings) {
  let pages = []
  try {
    pages = await client.queryAll(ids.dayDbId, {
      filter: { property: '所属旅行', relation: { contains: tripPageId } },
    })
  } catch {
    pages = await client.queryAll(ids.dayDbId)
  }
  pages = pages.filter(page => {
    const relations = readRelation(page, '所属旅行')
    return relations.length === 0 || relations.includes(tripPageId)
  })
  pages = pages.filter(page => {
    const status = readSelect(page, '状态')
    return status !== '待审核' && status !== '已拒绝'
  })
  if (!pages.length) throw new Error('「旅行 · 每日」里没有挂到这个行程的日期')
  const days = pages.map((page, index) => ({
    id: page.id,
    name: readTitle(page, '名称') || pageTitle(page),
    date: toIsoDate(readDate(page, '日期')),
    city: readRich(page, '城市'),
    area: readRich(page, '区域'),
    title: readRich(page, '标题') || readTitle(page, '名称'),
    weather: readRich(page, '天气'),
    summary: readRich(page, '概述'),
    budget: readRich(page, '预算'),
    cover: readFiles(page, '封面')[0] || null,
    order: readNumber(page, '排序') ?? index + 1,
  }))
  days.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.order - b.order)
  const missingDate = days.filter(day => !day.date)
  if (missingDate.length) warnings.push(`${missingDate.length} 天没有填日期，已排在最后`)
  return days
}

async function readStops(client, ids, days, warnings) {
  const dayIds = new Set(days.map(day => day.id))
  let pages = []
  if (days.length) {
    const filter = days.length === 1
      ? { property: '每日', relation: { contains: days[0].id } }
      : { or: days.map(day => ({ property: '每日', relation: { contains: day.id } })) }
    try {
      pages = await client.queryAll(ids.stopDbId, { filter })
    } catch {
      pages = await client.queryAll(ids.stopDbId)
    }
  }
  const byDay = new Map()
  for (const page of pages) {
    const relation = readRelation(page, '每日')
    const dayId = relation.find(id => dayIds.has(id))
    if (!dayId) {
      warnings.push(`地点「${readTitle(page, '名称') || pageTitle(page)}」没有关联到任何一天，已跳过`)
      continue
    }
    const typeName = readSelect(page, '类型')
    const status = readSelect(page, '状态')
    if (status === '待审核' || status === '已拒绝') continue
    let type = TYPE_MAP[typeName]
    if (!type && typeName) {
      const key = Object.keys(TYPE_MAP).find(name => typeName.includes(name))
      type = key ? TYPE_MAP[key] : 'sight'
    }
    if (!type) type = 'sight'
    const item = {
      id: page.id,
      dayId,
      time: readRich(page, '时间'),
      name: readTitle(page, '名称') || pageTitle(page),
      type,
      note: readRich(page, '一句话'),
      desc: readRich(page, '介绍'),
      tips: splitLines(readRich(page, '贴士')),
      stay: readRich(page, '停留'),
      coordText: readRich(page, '坐标'),
      address: readRich(page, '地址'),
      photo: readFiles(page, '照片')[0] || null,
      order: readNumber(page, '排序') ?? 999,
      lat: null,
      lng: null,
    }
    if (!byDay.has(dayId)) byDay.set(dayId, [])
    byDay.get(dayId).push(item)
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => (a.order - b.order) || String(a.time).localeCompare(String(b.time)))
  }
  return byDay
}

async function readJournal(client, ids, tripPageId, warnings) {
  let pages = []
  try {
    pages = await client.queryAll(ids.journalDbId, {
      filter: { property: '所属旅行', relation: { contains: tripPageId } },
    })
  } catch {
    pages = await client.queryAll(ids.journalDbId)
  }
  pages = pages.filter(page => {
    const relations = readRelation(page, '所属旅行')
    return relations.length === 0 || relations.includes(tripPageId)
  })
  return pages.map((page, index) => {
    const text = readRich(page, '正文')
    return {
      id: page.id,
      title: readTitle(page, '标题') || pageTitle(page),
      date: toIsoDate(readDate(page, '日期')),
      text: splitLines(text).length ? splitLines(text) : (text ? [text] : []),
      photo: readFiles(page, '照片')[0] || null,
      tags: (page.properties?.标签?.multi_select || []).map(item => `#${item.name}`),
      order: readNumber(page, '排序') ?? index + 1,
    }
  }).sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.order - b.order)
}

/* ---------------- 行程页面正文：贴士 / 清单 / 预订 / 花费 ---------------- */

function blockText(block) {
  const value = block?.[block.type]
  return plainText(value?.rich_text).trim()
}

async function readTripExtras(client, tripPageId, warnings) {
  const extras = { tips: [], checklist: [], bookings: [], budget: [] }
  let blocks = []
  try {
    blocks = await client.children(tripPageId)
  } catch {
    return extras
  }
  let section = ''
  let group = ''
  for (const block of blocks) {
    if (block.type === 'heading_1' || block.type === 'heading_2') {
      section = blockText(block)
      group = ''
      continue
    }
    if (block.type === 'heading_3') {
      group = blockText(block)
      continue
    }
    if (!section) continue
    if (section.includes('贴士') || section.includes('TIPS')) {
      if (block.type === 'toggle') {
        const q = blockText(block)
        let a = ''
        try {
          const children = await client.children(block.id)
          a = children.map(blockText).filter(Boolean).join(' ')
        } catch { /* 忽略 */ }
        if (q) extras.tips.push({ q, a })
      } else if (block.type === 'bulleted_list_item' || block.type === 'numbered_list_item') {
        const text = blockText(block)
        const [q, ...rest] = text.split(/[：:]/u)
        if (q) extras.tips.push({ q: q.trim(), a: rest.join('：').trim() })
      }
    } else if (section.includes('清单') || section.includes('打包')) {
      if (block.type === 'to_do') {
        const text = blockText(block)
        if (text) extras.checklist.push({ text, group: group || '其他' })
      }
    } else if (section.includes('预订') || section.includes('交通')) {
      if (block.type === 'bulleted_list_item' || block.type === 'numbered_list_item') {
        const parts = blockText(block).split('|').map(part => part.trim())
        if (parts[0]) {
          const title = parts[0]
          const kind = /航班|机票|飞机/u.test(title) ? 'flight' : /动车|高铁|列车|火车/u.test(title) ? 'train' : 'hotel'
          extras.bookings.push({ kind, title, meta: parts[1] || '', note: parts[2] || '', code: parts[1] || '' })
        }
      }
    } else if (section.includes('花费') || section.includes('预算')) {
      if (block.type === 'bulleted_list_item' || block.type === 'numbered_list_item') {
        const parts = blockText(block).split('|').map(part => part.trim())
        const amount = Number(String(parts[1] || '').replace(/[^\d.]/gu, ''))
        if (parts[0] && Number.isFinite(amount)) {
          extras.budget.push({ label: parts[0], amount, note: parts[2] || '' })
        }
      }
    }
  }
  if (!extras.tips.length && !extras.checklist.length && !extras.bookings.length && !extras.budget.length) {
    warnings.push('行程页面正文里没有识别到「贴士 / 打包清单 / 预订 / 花费」，备忘页会留空')
  }
  return extras
}

/* ---------------- 图片 ---------------- */

const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }

let pythonCache
async function findPython() {
  if (pythonCache !== undefined) return pythonCache
  const candidates = [
    process.env.PYTHON,
    path.join(process.env.USERPROFILE || '', '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
    'C:\\Python312\\python.exe',
    'C:\\Python311\\python.exe',
    'python3',
    'python',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      const { stdout } = await execFileAsync(candidate, ['--version'], { timeout: 5000, windowsHide: true })
      if (/Python 3/u.test(stdout)) { pythonCache = candidate; return candidate }
    } catch { /* 试下一个 */ }
  }
  pythonCache = null
  return null
}

let resizeScriptCache
async function resizeScript() {
  if (resizeScriptCache !== undefined) return resizeScriptCache
  const candidates = [
    process.env.TRAVEL_RESIZE_SCRIPT,
    path.join(import.meta.dirname, '..', 'resize.py'),
    path.join(import.meta.dirname, '..', 'tools', 'resize.py'),
    path.join(process.cwd(), 'tools', 'resize.py'),
    path.join(process.cwd(), 'tools', 'travel', 'resize.py'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      resizeScriptCache = candidate
      return candidate
    } catch { /* 试下一个 */ }
  }
  resizeScriptCache = null
  return null
}

async function resizeImage(source, target) {
  const python = await findPython()
  if (!python) return false
  const script = await resizeScript()
  if (!script) return false
  try {
    await execFileAsync(python, [script, source, target, '1400', '80'], { timeout: 30000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

async function downloadImage(url, { imagesDir, key, warnings }) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'TravelJournalBuilder/1.0' },
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error(`图片 HTTP ${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > 15 * 1024 * 1024) throw new Error('图片超过 15MB')
  const type = (response.headers.get('content-type') || '').split(';')[0].trim()
  const ext = IMAGE_EXT[type] || 'jpg'
  const hash = crypto.createHash('sha1').update(`${key}:`).update(buffer).digest('hex').slice(0, 16)
  const dir = path.join(imagesDir, 'n')
  await fs.mkdir(dir, { recursive: true })
  const raw = path.join(dir, `${hash}.${ext}`)
  await fs.writeFile(raw, buffer)
  const target = path.join(dir, `${hash}.jpg`)
  const ok = await resizeImage(raw, target)
  if (ok) {
    if (raw !== target) await fs.rm(raw, { force: true })
    return `assets/img/n/${hash}.jpg`
  }
  return `assets/img/n/${hash}.${ext}`
}

async function attachFiles(bundle, { imagesDir, log, warnings }) {
  const cache = new Map()
  async function resolve(file, key) {
    if (!file?.url) return ''
    if (cache.has(file.url)) return cache.get(file.url)
    try {
      const relative = await downloadImage(file.url, { imagesDir, key, warnings })
      cache.set(file.url, relative)
      return relative
    } catch (error) {
      warnings.push(`图片下载失败（${file.name || key}）：${error.message}`)
      return ''
    }
  }
  bundle.trip.coverPath = bundle.trip.cover ? await resolve(bundle.trip.cover, `${bundle.trip.id}-cover`) : ''
  for (const day of bundle.days) {
    day.coverPath = day.cover ? await resolve(day.cover, `${day.id}-cover`) : ''
  }
  for (const spot of bundle.spots) {
    spot.photoPath = spot.photo ? await resolve(spot.photo, `${spot.id}-photo`) : ''
  }
  for (const entry of bundle.journal) {
    entry.photoPath = entry.photo ? await resolve(entry.photo, `${entry.id}-photo`) : ''
  }
  log(`图片处理完成（${cache.size} 张）`)
}

/* ---------------- 坐标 ---------------- */

function parseCoordText(text) {
  if (!text) return null
  const numbers = String(text).match(/-?\d+(?:\.\d+)?/gu)
  if (!numbers || numbers.length < 2) return null
  let lat = Number(numbers[0])
  let lng = Number(numbers[1])
  if (Math.abs(lat) > 54 && Math.abs(lng) <= 54) [lat, lng] = [lng, lat]
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return { lat, lng }
}

async function resolveCoordinates(bundle, { amapKey, amapBaseUrl, log, warnings }) {
  let geocoded = 0
  let failed = 0
  for (const spot of bundle.spots) {
    const parsed = parseCoordText(spot.coordText)
    if (parsed) { spot.lat = parsed.lat; spot.lng = parsed.lng; continue }
    if (!amapKey) {
      warnings.push(`「${spot.name}」没有坐标，且没有配置高德 Key，地图上会跳过`)
      continue
    }
    const day = bundle.days.find(item => item.id === spot.dayId)
    const address = spot.address || `${day?.city || ''}${spot.name}`
    try {
      const result = await geocode({ key: amapKey, baseUrl: amapBaseUrl, address, city: day?.city || '' })
      if (result) {
        spot.lat = result.lat
        spot.lng = result.lng
        spot.geocoded = result.formatted
        geocoded++
      } else {
        failed++
        warnings.push(`高德没有找到「${address}」的坐标`)
      }
    } catch (error) {
      failed++
      warnings.push(`高德地理编码失败（${spot.name}）：${error.message}`)
    }
    await sleep(320)
  }
  if (geocoded || failed) log(`地理编码：成功 ${geocoded} 个，失败 ${failed} 个`)
}

/* ---------------- 构造 data.js ---------------- */

function defaultCoverSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900">
<defs>
<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3dcbd"/><stop offset=".55" stop-color="#e6b58f"/><stop offset="1" stop-color="#c98a70"/></linearGradient>
<linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8aa8a2"/><stop offset="1" stop-color="#4e6b6a"/></linearGradient>
</defs>
<rect width="1600" height="900" fill="url(#s)"/>
<circle cx="1160" cy="260" r="70" fill="#fff4de" opacity=".9"/>
<path d="M0 520c120-30 210-110 330-96 96 12 160-60 260-44 100 16 170 70 270 60 110-12 190-60 300-40 100 18 160 50 240 42 60-6 130 10 200 6v120H0Z" fill="#a98e78" opacity=".75"/>
<path d="M0 590c140-20 240-70 380-58 120 10 200-40 330-28 120 12 200 48 330 38 110-8 190-30 300-18 90 10 150 22 260 16v200H0Z" fill="#6f7d72" opacity=".9"/>
<rect y="660" width="1600" height="240" fill="url(#w)"/>
<path d="M0 660h1600v18H0Z" fill="#f7dfc2" opacity=".35"/>
<g fill="#ffe9c8" opacity=".2"><rect x="980" y="700" width="300" height="8" rx="4"/><rect x="1040" y="742" width="180" height="6" rx="3"/><rect x="930" y="790" width="400" height="10" rx="5"/></g>
</svg>`
}

function buildData(bundle, extras, warnings, settings = {}) {
  const publishPrivate = settings.publishPrivate === true
  const { trip, days } = bundle
  const groups = new Map()
  for (const spot of bundle.spots) {
    if (!groups.has(spot.dayId)) groups.set(spot.dayId, [])
    groups.get(spot.dayId).push(spot)
  }

  const cities = [...new Set(days.map(day => day.city).filter(Boolean))]
  const start = trip.start || days[0]?.date || ''
  const end = trip.end || days[days.length - 1]?.date || ''
  const year = start ? start.slice(0, 4) : String(new Date().getFullYear())

  let distance = trip.distance
  if (!distance) {
    let total = 0
    for (const day of days) {
      const list = (groups.get(day.id) || []).filter(spot => spot.lat != null)
      for (let i = 1; i < list.length; i++) total += haversine(list[i - 1], list[i])
    }
    distance = Math.round(total / 10) * 10
  }

  const budgetTotal = extras.budget.reduce((sum, item) => sum + Number(item.amount || 0), 0)
  const perPerson = trip.perPerson || (publishPrivate ? budgetTotal : 0) || 0

  const cover = trip.coverPath || days.find(day => day.coverPath)?.coverPath || bundle.journal.find(entry => entry.photoPath)?.photoPath || bundle.spots.find(spot => spot.photoPath)?.photoPath || 'assets/img/cover-default.svg'

  const dayObjects = days.map((day, index) => {
    const spots = groups.get(day.id) || []
    return {
      id: day.id,
      date: day.date,
      city: day.city,
      area: day.area,
      title: day.title || day.name,
      weather: day.weather,
      photo: day.coverPath || '',
      photoAlt: `${day.city} ${day.area}`.trim(),
      summary: day.summary || '',
      budget: day.budget || '',
      spots: spots.map(spot => {
        const out = {
          id: spot.id,
          time: spot.time,
          name: spot.name,
          type: spot.type,
          note: spot.note,
          desc: spot.desc,
          tips: spot.tips,
          stay: spot.stay,
        }
        if (spot.lat != null) { out.lat = spot.lat; out.lng = spot.lng }
        if (spot.photoPath) out.photo = spot.photoPath
        return out
      }),
    }
  })

  const journal = bundle.journal.map(entry => ({
    date: entry.date,
    day: '',
    title: entry.title,
    photo: entry.photoPath || '',
    photoAlt: entry.title,
    text: entry.text,
    tags: entry.tags,
  })).filter(entry => entry.text.length || entry.photo)

  const photos = []
  const seen = new Set()
  const pushPhoto = (src, alt) => {
    if (!src || seen.has(src) || photos.length >= 12) return
    seen.add(src)
    photos.push({ src, alt })
  }
  for (const entry of journal) pushPhoto(entry.photo, entry.title)
  for (const day of dayObjects) pushPhoto(day.photo, `${day.city} ${day.area}`)
  for (const spot of bundle.spots) pushPhoto(spot.photoPath, spot.name)

  const checklist = extras.checklist.map((item, index) => ({
    id: `c${index + 1}`,
    text: item.text,
    group: item.group || '其他',
  }))

  const stats = [
    { value: String(days.length), label: '天' },
    { value: String(cities.length || 1), label: '座城' },
    { value: String(distance || 0), label: '公里' },
    { value: perPerson ? Number(perPerson).toLocaleString('zh-CN') : '—', label: perPerson ? '人均 ¥' : '人均' },
  ]

  return {
    meta: {
      kicker: `TRAVEL LOG · ${year}`,
      title: trip.title || '旅行日志',
      subtitle: trip.subtitle || '',
      dates: formatDateRange(start, end),
      status: trip.status || '计划中',
      cover,
      coverAlt: trip.title || '',
      region: 'china',
      intro: trip.intro || '',
      stats,
      source: 'notion',
    },
    days: dayObjects,
    journal,
    bookings: publishPrivate ? extras.bookings : [],
    checklist,
    tips: extras.tips,
    budget: publishPrivate ? extras.budget : [],
    photos,
    credits: {
      note: '由 Notion 生成 · 照片来自你的 Notion 相册',
      photographers: '',
    },
  }
}

/* ---------------- 生成静态站 ---------------- */

const TEMPLATE_FILES = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  'suggest/index.html',
  'admin/index.html',
  'assets/css/app.css',
  'assets/js/app.js',
  'assets/img/icon-180.png',
  'assets/img/icon-192.png',
  'assets/img/icon-512.png',
  'assets/img/favicon.png',
]

async function copyTemplate(templateDir, distDir) {
  for (const relative of TEMPLATE_FILES) {
    const source = path.join(templateDir, relative)
    const target = path.join(distDir, relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(source, target)
  }
  await fs.cp(path.join(templateDir, 'assets', 'vendor'), path.join(distDir, 'assets', 'vendor'), { recursive: true })
  const imagesDir = path.join(path.dirname(distDir), 'images')
  try { await fs.cp(imagesDir, path.join(distDir, 'assets', 'img'), { recursive: true }) } catch { /* 还没有照片 */ }
}

async function buildSite({ data, settings, distDir, log }) {
  await fs.rm(distDir, { recursive: true, force: true })
  await fs.mkdir(distDir, { recursive: true })
  await copyTemplate(settings.templateDir, distDir)

  const buildId = crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex').slice(0, 10)
  let html = await fs.readFile(path.join(distDir, 'index.html'), 'utf8')
  let basePath = '/'
  try {
    basePath = `${new URL(settings.publicUrl).pathname.replace(/\/+$/u, '')}/`
  } catch { /* publicUrl 不是合法 URL */ }
  html = html.replace('<head>', `<head>\n  <base href="${basePath}">`)
  html = html
    .replaceAll('assets/css/app.css', `assets/css/app.css?v=${buildId}`)
    .replaceAll('assets/js/app.js', `assets/js/app.js?v=${buildId}`)
    .replaceAll('assets/js/data.js', `assets/js/data.js?v=${buildId}`)
    .replaceAll('assets/img/hero.jpg', data.meta.cover)
  html = html.replace(/<title>[^<]*<\/title>/u, `<title>${escapeHtml(data.meta.title)} · 旅行日志</title>`)
  html = html.replace(/<meta name="description"[^>]*>/u, `<meta name="description" content="${escapeHtml(data.meta.subtitle || data.meta.title)}">`)
  await fs.writeFile(path.join(distDir, 'index.html'), html, 'utf8')

  const appPath = basePath.replace(/\/+$/u, '') || '/'
  const manifest = {
    name: `${data.meta.title} · ${data.meta.subtitle}`.trim(),
    short_name: data.meta.title,
    description: data.meta.subtitle,
    lang: 'zh-CN',
    start_url: appPath,
    scope: appPath,
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#f6f1e8',
    theme_color: '#f6f1e8',
    icons: [
      { src: 'assets/img/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'assets/img/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  }
  await fs.writeFile(path.join(distDir, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2), 'utf8')

  if (!data.meta.cover || data.meta.cover.includes('cover-default')) {
    await fs.writeFile(path.join(distDir, 'assets', 'img', 'cover-default.svg'), defaultCoverSvg(), 'utf8')
  }

  const js = `/* 由 Notion 生成 · build ${buildId} */\nwindow.TRIP = ${JSON.stringify(data, null, 2)};\n`
  await fs.writeFile(path.join(distDir, 'assets', 'js', 'data.js'), js, 'utf8')

  await fs.writeFile(path.join(distDir, 'build.json'), JSON.stringify({
    buildId,
    title: data.meta.title,
    subtitle: data.meta.subtitle,
    days: data.days.length,
    spots: data.days.reduce((sum, day) => sum + day.spots.length, 0),
    journal: data.journal.length,
    photos: data.photos.length,
  }, null, 2), 'utf8')

  log(`静态页已生成：${data.days.length} 天 / ${data.days.reduce((sum, day) => sum + day.spots.length, 0)} 个地点 / ${data.photos.length} 张照片`)
  return buildId
}

function escapeHtml(value) {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/* ---------------- 发布 ---------------- */

async function git(repoPath, args, { timeout = 120000, proxy = '' } = {}) {
  const options = ['-c', 'http.sslBackend=openssl']
  if (proxy) options.push('-c', `http.proxy=${proxy}`)
  return execFileAsync('git', ['-C', repoPath, ...options, ...args], {
    timeout,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 8 * 1024 * 1024,
  })
}

async function hashDir(dir) {
  const files = []
  async function walk(current, prefix = '') {
    const entries = await fs.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path.join(current, entry.name), relative)
      else files.push(relative)
    }
  }
  await walk(dir)
  files.sort()
  const hash = crypto.createHash('sha1')
  for (const relative of files) {
    hash.update(relative)
    hash.update(await fs.readFile(path.join(dir, relative)))
  }
  return hash.digest('hex')
}

async function coordsSummary(distDir, data) {
  let trip = data
  if (!trip) {
    try {
      const raw = await fs.readFile(path.join(distDir, 'assets/js/data.js'), 'utf8')
      trip = JSON.parse(raw.match(/window\.TRIP = ([\s\S]*);/u)[1])
    } catch {
      return null
    }
  }
  const spots = (trip?.days || []).flatMap(day => day.spots || [])
  return {
    total: spots.length,
    withCoords: spots.filter(spot => typeof spot.lat === 'number' && typeof spot.lng === 'number').length,
  }
}

export async function publish({ distDir, settings, dataDir, log, data }) {
  const target = path.join(settings.repoPath, ...settings.sitePath.split('/'))
  const coords = await coordsSummary(distDir, data)
  if (coords && coords.total > 0 && coords.withCoords === 0) {
    throw new Error(`地理编码全部失败（${coords.total} 个地点都没有坐标），已阻止发布。请检查高德 Key / IP 白名单 / 额度，或在 Notion 里填「坐标」。`)
  }
  const distHash = await hashDir(distDir)
  let targetHash = ''
  if (await exists(target)) {
    try { targetHash = await hashDir(target) } catch { targetHash = '' }
  }
  if (distHash && distHash === targetHash) {
    log('站点内容没有变化，跳过备份与提交')
    return { ok: true, pushed: false, commit: '', message: '站点内容没有变化，不需要发布' }
  }
  const backup = path.join(dataDir, 'backups', `travel-${new Date().toISOString().replace(/[:.]/gu, '-')}`)
  if (await exists(target)) {
    await fs.mkdir(backup, { recursive: true })
    await fs.cp(target, backup, { recursive: true })
    log(`已备份上一版到 ${backup}`)
  }
  await fs.rm(target, { recursive: true, force: true })
  await fs.mkdir(target, { recursive: true })
  await fs.cp(distDir, target, { recursive: true })
  log(`已复制到 ${target}`)

  const gitDir = path.join(settings.repoPath, '.git')
  if (!(await exists(gitDir))) {
    return { ok: true, pushed: false, commit: '', message: '不是 git 仓库，只复制了文件' }
  }

  await git(settings.repoPath, ['add', '--', settings.sitePath])
  const { stdout: statusOut } = await git(settings.repoPath, ['status', '--porcelain', '--', settings.sitePath])
  let commit = ''
  if (statusOut.trim()) {
    let title = data?.meta?.title || ''
    if (!title) {
      try {
        const build = JSON.parse(await fs.readFile(path.join(distDir, 'build.json'), 'utf8'))
        title = build.title || ''
      } catch { /* 忽略 */ }
    }
    const message = `travel: sync "${title || 'trip'}" ${new Date().toISOString().slice(0, 10)}`
    await git(settings.repoPath, ['commit', '--only', '-m', message, '--', settings.sitePath])
    const { stdout } = await git(settings.repoPath, ['rev-parse', '--short', 'HEAD'])
    commit = stdout.trim()
    log(`已提交 ${commit}（只包含 ${settings.sitePath}）`)
  } else {
    log('站点内容没有变化，跳过提交')
  }

  if (!settings.autoPush) {
    return { ok: true, pushed: false, commit, message: '已生成并提交到本地，未推送（autoPush 关闭）' }
  }

  let lastError = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await git(settings.repoPath, ['push', settings.gitRemote, settings.gitBranch], { timeout: 120000, proxy: settings.gitProxy })
      log(`已推送到 ${settings.gitRemote}/${settings.gitBranch}，Vercel 会自动构建`)
      return { ok: true, pushed: true, commit, message: '已推送，等待 Vercel 构建（约 3-5 分钟）' }
    } catch (error) {
      lastError = error
      log(`推送失败（第 ${attempt}/3 次）：${String(error.stderr || error.message || '').split('\n').filter(Boolean).slice(-1)[0] || '未知错误'}`)
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 3000 * attempt))
    }
  }
  const detail = String(lastError?.stderr || lastError?.stdout || lastError?.message || '').split('\n').filter(Boolean).slice(-4).join(' / ')
  return { ok: false, pushed: false, commit, message: `已提交到本地，但推送失败：${detail}` }
}

async function exists(target) {
  try { await fs.access(target); return true } catch { return false }
}

/* ---------------- 主流程 ---------------- */

export async function runSync({ settings, dataDir, log, phase = () => {} }) {
  const warnings = []
  phase('读取 Notion 数据')
  const client = new Notion({ token: settings.notionToken, baseUrl: settings.notionBaseUrl })
  const tripPage = await readTripPage(client, settings, settings.tripPageId)
  const trip = {
    id: tripPage.id,
    title: pageTitle(tripPage),
    subtitle: readRich(tripPage, '副标题'),
    start: toIsoDate(readDate(tripPage, '开始日期')),
    end: toIsoDate(readDate(tripPage, '结束日期')),
    status: readSelect(tripPage, '状态') || '计划中',
    intro: readRich(tripPage, '简介'),
    cover: readFiles(tripPage, '封面')[0] || null,
    distance: readNumber(tripPage, '里程'),
    perPerson: readNumber(tripPage, '人均'),
  }
  log(`读取行程：${trip.title || '(未命名)'}`)

  phase('整理每日与地点')
  const days = await readDays(client, settings, tripPage.id, warnings)
  const spotsByDay = await readStops(client, settings, days, warnings)
  const spots = days.flatMap(day => spotsByDay.get(day.id) || [])
  const journal = await readJournal(client, settings, tripPage.id, warnings)
  const extras = await readTripExtras(client, tripPage.id, warnings)

  const bundle = { trip, days, spots, journal }
  const distDir = path.join(dataDir, 'site')

  phase('下载照片')
  const imagesDir = path.join(dataDir, 'images')
  await fs.mkdir(path.join(imagesDir, 'n'), { recursive: true })
  await attachFiles(bundle, { imagesDir, log, warnings })

  phase('解析坐标')
  await resolveCoordinates(bundle, {
    amapKey: settings.amapKey,
    amapBaseUrl: settings.amapBaseUrl,
    log,
    warnings,
  })

  phase('生成页面')
  const data = buildData(bundle, extras, warnings, settings)
  const buildId = await buildSite({ data, settings, distDir, log })

  const missingCoords = bundle.spots.filter(spot => spot.lat == null).length
  if (missingCoords) warnings.push(`${missingCoords} 个地点没有坐标（地图上不显示）`)

  return {
    data,
    buildId,
    distDir,
    tripPageId: tripPage.id,
    warnings: [...new Set(warnings)],
    stats: {
      days: data.days.length,
      spots: data.days.reduce((sum, day) => sum + day.spots.length, 0),
      journal: data.journal.length,
      photos: data.photos.length,
      geocoded: bundle.spots.filter(spot => spot.geocoded).length,
      missingCoords,
    },
  }
}

export async function runPublish({ settings, dataDir, data, log }) {
  const distDir = path.join(dataDir, 'site')
  await fs.access(path.join(distDir, 'index.html'))
  return publish({ distDir, settings, dataDir, log, data })
}
