import { expect, it, vi } from 'vitest'

import { reloadOnceOnMissingFile } from './reload'

it('reloads once when a screen is gone, then lets the page say so', () => {
  sessionStorage.clear()
  const reload = vi.fn()
  reloadOnceOnMissingFile(reload)
  window.dispatchEvent(new Event('vite:preloadError'))
  window.dispatchEvent(new Event('vite:preloadError'))
  expect(reload).toHaveBeenCalledOnce()
})
