import {
  getAdminConfig,
  clientIp,
  rateLimit,
  safeEqual,
  sendJson
} from '@/lib/travel-edit'

export const config = {
  api: { bodyParser: { sizeLimit: '4kb' } }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '只支持 POST' })

  const admin = getAdminConfig()
  if (!admin) return sendJson(res, 503, { ok: false, error: '还没有配置 TRAVEL_ADMIN_CONFIG' })
  if (!admin.githubToken) return sendJson(res, 503, { ok: false, error: 'TRAVEL_ADMIN_CONFIG 里缺少 githubToken' })

  const ip = clientIp(req)
  if (!rateLimit(`admin-trigger:${ip}`, 6, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: '触发太频繁了，过十分钟再试' })
  }

  if (!safeEqual(req.body?.password, admin.password)) {
    return sendJson(res, 401, { ok: false, error: '管理密码不对' })
  }

  const repo = admin.repo || 'RogerJue/NotionNext'
  const workflow = admin.workflow || 'travel-sync.yml'
  const ref = admin.ref || 'main'

  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.githubToken}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'travel-admin'
        },
        body: JSON.stringify({ ref }),
        signal: AbortSignal.timeout(15000)
      }
    )

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      console.error('[travel-admin] dispatch failed:', response.status, detail.slice(0, 200))
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        return sendJson(res, 502, {
          ok: false,
          error: 'GitHub Token 无效、过期或没有 Actions 权限（需要 fine-grained 的 Actions: Read and write）'
        })
      }
      return sendJson(res, 502, { ok: false, error: `GitHub 返回 ${response.status}，稍后再试` })
    }

    return sendJson(res, 200, {
      ok: true,
      message: '已触发。GitHub 构建约 1–3 分钟，Vercel 再 3–7 分钟。',
      runUrl: `https://github.com/${repo}/actions/workflows/${workflow}`
    })
  } catch (error) {
    console.error('[travel-admin] trigger failed:', error.message)
    return sendJson(res, 502, { ok: false, error: '连不上 GitHub，稍后再试' })
  }
}
