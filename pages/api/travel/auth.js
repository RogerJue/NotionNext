import {
  getEditConfig,
  clientIp,
  rateLimit,
  safeEqual,
  sendJson,
  createEditToken,
  editCookieHeader
} from '@/lib/travel-edit'

export const config = {
  api: { bodyParser: { sizeLimit: '4kb' } }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '只支持 POST' })

  const editConfig = getEditConfig()
  if (!editConfig) return sendJson(res, 503, { ok: false, error: '发起人还没有配置访客提交' })
  if (!editConfig.password) return sendJson(res, 503, { ok: false, error: '发起人还没有设置编辑密码' })

  const body = req.body || {}

  if (body.logout) {
    res.setHeader('Set-Cookie', editCookieHeader('', false))
    return sendJson(res, 200, { ok: true, loggedOut: true })
  }

  const ip = clientIp(req)
  if (!rateLimit(`auth:${ip}`, 10, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: '试太多次了，过十分钟再试' })
  }

  if (!safeEqual(body.password, editConfig.password)) {
    return sendJson(res, 401, { ok: false, error: '编辑密码不对' })
  }

  const remember = body.remember !== false
  if (remember) {
    res.setHeader('Set-Cookie', editCookieHeader(createEditToken(editConfig.password), true))
  } else {
    res.setHeader('Set-Cookie', editCookieHeader('', false))
  }
  return sendJson(res, 200, { ok: true, remembered: remember })
}
