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

export function sendJson(res, status, data) {
  res.status(status).setHeader('Cache-Control', 'no-store')
  res.json(data)
}
