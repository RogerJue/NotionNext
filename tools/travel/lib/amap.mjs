/* 高德开放平台（Web 服务）地理编码
   - 返回的坐标是 GCJ-02，这里统一转成 WGS-84 存进 data.js
   - 前端对国内坐标会再做一次 WGS-84 → GCJ-02，正好抵消 */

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

export function wgs84ToGcj02(lat, lng) {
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

export function gcj02ToWgs84(lat, lng) {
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

export class AmapError extends Error {
  constructor(message, info = '') {
    super(message)
    this.name = 'AmapError'
    this.info = info
  }
}

export async function geocode({ key, baseUrl = 'https://restapi.amap.com', address, city = '' }) {
  if (!key) throw new AmapError('没有配置高德 Web 服务 Key')
  if (!address) return null
  const query = new URLSearchParams({ key, address, output: 'JSON' })
  if (city) query.set('city', city)
  const url = `${baseUrl.replace(/\/+$/u, '')}/v3/geocode/geo?${query}`

  let lastError = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw new AmapError(`高德接口 HTTP ${response.status}`)
      const data = await response.json()
      if (data.status !== '1') throw new AmapError(`高德返回错误：${data.info || '未知错误'}`, data.info)
      const first = data.geocodes?.[0]
      if (!first?.location) return null
      const [lngText, latText] = String(first.location).split(',')
      const gcjLat = Number(latText)
      const gcjLng = Number(lngText)
      if (!Number.isFinite(gcjLat) || !Number.isFinite(gcjLng)) return null
      const [lat, lng] = gcj02ToWgs84(gcjLat, gcjLng)
      return {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        formatted: first.formatted_address || address,
        level: first.level || '',
      }
    } catch (error) {
      lastError = error
      // 高德偶发限流/网络抖动，重试两次再放弃
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)))
    }
  }
  throw lastError
}

export function haversine(a, b) {
  if (!a || !b) return 0
  const R = 6371
  const dLat = (b.lat - a.lat) * PI / 180
  const dLng = (b.lng - a.lng) * PI / 180
  const lat1 = a.lat * PI / 180
  const lat2 = b.lat * PI / 180
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}
