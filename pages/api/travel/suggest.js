import {
  getEditConfig,
  notionRequest,
  clientIp,
  rateLimit,
  safeEqual,
  sendJson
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

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '只支持 POST' })

  const editConfig = getEditConfig()
  if (!editConfig) return sendJson(res, 503, { ok: false, error: '主人还没有配置访客提交' })
  if (!editConfig.password) return sendJson(res, 503, { ok: false, error: '主人还没有设置编辑密码' })

  const ip = clientIp(req)
  if (!rateLimit(`suggest:${ip}`, 10, 10 * 60 * 1000)) {
    return sendJson(res, 429, { ok: false, error: '提交太频繁了，过十分钟再试' })
  }

  const body = req.body || {}
  if (body.website) return sendJson(res, 200, { ok: true }) // 蜜罐：假装成功

  if (!safeEqual(body.password, editConfig.password)) {
    return sendJson(res, 401, { ok: false, error: '编辑密码不对' })
  }

  const dayId = text(body.dayId, 40)
  const name = text(body.name, 60)
  const time = text(body.time, 12)
  const note = text(body.note, 80)
  const address = text(body.address, 120)
  const submitter = text(body.submitter, 30)
  const type = TYPES.includes(body.type) ? body.type : '景点'

  if (!/^[0-9a-f-]{32,36}$/i.test(dayId)) return sendJson(res, 400, { ok: false, error: '日期不正确' })
  if (!name) return sendJson(res, 400, { ok: false, error: '地点名称不能为空' })

  try {
    const day = await notionRequest(editConfig, `/pages/${dayId}`)
    if (editConfig.tripPageId) {
      const relations = (day.properties?.['所属旅行']?.relation || []).map(item => item.id)
      if (relations.length && !relations.includes(editConfig.tripPageId)) {
        return sendJson(res, 400, { ok: false, error: '这一天不属于这趟旅行' })
      }
    }

    const page = await notionRequest(editConfig, '/pages', {
      method: 'POST',
      body: {
        parent: { database_id: editConfig.stopDbId },
        properties: {
          名称: { title: rich(name) },
          每日: { relation: [{ id: dayId }] },
          时间: { rich_text: rich(time) },
          类型: { select: { name: type } },
          一句话: { rich_text: rich(note) },
          地址: { rich_text: rich(address) },
          状态: { select: { name: '待审核' } },
          提交人: { rich_text: rich(submitter) },
          排序: { number: 999 }
        }
      }
    })

    return sendJson(res, 200, { ok: true, id: page.id })
  } catch (error) {
    console.error('[travel-edit] suggest failed:', error.status || '', error.message)
    if (error.status === 401 || error.status === 404) {
      return sendJson(res, 502, { ok: false, error: 'Notion 配置失效了，联系主人' })
    }
    return sendJson(res, 502, { ok: false, error: '提交失败，稍后再试' })
  }
}
