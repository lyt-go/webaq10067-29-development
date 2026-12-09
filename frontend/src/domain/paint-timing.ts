/**
 * 绘制采样分类：把“有没有首绘”拆成可核查的实测状态。
 *
 * 关键约定：
 * - 浏览器不支持 Paint Timing 时，首绘耗时是 `null`，绝不能退回成 0ms。
 * - 页面在后台标签页时，只能得到“后台待采样”，不能提交完整首绘。
 * - 每轮采样都重新读取，不缓存、不沿用上一轮或其它标签页的结果。
 */

export const FIRST_PAINT_EVENT_TYPES = ['FP', 'FCP'] as const

export const SAMPLE_STATE_FOREGROUND = '前台实测'
export const SAMPLE_STATE_BACKGROUND = '后台待采样'
export const SAMPLE_STATE_UNSUPPORTED = '不支持首绘'
export const SAMPLE_STATE_INVALID = '无效首绘'
export const SAMPLE_STATE_MISSING = '未采样'

export const SAMPLE_STATES = [
  SAMPLE_STATE_FOREGROUND,
  SAMPLE_STATE_BACKGROUND,
  SAMPLE_STATE_UNSUPPORTED,
]

const SAMPLE_STATE_ALIASES: Record<string, string> = {
  前台: SAMPLE_STATE_FOREGROUND,
  前台采样: SAMPLE_STATE_FOREGROUND,
  前台实测: SAMPLE_STATE_FOREGROUND,
  实测: SAMPLE_STATE_FOREGROUND,
  已实测: SAMPLE_STATE_FOREGROUND,
  fp: SAMPLE_STATE_FOREGROUND,
  fcp: SAMPLE_STATE_FOREGROUND,
  后台: SAMPLE_STATE_BACKGROUND,
  后台采样: SAMPLE_STATE_BACKGROUND,
  后台待采: SAMPLE_STATE_BACKGROUND,
  后台待采样: SAMPLE_STATE_BACKGROUND,
  后台未采样: SAMPLE_STATE_BACKGROUND,
  待采样: SAMPLE_STATE_BACKGROUND,
  不支持: SAMPLE_STATE_UNSUPPORTED,
  不支持首绘: SAMPLE_STATE_UNSUPPORTED,
  不支持绘制: SAMPLE_STATE_UNSUPPORTED,
  不支持计时: SAMPLE_STATE_UNSUPPORTED,
}

/** 把用户录入的采样状态收敛成三个标准分类。未知值原样返回，交给校验处理。 */
export function normalizeSampleState(value: unknown): string {
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (SAMPLE_STATE_ALIASES[text]) return SAMPLE_STATE_ALIASES[text]
  const lower = text.toLowerCase()
  if (lower === 'fp' || lower === 'fcp') return SAMPLE_STATE_FOREGROUND
  return text
}

/** 首绘类型（FP/FCP）的事件才需要采样分类。 */
export function isFirstPaintEventType(value: unknown): boolean {
  return FIRST_PAINT_EVENT_TYPES.includes(String(value ?? '').trim() as (typeof FIRST_PAINT_EVENT_TYPES)[number])
}

/**
 * 解析首绘耗时。空值、待采、不支持一律返回 null。
 * 特别注意：不支持首绘的运行返回 null 而不是 0，避免被展示成“0ms 首绘”。
 */
export function parsePaintDuration(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  const text = String(value ?? '').trim()
  if (!text) return null
  if (['不支持', '不支持首绘', '不适用', '待采', '待采样', '后台待采样', '未采样', '-'].includes(text)) {
    return null
  }
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

/** 后台/不支持的运行即使带了数值耗时也不能算作可用首绘。 */
export function isUsablePaintSample(input: {
  事件类型?: unknown
  采样状态?: unknown
  首绘耗时?: unknown
}): boolean {
  if (!isFirstPaintEventType(input['事件类型'])) return false
  if (normalizeSampleState(input['采样状态']) !== SAMPLE_STATE_FOREGROUND) return false
  const duration = parsePaintDuration(input['首绘耗时'])
  return duration !== null && duration > 0
}

/** 按实测事实归类：有可用耗时才算前台实测，没有条目是后台待采样，完全没有 API 才是不支持。 */
export function classifyPaintSample(input: {
  事件类型?: unknown
  采样状态?: unknown
  首绘耗时?: unknown
  supported?: boolean
  hasEntry?: boolean
}): string {
  if (input.supported === false) return SAMPLE_STATE_UNSUPPORTED
  const declared = normalizeSampleState(input['采样状态'])
  if (declared === SAMPLE_STATE_UNSUPPORTED) return SAMPLE_STATE_UNSUPPORTED
  if (isUsablePaintSample(input)) return SAMPLE_STATE_FOREGROUND
  if (declared === SAMPLE_STATE_FOREGROUND) return SAMPLE_STATE_INVALID
  if (input.hasEntry === false || declared === SAMPLE_STATE_BACKGROUND) {
    return SAMPLE_STATE_BACKGROUND
  }
  const duration = parsePaintDuration(input['首绘耗时'])
  if (duration !== null && duration <= 0) return SAMPLE_STATE_INVALID
  return declared || SAMPLE_STATE_MISSING
}

export type PaintEntryLike = {
  name?: string
  startTime?: number
}

export type PaintTimingEvent = {
  事件类型: 'FP' | 'FCP'
  name: string
  首绘耗时: number | null
}

export type PaintTimingResult = {
  supported: boolean
  采样状态: string
  events: PaintTimingEvent[]
  usable: boolean
  reason: string
}

type PerformanceLike = {
  getEntriesByType?: (type: string) => PaintEntryLike[]
}

/**
 * 判断当前浏览器是否真的提供绘制计时能力。
 * 不能只看 entries 是否为空：后台标签页没有条目，但浏览器其实是支持的。
 */
export function supportsPaintTiming(
  perf: PerformanceLike | undefined = typeof globalThis !== 'undefined'
    ? (globalThis.performance as PerformanceLike | undefined)
    : undefined,
  observer: { supportedEntryTypes?: readonly string[] } | undefined = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as { PerformanceObserver?: { supportedEntryTypes?: readonly string[] } }).PerformanceObserver
    : undefined,
): boolean {
  if (!perf || typeof perf.getEntriesByType !== 'function') return false
  const supportedTypes = observer?.supportedEntryTypes
  if (Array.isArray(supportedTypes)) return supportedTypes.includes('paint')
  const hasPaintEntryClass = (globalThis as { PerformancePaintTiming?: unknown }).PerformancePaintTiming
  if (hasPaintEntryClass) return true
  // 有 getEntriesByType 但没有探测到能力声明时，按支持处理；真实无条目时归为后台待采样。
  return true
}

function readPaintEntries(perf: PerformanceLike | undefined): PaintEntryLike[] | null {
  if (!perf || typeof perf.getEntriesByType !== 'function') return null
  try {
    const entries = perf.getEntriesByType('paint')
    return Array.isArray(entries) ? entries : []
  } catch {
    return null
  }
}

/**
 * 读取一次绘制采样结果；每次调用都重新读取，绝不缓存其它轮次的结果。
 */
export function collectPaintTiming(options: {
  perf?: PerformanceLike
  observer?: { supportedEntryTypes?: string[] }
  entries?: PaintEntryLike[] | null
} = {}): PaintTimingResult {
  const perf = options.perf
  // 显式传入的条目视为来自支持首绘的运行；显式 null 表示读取失败/不支持。
  const supported = options.entries !== undefined
    ? options.entries !== null
    : supportsPaintTiming(perf, options.observer)
  if (!supported) {
    return {
      supported: false,
      采样状态: SAMPLE_STATE_UNSUPPORTED,
      events: [
        { 事件类型: 'FP', name: 'first-paint', 首绘耗时: null },
        { 事件类型: 'FCP', name: 'first-contentful-paint', 首绘耗时: null },
      ],
      usable: false,
      reason: '浏览器不支持首绘计时，首绘耗时不可用，不能显示为0ms',
    }
  }

  const entries = options.entries === null ? null : options.entries ?? readPaintEntries(perf)
  if (entries === null) {
    return {
      supported: false,
      采样状态: SAMPLE_STATE_UNSUPPORTED,
      events: [],
      usable: false,
      reason: '无法读取绘制计时结果，不能显示为0ms',
    }
  }

  const mapped: PaintTimingEvent[] = []
  for (const entry of entries) {
    const rawName = String(entry?.name ?? '')
    const eventType = rawName === 'first-paint' ? 'FP' : rawName === 'first-contentful-paint' ? 'FCP' : ''
    if (!eventType) continue
    const raw = typeof entry.startTime === 'number' ? entry.startTime : NaN
    // 0 不是“瞬时首绘”，而是没有有效采样；保留 null，避免展示成0ms。
    const duration = Number.isFinite(raw) && raw > 0 ? raw : null
    mapped.push({ 事件类型: eventType, name: rawName, 首绘耗时: duration })
  }

  if (!mapped.length) {
    return {
      supported: true,
      采样状态: SAMPLE_STATE_BACKGROUND,
      events: [],
      usable: false,
      reason: '当前未产生首绘条目，页面可能仍在后台标签页，不能提交完整首绘',
    }
  }

  const usable = mapped.some((event) => event.首绘耗时 !== null && event.首绘耗时 > 0)
  return {
    supported: true,
    采样状态: usable ? SAMPLE_STATE_FOREGROUND : SAMPLE_STATE_INVALID,
    events: mapped,
    usable,
    reason: usable ? '已取得前台实测首绘' : '未取得有效首绘耗时，不能按0ms处理',
  }
}
