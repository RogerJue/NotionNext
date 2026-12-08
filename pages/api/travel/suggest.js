import {
  getEditConfig,
  notionRequest,
  clientIp,
  rateLimit,
  editAuthorized,
  sendJson,
  parseMapUrl
} from '@/lib/travel-edit'

export const config = {
  api: { bodyParser: { sizeLimit: '8kb' } }
}

const TYPES = ['景点', '吃', '住', '交通', '看', '坐坐', '逛']

function text(value, max) {
  return String(value || '').trim().slice(0, max)
}

function rich(content) {
  return content ? [{ type: 'text', text: { content } }] : []
}

async function findOrCreateDay(editConfig, { date, city, title, submitter }) {
  if (!editConfig.tripPageId) throw new Error('没有配置 tripPageId，无法新增日期')

  const query = {
    page_size: 100,
    filter: { property: '所属旅行', relation: { contains: editConfig.tripPageId } },
  }
  const existing = await notionRequest(editConfig, `/databases/${editConfig.dayDbId}/query`, {
    method: 'POST',
    body: query,
  })
  const same = (existing.results || []).find(page => page.properties?.['日期']?.date?.start === date)
  if (same) return { id: same.id, created: false }

  const page = await notionRequest(editConfig, '/pages', {
    method: 'POST',
    body: {
      parent: { database_id: editConfig.dayDbId },
      properties: {
        名称: { title: rich(`${date} ${city}`.trim()) },
        日期: { date: { start: date } },
        城市: { rich_text: rich(city) },
        标题: { rich_text: rich(title) },
        所属旅行: { relation: [{ id: editConfig.tripPageId }] },
        状态: { select: { name: '待审核' } },
        提交人: { rich_text: rich(submitter) },
        排序: { number: 99 },
      },
    },
  })
  return { id: page.id, created: true }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '只支持 POST' })

  const editConfig = getEditConfig()
  if (!editConfig) return sendJson(res, 503, { ok: false, error: '发起人还没有配置访客提交' })
  if (!editConfig.password) return sendJson(res, 503, { ok: false, error: '发起人还没有设置编辑密码' })

  const ip = clientIp(req)
  if (!rateLimit(`suggest:${ip}`, 10, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: '提交太频繁了，过十分钟再试' })
  }

  const body = req.body || {}
  if (body.website) return sendJson(res, 200, { ok: true }) // 蜜罐：假装成功

  if (!editAuthorized(req, editConfig, body.password)) {
    return sendJson(res, 401, { ok: false, error: '编辑密码不对' })
  }

  const name = text(body.name, 60)
  const time = text(body.time, 12)
  const note = text(body.note, 80)
  const rawAddress = text(body.address, 300)
  const submitter = text(body.submitter, 30)
  const type = TYPES.includes(body.type) ? body.type : '景点'

  const newDay = body.newDay && typeof body.newDay === 'object' ? body.newDay : null
  const newDate = text(newDay?.date, 10)
  const newCity = text(newDay?.city, 20)
  const newTitle = text(newDay?.title, 40)
  const dayId = text(body.dayId, 40)

  if (!name) return sendJson(res, 400, { ok: false, error: '地点名称不能为空' })
  if (!newDate && !/^[0-9a-f-]{32,36}$/i.test(dayId)) {
    return sendJson(res, 400, { ok: false, error: '先选一天，或新增一个日期' })
  }
  if (newDate && !/^\d{4}-\d{2}-\d{2}$/u.test(newDate)) {
    return sendJson(res, 400, { ok: false, error: '新增日期的格式不对' })
  }

  const mapInfo = parseMapUrl(rawAddress)
  const warnings = []
  if (/^https?:\/\//iu.test(rawAddress) && !mapInfo) {
    warnings.push('链接里没找到坐标，发起人需要手动补坐标')
  }

  try {
    let resolvedDayId = dayId
    let createdDay = false

    if (newDate) {
      const day = await findOrCreateDay(editConfig, {
        date: newDate,
        city: newCity,
        title: newTitle,
        submitter,
      })
      resolvedDayId = day.id
      createdDay = day.created
    } else {
      const day = await notionRequest(editConfig, `/pages/${dayId}`)
      if (editConfig.tripPageId) {
        const relations = (day.properties?.['所属旅行']?.relation || []).map(item => item.id)
        if (relations.length && !relations.includes(editConfig.tripPageId)) {
          return sendJson(res, 400, { ok: false, error: '这一天不属于这趟旅行' })
        }
      }
    }

    const properties = {
      名称: { title: rich(name) },
      每日: { relation: [{ id: resolvedDayId }] },
      时间: { rich_text: rich(time) },
      类型: { select: { name: type } },
      一句话: { rich_text: rich(note) },
      地址: { rich_text: rich(rawAddress) },
      状态: { select: { name: '待审核' } },
      提交人: { rich_text: rich(submitter) },
      排序: { number: 999 },
    }
    if (mapInfo) {
      properties['坐标'] = { rich_text: rich(`${mapInfo.lat},${mapInfo.lng}`) }
    }

    const page = await notionRequest(editConfig, '/pages', {
      method: 'POST',
      body: {
        parent: { database_id: editConfig.stopDbId },
        properties,
      },
    })

    return sendJson(res, 200, {
      ok: true,
      id: page.id,
      dayId: resolvedDayId,
      createdDay,
      warning: warnings.join('；'),
    })
  } catch (error) {
    console.error('[travel-edit] suggest failed:', error.status || '', error.message)
    if (error.status === 401 || error.status === 404) {
      return sendJson(res, 502, { ok: false, error: '提交暂时不可用，请联系发起人' })
    }
    if (error.status === 400) {
      return sendJson(res, 502, { ok: false, error: 'Notion 拒绝了这次提交，请联系发起人' })
    }
    return sendJson(res, 502, { ok: false, error: '提交失败，稍后再试' })
  }
}
