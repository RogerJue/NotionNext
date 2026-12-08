import { getEditConfig, notionRequest, editAuthorized, sendJson } from '@/lib/travel-edit'

function plain(rich) {
  if (!Array.isArray(rich)) return ''
  return rich.map(item => item?.plain_text ?? item?.text?.content ?? '').join('').trim()
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: '只支持 GET' })

  const config = getEditConfig()
  if (!config) return sendJson(res, 503, { ok: false, error: '发起人还没有配置访客提交（TRAVEL_EDIT_CONFIG）' })
  if (!config.password) return sendJson(res, 503, { ok: false, error: '发起人还没有设置编辑密码' })

  const password = req.headers['x-travel-password']
  if (!editAuthorized(req, config, password)) {
    return sendJson(res, 401, { ok: false, error: '编辑密码不对' })
  }

  try {
    const body = { page_size: 100 }
    if (config.tripPageId) {
      body.filter = { property: '所属旅行', relation: { contains: config.tripPageId } }
    }

    let data
    try {
      data = await notionRequest(config, `/databases/${config.dayDbId}/query`, {
        method: 'POST',
        body: { ...body, sorts: [{ property: '日期', direction: 'ascending' }] }
      })
    } catch {
      data = await notionRequest(config, `/databases/${config.dayDbId}/query`, { method: 'POST', body })
    }

    const days = (data.results || [])
      .filter(page => {
        const status = page.properties?.['状态']?.select?.name
        return status !== '待审核' && status !== '已拒绝'
      })
      .map(page => ({
        id: page.id,
        date: page.properties?.['日期']?.date?.start || '',
        city: plain(page.properties?.['城市']?.rich_text),
        title: plain(page.properties?.['标题']?.rich_text) || plain(page.properties?.['名称']?.title)
      }))
      .filter(day => day.id && day.date)
      .sort((a, b) => a.date.localeCompare(b.date))

    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json({ ok: true, days })
  } catch (error) {
    console.error('[travel-edit] days failed:', error.status || '', error.message)
    return sendJson(res, 502, { ok: false, error: '日期暂时读不到，稍后再试' })
  }
}
