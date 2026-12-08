import crypto from 'node:crypto'

const NOTION_VERSION = '2022-06-28'

/**
 * 访客提交地点用的配置，放在 Vercel 环境变量 TRAVEL_EDIT_CONFIG 里：
 * {
 *   "notionToken": "ntn_...",
 *   "tripDbId": "...",
 *   "dayDbId": "...",
 *   "stopDbId": "...",
 *   "tripPageId": "...",
 *   "password": "给朋友的编辑密码"
 * }
 */
export function getEditConfig() {
  const raw = process.env.TRAVEL_EDIT_CONFIG
  if (!raw) return null
  try {
    const config = JSON.parse(raw)
    if (!config.notionToken || !config.dayDbId || !config.stopDbId) return null
    return config
  } catch {
    return null
  }
}

/**
 * 手机触发发布用的配置，放在 Vercel 环境变量 TRAVEL_ADMIN_CONFIG 里：
 * {
 *   "password": "管理密码",
 *   "githubToken": "fine-grained PAT（Actions: Read and write）",
 *   "repo": "RogerJue/NotionNext",
 *   "workflow": "travel-sync.yml",
 *   "ref": "main"
 * }
 */
export function getAdminConfig() {
  const raw = process.env.TRAVEL_ADMIN_CONFIG
  if (!raw) return null
  try {
    const config = JSON.parse(raw)
    if (!config.password) return null
    return config
  } catch {
    return null
  }
}

export async function notionRequest(config, pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`https://api.notion.com/v1${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.notionToken}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  })
  const text = await response.text()
  let data = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = {} }
  if (!response.ok) {
    const error = new Error(`Notion ${response.status}`)
    error.status = response.status
    error.detail = data?.message || ''
    throw error
  }
  return data
}

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for']
  const first = Array.isArray(forwarded) ? forwarded[0] : String(forwarded || '')
  return (first.split(',')[0] || req.socket?.remoteAddress || 'unknown').trim()
}

const buckets = new Map()

export function rateLimit(key, limit, windowMs) {
  const now = Date.now()
  const entry = buckets.get(key)
  if (!entry || now > entry.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }
  entry.count += 1
  return entry.count <= limit
}

export function safeEqual(input, expected) {
  const a = crypto.createHash('sha256').update(String(input || '')).digest()
  const b = crypto.createHash('sha256').update(String(expected || '')).digest()
  return crypto.timingSafeEqual(a, b)
}

export const EDIT_COOKIE = 'travel_edit'
const EDIT_COOKIE_DAYS = 7

export function createEditToken(password, days = EDIT_COOKIE_DAYS) {
  const expires = Date.now() + days * 86400000
  const signature = crypto.createHmac('sha256', password).update(String(expires)).digest('hex')
  return `${expires}.${signature}`
}

export function verifyEditToken(token, password) {
  const [expires, signature] = String(token || '').split('.')
  if (!expires || !signature || !Number.isFinite(Number(expires))) return false
  if (Number(expires) < Date.now()) return false
  const expected = crypto.createHmac('sha256', password).update(expires).digest('hex')
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function readCookie(req, name) {
  const raw = String(req.headers?.cookie || '')
  for (const part of raw.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim())
      } catch {
        return ''
      }
    }
  }
  return ''
}

export function editAuthorized(req, config, headerPassword) {
  if (headerPassword && safeEqual(headerPassword, config.password)) return true
  return verifyEditToken(readCookie(req, EDIT_COOKIE), config.password)
}

export function editCookieHeader(token, remember = true) {
  if (!remember || !token) {
    return `${EDIT_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
  }
  return `${EDIT_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${EDIT_COOKIE_DAYS * 86400}`
}

export function sendJson(res, status, data) {
  res.status(status).setHeader('Cache-Control', 'no-store')
  res.json(data)
}

/* ---------- 地图链接解析（访客粘贴高德/Google/Apple 链接） ---------- */

const PI = Math.PI
const A = 6378245.0
const EE = 0.00669342162296594323

function outOfChina(lat, lng) {
  return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55)
}

function transformLat(x, y) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3
  r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3
  r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3
  return r
}

function transformLng(x, y) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3
  r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3
  r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3
  return r
}

function wgs84ToGcj02(lat, lng) {
  if (outOfChina(lat, lng)) return [lat, lng]
  let dLat = transformLat(lng - 105, lat - 35)
  let dLng = transformLng(lng - 105, lat - 35)
  const radLat = lat / 180 * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI)
  dLng = (dLng * 180) / (A / sqrtMagic * Math.cos(radLat) * PI)
  return [lat + dLat, lng + dLng]
}

function gcj02ToWgs84(lat, lng) {
  if (outOfChina(lat, lng)) return [lat, lng]
  let wLat = lat
  let wLng = lng
  for (let i = 0; i < 4; i++) {
    const [gLat, gLng] = wgs84ToGcj02(wLat, wLng)
    wLat += lat - gLat
    wLng += lng - gLng
  }
  return [wLat, wLng]
}

function pairFromText(value) {
  if (!value) return null
  const match = String(value).match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/u)
  if (!match) return null
  const a = Number(match[1])
  const b = Number(match[2])
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  // 国内坐标一般 lng > 54 且 lat <= 54，自动判断顺序
  if (Math.abs(a) > 54 && Math.abs(b) <= 54) return { lat: b, lng: a, swapped: true }
  return { lat: a, lng: b, swapped: false }
}

export function parseMapUrl(text) {
  const raw = String(text || '').trim()
  if (!/^https?:\/\//iu.test(raw)) return null
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^www\./iu, '')
  let href = url.href
  try { href = decodeURIComponent(url.href) } catch { /* 保留原始 href */ }
  let lat = NaN
  let lng = NaN

  let match = href.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/u)
  if (match) {
    lat = Number(match[1])
    lng = Number(match[2])
  }
  if (!Number.isFinite(lat)) {
    match = href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/u)
    if (match) {
      lat = Number(match[1])
      lng = Number(match[2])
    }
  }
  if (!Number.isFinite(lat)) {
    const latParam = url.searchParams.get('lat')
    const lngParam = url.searchParams.get('lng')
    if (latParam && lngParam) {
      lat = Number(latParam)
      lng = Number(lngParam)
    }
  }
  if (!Number.isFinite(lat)) {
    for (const key of ['q', 'll', 'query', 'coordinate', 'destination', 'center', 'position', 'location']) {
      const pair = pairFromText(url.searchParams.get(key))
      if (!pair) continue
      lat = pair.lat
      lng = pair.lng
      break
    }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null

  // 高德链接里的坐标是 GCJ-02，转成站点使用的 WGS-84
  const isAmap = host.includes('amap.com')
  if (isAmap) [lat, lng] = gcj02ToWgs84(lat, lng)
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    source: host,
    converted: isAmap,
  }
}