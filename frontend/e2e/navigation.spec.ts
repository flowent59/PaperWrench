import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 390, height: 844 } })

for (const locale of ['en', 'fr'] as const) {
  const text = locale === 'fr'
    ? { open: 'Ouvrir le menu', menu: 'Menu principal', close: 'Fermer', rules: 'Règles', rulesTitle: 'Règles enregistrées' }
    : { open: 'Open the menu', menu: 'Main menu', close: 'Close', rules: 'Rules', rulesTitle: 'Saved rules' }

  test(`the complete menu is available on a phone, from the keyboard: ${locale}`, async ({ page }) => {
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/v1/auth/me') return route.fulfill({ json: {
        user_id: 1, username: 'phone', display_name: 'Phone', expires_at: '2099-01-01T00:00:00Z',
        csrf_token: 'phone-csrf', locale,
      } })
      if (path === '/api/v1/rules') return route.fulfill({ json: [] })
      return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Not needed' } } })
    })
    await page.goto('/jobs')
    const open = page.getByRole('button', { name: text.open })
    const menu = page.getByRole('dialog', { name: text.menu })
    await expect(open).toBeVisible()

    await open.focus()
    await page.keyboard.press('Enter')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('link')).toHaveCount(18)
    // Whatever the number of steps, the keyboard never reaches the page behind.
    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(`document.activeElement === document.body
        || document.activeElement.closest('dialog') !== null`)).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(open).toBeFocused()

    await open.click()
    await menu.getByRole('button', { name: text.close }).click()
    await expect(open).toBeFocused()

    await open.click()
    await menu.getByRole('link', { name: text.rules, exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL('/rules')
    await expect(menu).toHaveCount(0)
    await expect(page.getByRole('heading', { name: text.rulesTitle })).toBeVisible()
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
  })
}
