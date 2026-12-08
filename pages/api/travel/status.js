import {
  getAdminConfig,
  clientIp,
  rateLimit,
  safeEqual,
  sendJson
} from '@/lib/travel-edit'

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: '只支持 GET' })

  const admin = getAdminConfig()
  if (!admin) return sendJson(res, 503, { ok: false, error: '还没有配置 TRAVEL_ADMIN_CONFIG' })
  if (!admin.githubToken) return sendJson(res, 503, { ok: false, error: '缺少 githubToken' })

  const ip = clientIp(req)
  if (!rateLimit(`admin-status:${ip}`, 60, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: '查询太频繁' })
  }

  if (!safeEqual(req.headers['x-admin-password'], admin.password)) {
    return sendJson(res, 401, { ok: false, error: '管理密码不对' })
  }

  const repo = admin.repo || 'RogerJue/NotionNext'
  const workflow = admin.workflow || 'travel-sync.yml'
  const ref = admin.ref || 'main'

  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?per_page=1&branch=${encodeURIComponent(ref)}`,
      {
        headers: {
          Authorization: `Bearer ${admin.githubToken}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'travel-admin'
        },
        signal: AbortSignal.timeout(15000)
      }
    )

    if (!response.ok) {
      return sendJson(res, 502, { ok: false, error: `GitHub 返回 ${response.status}` })
    }

    const data = await response.json()
    const run = data.workflow_runs?.[0]
    if (!run) return sendJson(res, 200, { ok: true, run: null })

    return sendJson(res, 200, {
      ok: true,
      run: {
        id: run.id,
        status: run.status,
        conclusion: run.conclusion,
        event: run.event,
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        url: run.html_url
      }
    })
  } catch (error) {
    console.error('[travel-admin] status failed:', error.message)
    return sendJson(res, 502, { ok: false, error: '连不上 GitHub' })
  }
}
