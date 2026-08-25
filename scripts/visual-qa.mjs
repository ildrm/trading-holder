import { mkdir } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const baseUrl = process.env.VISUAL_BASE_URL ?? 'http://127.0.0.1:8080/'
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD
if (!password) throw new Error('BOOTSTRAP_ADMIN_PASSWORD is required')
const outputDir = 'docs/design/renders'

await mkdir(outputDir, { recursive: true })

const browser = await chromium.launch({ headless: true })
const results = { consoleErrors: [], checks: {} }

async function preparePage(viewport, deviceScaleFactor = 1, email = 'reviewer@example.test') {
  const context = await browser.newContext({ viewport, deviceScaleFactor, colorScheme: 'light' })
  await context.addInitScript(() => {
    localStorage.setItem('madar.locale', 'fa')
    localStorage.setItem('madar.theme', 'light')
  })
  const page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') results.consoleErrors.push(message.text())
  })
  const login = await context.request.post(new URL('/api/v1/auth/login', baseUrl).toString(), {
    data: { organizationSlug: process.env.BOOTSTRAP_ORGANIZATION_SLUG ?? 'madar-dev', email, password },
  })
  if (!login.ok()) throw new Error(`Visual QA login failed for ${email}: ${login.status()}`)
  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  return { context, page }
}

const desktop = await preparePage({ width: 1600, height: 1000 })
await desktop.page.screenshot({ path: `${outputDir}/dashboard-fa-desktop.png` })
results.checks.desktop = await desktop.page.evaluate(() => ({
  dir: document.documentElement.dir,
  title: document.querySelector('h1')?.textContent,
  viewport: [window.innerWidth, window.innerHeight],
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  rows: document.querySelectorAll('tbody tr').length,
}))

await desktop.page.keyboard.press('Meta+K')
results.checks.commandPalette = await desktop.page.getByRole('dialog').isVisible()
await desktop.page.keyboard.press('Escape')

await desktop.page.getByRole('button', { name: 'سرمایه‌گذاران' }).click()
await desktop.page.locator('.workspace-section').waitFor()
await desktop.page.locator('.workspace-section[aria-busy="false"]').first().waitFor()
await desktop.page.screenshot({ path: `${outputDir}/investors-fa-desktop.png` })
results.checks.investors = await desktop.page.evaluate(() => ({
  title: document.querySelector('h1')?.textContent,
  rows: document.querySelectorAll('.workspace-table tbody tr').length,
  overflow: document.documentElement.scrollWidth - window.innerWidth,
}))

await desktop.page.getByRole('button', { name: 'اعلان‌ها' }).click()
await desktop.page.locator('.notification-center').waitFor()
await desktop.page.locator('.notification-center[aria-busy="false"]').waitFor()
results.checks.notifications = await desktop.page.locator('.notification-row').count()
await desktop.page.getByRole('button', { name: 'نمای کلی' }).click()
await desktop.page.locator('.dashboard-page').waitFor()

await desktop.page.locator('.action-row').first().click()
await desktop.page.waitForURL(/withdrawals/)
await desktop.page.locator('.withdrawal-page').waitFor()
await desktop.page.screenshot({ path: `${outputDir}/withdrawal-approval-fa-desktop.png` })
results.checks.withdrawal = await desktop.page.evaluate(() => ({
  title: document.querySelector('h1')?.textContent,
  approvalDisabled: document.querySelector('.approval-actions .button--primary')?.disabled,
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  calculationRows: document.querySelectorAll('.calculation-row').length,
}))

await desktop.page.getByPlaceholder('دلایل تصمیم خود را بنویسید…').fill('محاسبه و برنامه تأمین نقدینگی با نسخه سوم NAV بررسی شد.')
await desktop.page.getByRole('checkbox').check()
results.checks.approvalEnabled = await desktop.page.getByRole('button', { name: 'تأیید برداشت' }).isEnabled()

const languageSelect = desktop.page.locator('.language-select select')
await languageSelect.selectOption('en')
await desktop.page.locator('.withdrawal-page').waitFor()
results.checks.ltrSwitch = await desktop.page.evaluate(() => ({
  dir: document.documentElement.dir,
  language: document.documentElement.lang,
  title: document.querySelector('h1')?.textContent,
}))
await desktop.context.close()

const mobile = await preparePage({ width: 426, height: 923 }, 2)
await mobile.page.screenshot({ path: `${outputDir}/dashboard-fa-mobile.png` })
results.checks.mobile = await mobile.page.evaluate(() => ({
  dir: document.documentElement.dir,
  viewport: [window.innerWidth, window.innerHeight],
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  sidebarVisible: getComputedStyle(document.querySelector('.sidebar')).display !== 'none',
  mobileNavVisible: getComputedStyle(document.querySelector('.mobile-nav')).display !== 'none',
  ledgerRows: document.querySelectorAll('.portfolio-ledger__row').length,
}))
await mobile.context.close()

const portal = await preparePage({ width: 1366, height: 900 }, 1, 'investor@example.test')
await portal.page.locator('.portal-shell').waitFor()
await portal.page.screenshot({ path: `${outputDir}/investor-portal-fa-desktop.png` })
results.checks.portal = await portal.page.evaluate(() => ({
  dir: document.documentElement.dir,
  title: document.querySelector('h1')?.textContent,
  accounts: document.querySelectorAll('.portal-account-list article').length,
  overflow: document.documentElement.scrollWidth - window.innerWidth,
  depositAction: document.querySelector('.portal-action-card .button--primary')?.textContent,
}))
await portal.context.close()

await browser.close()
process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
