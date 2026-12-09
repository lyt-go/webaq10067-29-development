import type { ActionOutcome, EntryRow } from '@/data/types'
import * as localStore from '@/data/local-store'
import { listRows } from '@/data/local-store'
import {
  SAMPLE_STATES,
  SAMPLE_STATE_BACKGROUND,
  SAMPLE_STATE_FOREGROUND,
  SAMPLE_STATE_INVALID,
  SAMPLE_STATE_UNSUPPORTED,
  normalizeSampleState,
} from './paint-timing'
import { sampleStateFor } from './paint'

export const MODULE = 'compare'
export const ENTITY = '对比分析'
export const NAME = '对比分析'
export const OPERATION_TERM = "生成对比"
export const FIELDS = ["基准剖面", "目标剖面", "差异比率", "采样文档", "采样轮次", "首绘采样状态", "审批状态", "申请轮次", "受理轮次", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["基准剖面", "目标剖面", "差异比率"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {
  "生成对比": "已确认",
  "发起批准申请": "待确认",
  "确认批准": "已确认",
  "提交确认": "待确认",
  "撤回记录": "已撤回",
}

export const APPROVAL_PENDING = '待批准'
export const APPROVAL_APPROVED = '已批准'
export const APPROVAL_ENDED = '已结束'
export const APPROVAL_STATES = [APPROVAL_PENDING, APPROVAL_APPROVED, APPROVAL_ENDED]

/** 采样文档必须是比较的两侧之一；未填时默认看目标剖面。 */
export function samplingDocumentOf(row: EntryRow): string {
  const explicit = String(row['采样文档'] || '').trim()
  if (explicit) return explicit
  return String(row['目标剖面'] || '').trim()
}

export function samplingRoundOf(row: EntryRow): string {
  return String(row['采样轮次'] || '').trim()
}

type CompareSides = { 基准剖面?: string; 目标剖面?: string; [field: string]: unknown }

function isOneOfSides(row: CompareSides, document: string): boolean {
  const base = String(row['基准剖面'] || '').trim()
  const target = String(row['目标剖面'] || '').trim()
  return document === base || document === target
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []
  const diffRatio = parseFloat((values['差异比率'] || '').trim())
  if (isNaN(diffRatio) || diffRatio < -100 || diffRatio > 1000) {
    warnings.push('差异比率应在-100%到1000%之间')
  }
  const baseProfile = (values['基准剖面'] || '').trim()
  const targetProfile = (values['目标剖面'] || '').trim()
  if (baseProfile && targetProfile && baseProfile === targetProfile) {
    warnings.push('基准剖面与目标剖面不能相同')
  }
  const registeredId = (values['登记编号'] || '').trim()
  if (registeredId && !/^COMP-\d{4}$/.test(registeredId)) {
    warnings.push('登记编号格式应为COMP-XXXX')
  }
  const compares = listRows(MODULE)
  if (registeredId && compares.some(row => row['登记编号'] === registeredId)) {
    warnings.push(`登记编号 ${registeredId} 已被使用`)
  }

  const samplingDocument = ((values['采样文档'] || '').trim()) || targetProfile
  const samplingRound = (values['采样轮次'] || '').trim()
  if (samplingRound && !/^R\d+$/i.test(samplingRound)) {
    warnings.push('采样轮次建议使用R1、R2这类可比较的轮次标识')
  }
  if (samplingRound && samplingDocument && baseProfile && targetProfile && !isOneOfSides({ 基准剖面: baseProfile, 目标剖面: targetProfile }, samplingDocument)) {
    warnings.push(`采样文档"${samplingDocument}"应为基准剖面或目标剖面之一`)
  }
  const declaredState = normalizeSampleState(values['首绘采样状态'])
  if (declaredState && !SAMPLE_STATES.includes(declaredState)) {
    warnings.push(`首绘采样状态"${declaredState}"无效，应为${SAMPLE_STATES.join('/')}之一`)
  }
  if (declaredState === SAMPLE_STATE_FOREGROUND && samplingRound && samplingDocument) {
    const resolved = sampleStateFor(samplingDocument, samplingRound)
    if (resolved.state !== SAMPLE_STATE_FOREGROUND) {
      warnings.push(`采样轮次${samplingRound}下"${samplingDocument}"没有可用的前台实测首绘，不能沿用其它轮次或其它文档的结果`)
    }
  }
  const approval = (values['审批状态'] || '').trim()
  if (approval && !APPROVAL_STATES.includes(approval)) {
    warnings.push(`审批状态"${approval}"无效，应为${APPROVAL_STATES.join('/')}之一`)
  }
  const requestRound = (values['申请轮次'] || '').trim()
  if (requestRound && !/^R\d+$/i.test(requestRound)) {
    warnings.push('申请轮次建议使用R1、R2这类可比较的轮次标识')
  }
  return missing.length ? missing : warnings
}

export function validateCrossModule(values: Record<string, string>): string[] {
  const issues: string[] = []
  const baseProfile = (values['基准剖面'] || '').trim()
  if (baseProfile) {
    const profiles = listRows('profile')
    if (!profiles.some(row => String(row['剖面名称'] || '').includes(baseProfile))) {
      issues.push(`基准剖面"${baseProfile}"在剖析剖面模块中未找到`)
    }
  }
  const targetProfile = (values['目标剖面'] || '').trim()
  if (targetProfile) {
    const profiles = listRows('profile')
    if (!profiles.some(row => String(row['剖面名称'] || '').includes(targetProfile))) {
      issues.push(`目标剖面"${targetProfile}"在剖析剖面模块中未找到`)
    }
  }
  const samplingDocument = (values['采样文档'] || '').trim()
  if (samplingDocument && baseProfile && targetProfile && !isOneOfSides({ 基准剖面: baseProfile, 目标剖面: targetProfile }, samplingDocument)) {
    issues.push(`采样文档"${samplingDocument}"不属于本次比较的两个文档`)
  }
  return issues
}

function unusableHint(state: string): string {
  if (state === SAMPLE_STATE_BACKGROUND) {
    return '原图册还在后台，不能提交完整首绘；请回到前台标签页等到首绘产生后再确认'
  }
  if (state === SAMPLE_STATE_UNSUPPORTED) {
    return '浏览器不支持首绘，不能把耗时按0ms批准'
  }
  if (state === SAMPLE_STATE_INVALID) {
    return '首绘耗时为0或无效，不能按0ms批准'
  }
  return '同一比较的同轮次下没有该文档的首绘记录，其它标签页或其它轮次的结果不能采用'
}

/**
 * 比较待办的批准受理动作。
 * - 发起批准申请：把本次采样轮次登记为申请轮次，等待批准。
 * - 确认批准：按“同文档 + 同申请轮次”复核首绘，后台/不支持/0ms 都不能批准；
 *   轮次已变或原批准已结束时给出“需要重新申请”的结论。
 */
export function handleAction(row: EntryRow, action: string, _rows: EntryRow[]): ActionOutcome | null {
  if (action !== '发起批准申请' && action !== '确认批准') return null
  const status = String(row.status || '')
  if (status === '已撤回') {
    return { ok: false, message: '该对比分析已撤回，需要重新申请本次比较' }
  }
  const document = samplingDocumentOf(row)
  const currentRound = samplingRoundOf(row)
  const approval = String(row['审批状态'] || '')

  if (action === '发起批准申请') {
    if (!document || !currentRound) {
      return { ok: false, message: '尚未登记采样文档或采样轮次，不能发起批准申请' }
    }
    if (approval === APPROVAL_APPROVED && String(row['受理轮次'] || '') === currentRound) {
      return { ok: false, message: `原批准仍在受理轮次${currentRound}内有效，无需重新申请` }
    }
    if (approval === APPROVAL_PENDING && String(row['申请轮次'] || '') === currentRound) {
      return { ok: false, message: `本次比较的批准申请（${currentRound}）仍在受理中，无需重复申请` }
    }
    const sample = sampleStateFor(document, currentRound)
    const hint = sample.state === SAMPLE_STATE_FOREGROUND
      ? `已取得${currentRound}前台实测首绘${sample.duration}ms，可继续确认批准`
      : unusableHint(sample.state)
    return {
      ok: true,
      status: status === '草稿' ? '待确认' : status,
      fields: {
        审批状态: APPROVAL_PENDING,
        申请轮次: currentRound,
        受理轮次: '',
        首绘采样状态: sample.state,
      },
      message: `已向对方发出本次比较的批准申请（${currentRound}）；${hint}`,
    }
  }

  // 确认批准
  if (!approval || !String(row['申请轮次'] || '').trim()) {
    return { ok: false, message: '尚未发起批准申请，需要重新申请' }
  }
  if (approval === APPROVAL_ENDED) {
    return { ok: false, message: '原次受理已经结束，需要重新申请' }
  }
  const requestRound = String(row['申请轮次'] || '').trim()
  if (requestRound !== currentRound) {
    return {
      ok: false,
      status,
      fields: { 审批状态: APPROVAL_ENDED, 受理轮次: '', 首绘采样状态: sampleStateFor(document, currentRound).state },
      abnormal: true,
      message: `原次受理已经结束（申请轮次${requestRound}与当前采样轮次${currentRound || '未登记'}不一致），需要重新申请`,
    }
  }
  const sample = sampleStateFor(document, requestRound)
  const approved = approval === APPROVAL_APPROVED && String(row['受理轮次'] || '') === requestRound

  if (sample.state === SAMPLE_STATE_FOREGROUND && (sample.duration ?? 0) > 0) {
    if (approved) {
      return {
        ok: true,
        status: '已确认',
        fields: { 首绘采样状态: sample.state },
        message: `原批准继续有效，可以延续原批准（受理轮次${requestRound}，${sample.duration}ms）`,
      }
    }
    return {
      ok: true,
      status: '已确认',
      fields: {
        审批状态: APPROVAL_APPROVED,
        受理轮次: requestRound,
        首绘采样状态: sample.state,
      },
      message: `批准成功，可以延续原批准（受理轮次${requestRound}，${sample.duration}ms）`,
    }
  }

  if (approved) {
    return {
      ok: false,
      status,
      fields: { 审批状态: APPROVAL_ENDED, 受理轮次: '', 首绘采样状态: sample.state },
      abnormal: true,
      message: `原次受理已经结束（${unusableHint(sample.state)}），需要重新申请`,
    }
  }

  return {
    ok: true,
    status,
    fields: { 首绘采样状态: sample.state },
    message: `暂不能批准（${requestRound}）：${unusableHint(sample.state)}；原申请仍在受理中`,
  }
}

export function aggregations(rows: EntryRow[]) {
  const confirmed = rows.filter(row => row.status === '已确认').length
  const ratios = rows.map(row => {
    const r = parseFloat(String(row['差异比率'] || '0'))
    return isNaN(r) ? 0 : r
  })
  const avgDiff = ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : 0
  const improvements = ratios.filter(r => r > 0).length
  const degradations = ratios.filter(r => r < 0).length
  const uniqueBase = new Set(rows.map(row => String(row['基准剖面'] || ''))).size
  const uniqueTarget = new Set(rows.map(row => String(row['目标剖面'] || ''))).size
  const pendingApprovals = rows.filter(row => String(row['审批状态'] || '') === APPROVAL_PENDING).length
  const approvedComparisons = rows.filter(row => String(row['审批状态'] || '') === APPROVAL_APPROVED).length
  const endedApprovals = rows.filter(row => String(row['审批状态'] || '') === APPROVAL_ENDED).length
  const sampleCounts: Record<string, number> = {}
  for (const row of rows) {
    const state = liveSampleState(row)
    if (state) sampleCounts[state] = (sampleCounts[state] || 0) + 1
  }
  return {
    confirmedComparisons: confirmed,
    avgDiffRatio: Math.round(avgDiff * 100) / 100,
    improvements,
    degradations,
    uniqueBase,
    uniqueTarget,
    pendingApprovals,
    approvedComparisons,
    endedApprovals,
    sampleStateDistribution: sampleCounts,
    usableFirstPaintComparisons: rows.filter(row => liveSampleState(row) === SAMPLE_STATE_FOREGROUND).length,
    correlationScore: calcCompareCorrelation(rows),
  }
}

/** 比较记录展示用：按当前采样轮次重新读取，不沿用历史轮次的结果。 */
export function liveSampleState(row: EntryRow): string {
  const round = samplingRoundOf(row)
  if (!round) return normalizeSampleState(row['首绘采样状态'])
  const document = samplingDocumentOf(row)
  if (!document) return normalizeSampleState(row['首绘采样状态'])
  return sampleStateFor(document, round).state
}

function calcCompareCorrelation(rows: EntryRow[]): number {
  if (!rows.length) return 0
  const confirmed = rows.filter(row => row.status === '已确认').length
  const improvements = rows.filter(row => {
    const r = parseFloat(String(row['差异比率'] || '0'))
    return !isNaN(r) && r > 0
  }).length
  return Math.round((confirmed / rows.length * 50 + improvements / Math.max(rows.length, 1) * 50))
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
  for (const row of rows) {
    const ratio = parseFloat(String(row['差异比率'] || '0'))
    if (!isNaN(ratio) && Math.abs(ratio) > 500) {
      anomalies.push({ rowId: Number(row.id), message: `对比分析${row['登记编号']}差异比率异常(${ratio}%)` })
    }
    const approval = String(row['审批状态'] || '')
    if (approval === APPROVAL_APPROVED) {
      const round = samplingRoundOf(row)
      const state = liveSampleState(row)
      if (!round || state !== SAMPLE_STATE_FOREGROUND) {
        anomalies.push({ rowId: Number(row.id), message: `对比分析${row['登记编号']}已批准但${round || '当前'}轮次没有可用首绘（${state}）` })
      }
    }
    const requestRound = String(row['申请轮次'] || '').trim()
    if (approval === APPROVAL_PENDING && requestRound && requestRound !== samplingRoundOf(row)) {
      anomalies.push({ rowId: Number(row.id), message: `对比分析${row['登记编号']}申请轮次${requestRound}已落后于采样轮次${samplingRoundOf(row)}，需重新申请` })
    }
  }
  return anomalies
}

/** 比较记录自身变化后，按当前采样轮次刷新回写状态；轮次推进时结束旧受理。 */
export function afterChange(): void {
  // 由 local-service 在比较写入后调用。采样状态按“文档+轮次”从绘制事件重新读取，
  // 同步时也把申请轮次落后于采样轮次的旧受理标记为已结束。
  const { listRows: readRows, saveRows } = localStore
  const rows = readRows(MODULE)
  let changed = false
  const next = rows.map((row) => {
    const round = samplingRoundOf(row)
    const document = samplingDocumentOf(row)
    const approval = String(row['审批状态'] || '')
    const requestRound = String(row['申请轮次'] || '').trim()
    const patch: Record<string, string> = {}

    if (round && document) {
      const sampler = sampleStateFor(document, round)
      if (sampler.state && sampler.state !== String(row['首绘采样状态'] || '')) {
        patch['首绘采样状态'] = sampler.state
      }
      // 当前轮次没有可用首绘时，同轮次已批准不再成立。
      if (approval === APPROVAL_APPROVED && sampler.state !== SAMPLE_STATE_FOREGROUND) {
        patch['审批状态'] = APPROVAL_ENDED
        patch['受理轮次'] = ''
      }
    }

    if (requestRound && round && requestRound !== round
      && (approval === APPROVAL_PENDING || approval === APPROVAL_APPROVED)) {
      patch['审批状态'] = APPROVAL_ENDED
      patch['受理轮次'] = ''
    }

    if (!Object.keys(patch).length) return row
    changed = true
    return { ...row, ...patch }
  })
  if (changed) saveRows(MODULE, next)
}
