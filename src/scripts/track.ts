export type Params = Record<string, string | number | boolean | undefined>
export interface CaptureOptions { transport?: 'sendBeacon' }

export interface PostHogLike {
  init(key: string, options: Record<string, unknown>): unknown
  register(properties: Record<string, unknown>): void
  capture(event: string, properties?: Record<string, unknown>, options?: Record<string, unknown>): unknown
  opt_in_capturing(options?: { captureProperties?: Record<string, unknown> }): void
  has_opted_in_capturing(): boolean
  opt_out_capturing(): void
  reset?(): void
}

type Queued = [string, Params, CaptureOptions | undefined]
type Globals = {
  rtkTrack?: (name: string, params?: Record<string, unknown>) => unknown
  rtkVisitor?: () => { consent: { analytics: boolean } | null } | undefined
  __rtkPosthog?: PostHogLike
  __rtkPosthogQueue?: Queued[]
}

const QUEUE_LIMIT = 20
const g = globalThis as unknown as Globals

export function analyticsConsent(): boolean | null {
  try {
    const consent = g.rtkVisitor?.()?.consent
    return consent ? consent.analytics === true : null
  } catch {
    return null
  }
}

function optedIn(ph: PostHogLike): boolean {
  try {
    return ph.has_opted_in_capturing() === true
  } catch {
    return false
  }
}

export function capture(event: string, params: Params = {}, options?: CaptureOptions): void {
  try {
    const ph = g.__rtkPosthog
    if (ph && analyticsConsent() !== null) {
      if (optedIn(ph)) ph.capture(event, params, options)
      return
    }
    const queue = (g.__rtkPosthogQueue ??= [])
    if (queue.length < QUEUE_LIMIT) queue.push([event, params, options])
  } catch {}
}

export function flush(): void {
  const ph = g.__rtkPosthog
  const consent = analyticsConsent()
  if (!ph || consent === null) return
  const queued = g.__rtkPosthogQueue ?? []
  delete g.__rtkPosthogQueue
  if (!consent || !optedIn(ph)) return
  for (const [event, params, options] of queued) {
    try {
      ph.capture(event, params, options)
    } catch {}
  }
}

export function track(event: string, params: Params = {}, options?: CaptureOptions): void {
  try {
    Promise.resolve(g.rtkTrack?.(event, params)).catch(() => {})
  } catch {}
  capture(event, params, options)
}
