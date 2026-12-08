/**
 * GitHub Actions 版：Notion → public/travel
 *
 * 环境变量：
 *   TRAVEL_CONFIG  JSON：{ notionToken, tripDbId, dayDbId, stopDbId, journalDbId, tripPageId, amapKey, publishPrivate }
 *
 * 用法：
 *   node tools/travel/sync.mjs            # 同步、写 public/travel、提交并 push
 *   node tools/travel/sync.mjs --dry-run  # 只构建到 .build/site，不动仓库
 *   node tools/travel/sync.mjs --force    # 忽略“没有变化”的检查
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { Notion } from './lib/notion.mjs'
import { runSync } from './lib/pipeline.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = import.meta.dirname
const STATE_FILE = path.join(DIR, '.state.json')
const BUILD_DIR = path.join(DIR, '.build')
const TARGET = path.join(ROOT, 'public', 'travel')
const PUBLIC_URL = 'https://www.jujuword.com/travel'

const dryRun = process.argv.includes('--dry-run')
const force = process.argv.includes('--force')

function log(message) { console.log(`[travel] ${message}`) }

function readConfig() {
  const raw = process.env.TRAVEL_CONFIG || ''
  if (!raw.trim()) return null
  try { return JSON.parse(raw) } catch (error) {
    throw new Error(`TRAVEL_CONFIG 不是合法 JSON：${error.message}`)
  }
}

async function notionFingerprint(settings) {
  const client = new Notion({ token: settings.notionToken, baseUrl: settings.notionBaseUrl })
  const ids = [settings.tripDbId, settings.dayDbId, settings.stopDbId, settings.journalDbId].filter(Boolean)
  const groups = await Promise.all(ids.map(id => client.queryAll(id)))
  const pages = groups.flat()
  const stamps = pages.map(page => `${page.id}:${page.last_edited_time || ''}`).sort()
  const hash = crypto.createHash('sha1').update(stamps.join('|')).digest('hex')
  const times = pages.map(page => Date.parse(page.last_edited_time || '')).filter(Number.isFinite)
  return { hash, latest: times.length ? new Date(Math.max(...times)).toISOString() : '' }
}

async function readState() {
  try { return JSON.parse(await fs.readFile(STATE_FILE, 'utf8')) } catch { return {} }
}

function git(args, { capture = false } = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
  })
}

async function main() {
  const config = readConfig()
  if (!config) {
    log('没有 TRAVEL_CONFIG，跳过（先在 GitHub → Settings → Secrets 里配置）')
    return
  }
  const required = ['notionToken', 'tripDbId', 'dayDbId', 'stopDbId', 'journalDbId']
  const missing = required.filter(key => !config[key])
  if (missing.length) {
    log(`TRAVEL_CONFIG 缺少字段：${missing.join(', ')}，跳过`)
    return
  }

  const settings = {
    notionToken: config.notionToken,
    notionBaseUrl: config.notionBaseUrl || 'https://api.notion.com/v1',
    amapKey: config.amapKey || '',
    amapBaseUrl: config.amapBaseUrl || 'https://restapi.amap.com',
    tripDbId: config.tripDbId,
    dayDbId: config.dayDbId,
    stopDbId: config.stopDbId,
    journalDbId: config.journalDbId,
    tripPageId: config.tripPageId || '',
    templateDir: path.join(DIR, 'template'),
    publicUrl: PUBLIC_URL,
    publishPrivate: config.publishPrivate === true,
  }

  const fingerprint = await notionFingerprint(settings)
  const state = await readState()

  if (!force && state.fingerprint && state.fingerprint === fingerprint.hash) {
    log('Notion 没有新改动，跳过')
    return
  }
  if (!force && !state.fingerprint && state.lastNotionEditAt && fingerprint.latest && Date.parse(fingerprint.latest) <= Date.parse(state.lastNotionEditAt)) {
    log('Notion 没有新改动，跳过')
    return
  }
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  if (!force && !manual && fingerprint.latest && Date.now() - Date.parse(fingerprint.latest) < 3 * 60000) {
    log('Notion 刚改过（3 分钟内），等下一次再发布；手动触发会跳过这个等待')
    return
  }

  await fs.rm(BUILD_DIR, { recursive: true, force: true })
  const result = await runSync({
    settings,
    dataDir: BUILD_DIR,
    log: message => log(message),
    phase: name => log(`· ${name}`),
  })

  log(`生成完成：${result.stats.days} 天 / ${result.stats.spots} 个地点 / ${result.stats.photos} 张图`)
  for (const warning of (result.warnings || []).slice(0, 5)) log(`警告：${warning}`)

  const allSpots = result.data.days.flatMap(day => day.spots || [])
  const withCoords = allSpots.filter(spot => typeof spot.lat === 'number' && typeof spot.lng === 'number').length
  if (!dryRun && allSpots.length > 0 && withCoords === 0) {
    log(`错误：${allSpots.length} 个地点全都没有坐标，停止发布，保留线上旧版本。`)
    log('请检查高德 Key、IP 白名单/额度，或在 Notion 里填「坐标」。')
    process.exitCode = 1
    return
  }

  if (dryRun) {
    log(`dry-run：输出在 ${path.join(BUILD_DIR, 'site')}，未改动仓库`)
    return
  }

  await fs.rm(TARGET, { recursive: true, force: true })
  await fs.mkdir(path.dirname(TARGET), { recursive: true })
  await fs.cp(path.join(BUILD_DIR, 'site'), TARGET, { recursive: true })
  await fs.writeFile(STATE_FILE, JSON.stringify({
    fingerprint: fingerprint.hash,
    lastNotionEditAt: fingerprint.latest,
    buildId: result.buildId,
    title: result.data.meta.title,
    syncedAt: new Date().toISOString(),
  }, null, 2), 'utf8')

  git(['add', '--', 'public/travel', 'tools/travel/.state.json'])
  const status = git(['status', '--porcelain', '--', 'public/travel', 'tools/travel/.state.json'], { capture: true })
  if (!status.trim()) {
    log('站点内容没有变化，不提交')
    return
  }

  const title = result.data.meta.title || 'trip'
  const date = new Date().toISOString().slice(0, 10)
  git(['commit', '-m', `travel: sync "${title}" ${date}`])
  git(['push', 'origin', 'HEAD:main'])
  log('已推送，Vercel 会自动构建')
}

main().catch(error => {
  console.error(`[travel] 失败：${error.message}`)
  process.exitCode = 1
})
