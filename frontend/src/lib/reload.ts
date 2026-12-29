const KEY = 'paperwrench-reloaded-at'
const LOOP_MS = 60_000

/**
 * After an upgrade, a tab opened before it asks for screens that no longer
 * exist. Reloading gets the new ones; once only, so a real outage cannot loop.
 */
export function reloadOnceOnMissingFile(reload: () => void = () => window.location.reload()) {
  window.addEventListener('vite:preloadError', () => {
    try {
      if (Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) < LOOP_MS) return
      sessionStorage.setItem(KEY, String(Date.now()))
    } catch {
      return // Without storage a loop could not be detected: the page says so instead.
    }
    reload()
  })
}
