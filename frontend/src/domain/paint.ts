import type { EntryRow } from '@/data/types'
import { listRows, saveRows } from '@/data/local-store'
import {
  SAMPLE_STATE_BACKGROUND,
  SAMPLE_STATE_FOREGROUND,
  SAMPLE_STATE_INVALID,
  SAMPLE_STATE_UNSUPPORTED,
  SAMPLE_STATES,
  classifyPaintSample,
  collectPaintTiming,
  isFirstPaintEventType,
  normalizeSampleState,
  parsePaintDuration,
} from './paint-timing'

export const MODULE = 'paint'
export const ENTITY = '绘制事件'
export const NAME = '绘制事件'
export const OPERATION_TERM = "记录事件"
export const FIELDS = ["事件类型", "涉及元素", "发生时刻", "采样状态", "首绘耗时", "所属剖面", "采样轮次", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["事件类型", "涉及元素", "发生时刻"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"记录事件": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

const VALID_EVENT_TYPES = ['FP', 'FCP', 'LCP', 'FMP', 'TTI', 'INP', 'layout', 'paint', 'composite', 'style', 'measure']

/** 采样状态供比较待办回写使用；没有比对的绘制记录仍按实测事实归类。 */
export function sampleStateOf(row: EntryRow): string {
  const declared = normalizeSampleState(row['采样状态'])
  return classifyPaintSample({
    事件类型: row['事件类型'],
    采样状态: declared,
    首绘耗时: row['首绘耗时'],
  })
}

export function paintDurationOf(row: EntryRow): number | null {
  return parsePaintDuration(row['首绘耗时'])
}

/** 同一次比较只认同一文档、同一轮次的前台实测首绘。 */
export function findUsableSample(document: string, round: string): EntryRow | undefined {
  const wantedDocument = String(document || '').trim()
  const wantedRound = String(round || '').trim()
  if (!wantedDocument || !wantedRound) return undefined
  return listRows(MODULE).find((row) => {
    if (!isFirstPaintEventType(row['事件类型'])) return false
    if (String(row['所属剖面'] || '').trim() !== wantedDocument) return false
    if (String(row['采样轮次'] || '').trim() !== wantedRound) return false
    return sampleStateOf(row) === SAMPLE_STATE_FOREGROUND && (paintDurationOf(row) ?? 0) > 0
  })
}

export type PaintSampleInput = {
  document: string
  round: string
  element?: string
  registeredPrefix?: string
}

/**
 * 把一次采集结果落成绘制事件记录。
 * 同文档同轮次重新采样会替换旧的 FP/FCP 记录，绝不沿用其它轮次或其它文档的结果。
 */
export function recordPaintSample(
  input: PaintSampleInput,
  sample: ReturnType<typeof collectPaintTiming>,
): { ok: boolean; message: string; created: number } {
  const document = String(input.document || '').trim()
  const round = String(input.round || '').trim()
  if (!document) return { ok: false, message: '采样的所属剖面/文档不能为空', created: 0 }
  if (!round) return { ok: false, message: '采样轮次不能为空，轮次用于隔离不同会话的结果', created: 0 }

  const rows = listRows(MODULE)
  const element = String(input.element || '').trim() || '#root'
  const timestamp = new Date().toISOString().slice(0, 19).replace('T', ' ')

  if (!sample.supported) {
    // 浏览器不支持首绘：耗时保持空值，不能写 0。
    const entryType = 'FP'
    const nextId = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
    const entry: EntryRow = {
      id: nextId,
      事件类型: entryType,
      涉及元素: element,
      发生时刻: timestamp,
      采样状态: SAMPLE_STATE_UNSUPPORTED,
      首绘耗时: '',
      所属剖面: document,
      采样轮次: round,
      登记编号: input.registeredPrefix ? `${input.registeredPrefix}-${String(nextId).padStart(4, '0')}` : '',
      负责人: '',
      生效版本: '',
      附注: '浏览器不支持绘制计时，未产生首绘，耗时不可记为0',
      status: '草稿',
      pending: true,
      abnormal: false,
    }
    saveRows(MODULE, [...rows, entry])
    afterChange()
    return { ok: true, message: `浏览器不支持首绘，已登记${SAMPLE_STATE_UNSUPPORTED}记录（耗时为未能采样，不是0ms）`, created: 1 }
  }

  if (!sample.events.length) {
    const nextId = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
    const entry: EntryRow = {
      id: nextId,
      事件类型: 'FP',
      涉及元素: element,
      发生时刻: timestamp,
      采样状态: SAMPLE_STATE_BACKGROUND,
      首绘耗时: '',
      所属剖面: document,
      采样轮次: round,
      登记编号: input.registeredPrefix ? `${input.registeredPrefix}-${String(nextId).padStart(4, '0')}` : '',
      负责人: '',
      生效版本: '',
      附注: '页面在后台标签页，尚未产生首绘条目，需回前台重新采样',
      status: '草稿',
      pending: true,
      abnormal: false,
    }
    saveRows(MODULE, [...rows, entry])
    afterChange()
    return { ok: true, message: `当前没有首绘条目（页面可能在后台），已登记${SAMPLE_STATE_BACKGROUND}，不能提交完整首绘`, created: 1 }
  }

  // 同文档同轮次的旧首绘记录先移除，避免上次结果被当成本次结果。
  const kept = rows.filter((row) => {
    if (!isFirstPaintEventType(row['事件类型'])) return true
    return !(String(row['所属剖面'] || '').trim() === document
      && String(row['采样轮次'] || '').trim() === round)
  })
  let nextId = Math.max(0, ...kept.map((row) => Number(row.id) || 0)) + 1
  const created: EntryRow[] = sample.events.map((event) => {
    const id = nextId++
    const usable = event.首绘耗时 !== null && event.首绘耗时 > 0
    return {
      id,
      事件类型: event.事件类型,
      涉及元素: element,
      发生时刻: timestamp,
      采样状态: usable ? SAMPLE_STATE_FOREGROUND : SAMPLE_STATE_INVALID,
      首绘耗时: event.首绘耗时 === null ? '' : String(Math.round(event.首绘耗时 * 100) / 100),
      所属剖面: document,
      采样轮次: round,
      登记编号: input.registeredPrefix ? `${input.registeredPrefix}-${String(id).padStart(4, '0')}` : '',
      负责人: '',
      生效版本: '',
      附注: usable ? '前台实测首绘' : '未取得有效首绘耗时，不能按0ms处理',
      status: '草稿',
      pending: true,
      abnormal: !usable,
    }
  })
  saveRows(MODULE, [...kept, ...created])
  afterChange()
  const usable = created.find((row) => row.采样状态 === SAMPLE_STATE_FOREGROUND)
  return {
    ok: true,
    message: usable
      ? `已采集到前台实测首绘（${created.map((row) => `${row.事件类型}:${row.首绘耗时}ms`).join('，')}）`
      : '采集到绘制条目但耗时无效，不能按0ms登记',
    created: created.length,
  }
}

/**
 * 采集当前浏览器的一次首绘。每次调用都重新读取；后台标签页、不支持或0ms
 * 都按实测事实记录，不会沿用其它轮次的结果，也不会显示成耗时0。
 */
export function capturePaintSample(input: PaintSampleInput): { ok: boolean; message: string; created: number } {
  return recordPaintSample(input, collectPaintTiming())
}

/** 汇总同一文档+轮次的采样状态。只要有一条可用前台首绘即可，但不接受其它轮次或其它文档。 */
export function sampleStateFor(document: string, round: string): { state: string; duration: number | null; row?: EntryRow } {
  const wantedDocument = String(document || '').trim()
  const wantedRound = String(round || '').trim()
  if (!wantedDocument || !wantedRound) return { state: '未采样', duration: null }
  const matching = listRows(MODULE).filter((row) => {
    if (!isFirstPaintEventType(row['事件类型'])) return false
    return String(row['所属剖面'] || '').trim() === wantedDocument
      && String(row['采样轮次'] || '').trim() === wantedRound
  })
  if (!matching.length) return { state: '未采样', duration: null }
  const usable = matching.find((row) => sampleStateOf(row) === SAMPLE_STATE_FOREGROUND)
  if (usable) return { state: SAMPLE_STATE_FOREGROUND, duration: paintDurationOf(usable), row: usable }
  if (matching.some((row) => sampleStateOf(row) === SAMPLE_STATE_UNSUPPORTED)) {
    // 不支持首绘时耗时保持为空，不退回成0。
    return { state: SAMPLE_STATE_UNSUPPORTED, duration: null }
  }
  if (matching.some((row) => sampleStateOf(row) === SAMPLE_STATE_INVALID)) {
    const invalid = matching.find((row) => sampleStateOf(row) === SAMPLE_STATE_INVALID)!
    return { state: SAMPLE_STATE_INVALID, duration: paintDurationOf(invalid), row: invalid }
  }
  return { state: SAMPLE_STATE_BACKGROUND, duration: null }
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []
  const eventType = (values['事件类型'] || '').trim()
  if (eventType && !VALID_EVENT_TYPES.includes(eventType)) {
    warnings.push(`事件类型应为标准Web Vitals指标之一（${VALID_EVENT_TYPES.slice(0, 6).join(',')}等）`)
  }
  const timestamp = (values['发生时刻'] || '').trim()
  if (timestamp && !/\d{4}-\d{2}-\d{2}/.test(timestamp) && !/\d+/.test(timestamp)) {
    warnings.push('发生时刻格式异常，应为日期时间格式')
  }
  const registeredId = (values['登记编号'] || '').trim()
  if (registeredId && !/^PAIN-\d{4}$/.test(registeredId)) {
    warnings.push('登记编号格式应为PAIN-XXXX')
  }
  const rows = listRows(MODULE)
  if (registeredId && rows.some(row => row['登记编号'] === registeredId)) {
    warnings.push(`登记编号 ${registeredId} 已被使用`)
  }

  if (isFirstPaintEventType(eventType)) {
    const declared = normalizeSampleState(values['采样状态'])
    const duration = parsePaintDuration(values['首绘耗时'])
    if (!declared) {
      warnings.push('首绘类事件缺少采样状态，请标记为前台实测/后台待采样/不支持首绘之一')
    } else if (!SAMPLE_STATES.includes(declared)) {
      warnings.push(`采样状态"${declared}"无效，应为${SAMPLE_STATES.join('/')}之一`)
    }
    if (declared === SAMPLE_STATE_FOREGROUND && (duration === null || duration <= 0)) {
      warnings.push('前台实测首绘必须填写大于0的首绘耗时，不能用0或空值')
    }
    if (declared === SAMPLE_STATE_BACKGROUND && duration !== null && duration > 0) {
      warnings.push('后台待采样不能提交完整首绘耗时，请回到前台标签页重新采样')
    }
    if (declared === SAMPLE_STATE_UNSUPPORTED && (values['首绘耗时'] || '').trim() !== '' && duration !== null) {
      warnings.push('浏览器不支持首绘时不能把耗时记为0或其它数值')
    }
  }
  const round = (values['采样轮次'] || '').trim()
  if (round && !/^R\d+$/i.test(round)) {
    warnings.push('采样轮次建议使用R1、R2这类可比较的轮次标识')
  }
  return missing.length ? missing : warnings
}

/** 登记时补全采样分类：有真实耗时的 FP/FCP 视为前台实测，否则保留用户选择等待校验。 */
export function prepareValues(values: Record<string, string>): Record<string, string> {
  if (!isFirstPaintEventType(values['事件类型'])) return values
  const declared = normalizeSampleState(values['采样状态'])
  if (declared) return { ...values, 采样状态: declared }
  const duration = parsePaintDuration(values['首绘耗时'])
  if (duration !== null && duration > 0) {
    return { ...values, 采样状态: SAMPLE_STATE_FOREGROUND }
  }
  return values
}

export function validateCrossModule(values: Record<string, string>): string[] {
  const issues: string[] = []
  const element = (values['涉及元素'] || '').trim()
  if (element) {
    const domNodes = listRows('dom')
    if (domNodes.length && !domNodes.some(row => String(row['节点标签'] || '').includes(element))) {
      issues.push(`涉及元素"${element}"在DOM节点模块中未找到`)
    }
    const layouts = listRows('layout')
    if (layouts.length && layouts.some(row => String(row['触发元素'] || '').includes(element))) {
      issues.push(`涉及元素"${element}"与布局偏移模块中的触发元素重叠`)
    }
  }
  const profile = (values['所属剖面'] || '').trim()
  if (profile) {
    const profiles = listRows('profile')
    if (profiles.length && !profiles.some(row => String(row['剖面名称'] || '').includes(profile))) {
      issues.push(`所属剖面"${profile}"在剖析剖面模块中未找到`)
    }
  }
  return issues
}

export function aggregations(rows: EntryRow[]) {
  const eventCounts: Record<string, number> = {}
  for (const row of rows) {
    const type = String(row['事件类型'] || 'unknown')
    eventCounts[type] = (eventCounts[type] || 0) + 1
  }
  const confirmed = rows.filter(row => row.status === '已确认').length
  const criticalEvents = rows.filter(row => ['LCP', 'FCP', 'INP'].includes(String(row['事件类型'] || ''))).length
  const sampleCounts: Record<string, number> = {}
  for (const row of rows.filter(row => isFirstPaintEventType(row['事件类型']))) {
    const state = sampleStateOf(row)
    sampleCounts[state] = (sampleCounts[state] || 0) + 1
  }
  return {
    confirmedEvents: confirmed,
    eventTypeDistribution: eventCounts,
    criticalEvents,
    uniqueElements: new Set(rows.map(row => String(row['涉及元素'] || ''))).size,
    sampleStateDistribution: sampleCounts,
    usableFirstPaint: rows.filter(row => isFirstPaintEventType(row['事件类型']) && sampleStateOf(row) === SAMPLE_STATE_FOREGROUND).length,
    paintHealthScore: calcPaintHealth(rows),
  }
}

function calcPaintHealth(rows: EntryRow[]): number {
  if (!rows.length) return 0
  const hasLCP = rows.some(row => String(row['事件类型']) === 'LCP')
  const hasFCP = rows.some(row => String(row['事件类型']) === 'FCP')
  const confirmed = rows.filter(row => row.status === '已确认').length
  let score = 30 + (hasLCP ? 30 : 0) + (hasFCP ? 20 : 0)
  score += (confirmed / rows.length) * 20
  return Math.round(Math.min(100, score))
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}聚合快照`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
    aggregations: aggregations(rows),
  }
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  if (!rows.some(row => String(row['事件类型']) === 'LCP')) {
    anomalies.push({ rowId: 0, message: '缺少LCP（最大内容绘制）事件记录' })
  }
  for (const row of rows) {
    const eventType = String(row['事件类型'] || '')
    if (!VALID_EVENT_TYPES.includes(eventType)) {
      anomalies.push({ rowId: Number(row.id), message: `事件类型"${eventType}"非标准指标` })
    }
    if (isFirstPaintEventType(eventType)) {
      const state = sampleStateOf(row)
      const duration = parsePaintDuration(row['首绘耗时'])
      if (state === SAMPLE_STATE_UNSUPPORTED && duration !== null) {
        anomalies.push({ rowId: Number(row.id), message: '浏览器不支持首绘，耗时不能显示为0ms或任意数值' })
      }
      if (state === SAMPLE_STATE_FOREGROUND && (duration === null || duration <= 0)) {
        anomalies.push({ rowId: Number(row.id), message: '前台实测首绘缺少有效的正耗时，不能按0ms处理' })
      }
      if (state === SAMPLE_STATE_BACKGROUND && duration !== null && duration > 0) {
        anomalies.push({ rowId: Number(row.id), message: '后台标签页尚未产生可用首绘，不能提交完整耗时' })
      }
      if (state === SAMPLE_STATE_INVALID) {
        anomalies.push({ rowId: Number(row.id), message: '首绘耗时无效，不能按0ms登记，需要重新采样' })
      }
    }
  }
  return anomalies
}

/**
 * 绘制记录变化后回写比较待办：
 * 只回写配置了采样文档+采样轮次的比较记录，且严格按文档+轮次匹配。
 */
export function afterChange(): void {
  const compares = listRows('compare')
  if (!compares.length) return
  let changed = false
  const next = compares.map((compare) => {
    const round = String(compare['采样轮次'] || '').trim()
    if (!round) return compare
    // 与比较待办的文档口径一致：显式采样文档优先，否则看目标剖面（不是基准剖面）。
    const document = String(compare['采样文档'] || compare['目标剖面'] || '').trim()
    if (!document) return compare
    const resolved = sampleStateFor(document, round)
    const previous = String(compare['首绘采样状态'] || '')
    const approval = String(compare['审批状态'] || '')
    const boundRound = String(compare['受理轮次'] || '')
    // 另一文档的并发采样不会改写本比较的状态；只有同文档同轮次才会生效。
    const patch: EntryRow = { ...compare }
    if (previous !== resolved.state) patch.首绘采样状态 = resolved.state
    // 已有批准只对受理轮次成立；当前轮次不再可用时撤销该批准，需重新采样后重新申请。
    if (approval === '已批准' && boundRound === round && resolved.state !== SAMPLE_STATE_FOREGROUND) {
      patch.审批状态 = '已结束'
      patch.受理轮次 = ''
    }
    if (patch.首绘采样状态 === previous && patch.审批状态 === compare['审批状态']) return compare
    changed = true
    return patch
  })
  if (changed) saveRows('compare', next)
}

/** 采样状态变化需要联动比较待办时，调用方显式触发。 */
export function syncCompareSampling(): void {
  afterChange()
}

export { SAMPLE_STATE_FOREGROUND, SAMPLE_STATE_BACKGROUND, SAMPLE_STATE_UNSUPPORTED, SAMPLE_STATE_INVALID }
