import { startTracking, DEFAULT_HOST } from './posthog'

startTracking({
  key: import.meta.env.PUBLIC_POSTHOG_KEY,
  host: import.meta.env.PUBLIC_POSTHOG_HOST || DEFAULT_HOST,
  win: window,
  doc: document,
  load: async () => (await import('posthog-js')).default as any,
})
