// Run against a disposable DSH Web host with this plugin installed.
// DSH_TEST_URL supplies its launch URL; PLAYWRIGHT_MODULE can reuse an existing install.
// Only this fresh browser context receives source/metadata/layout fixtures.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const testUrl = process.env.DSH_TEST_URL
assert(testUrl, 'Set DSH_TEST_URL to the disposable host launch URL')
const modulePath = process.env.PLAYWRIGHT_MODULE
const playwright = await import(modulePath && path.isAbsolute(modulePath)
  ? pathToFileURL(modulePath).href : modulePath || 'playwright')
const { chromium } = playwright.default || playwright
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const seam = '.filter(id => !subagentIds.has(id) && (rows[id] !== undefined || titles.has(id)))'
assert(source.includes(seam), 'Update the browser-only metadata fixture seam')
const fixtureSource = source.replace(seam, '.filter(() => true)')
const report = { scope: 'Checkout source on a real DSH host; browser-only fixtures; native mouse.wheel', counts: [], errors: [], routeErrors: [] }
const safe = error => String(error).split('\n')[0].split(testUrl).join('[DSH_TEST_URL]')
  .replace(/([?&]token=)[^\s"']+/g, '$1[redacted]')
const browser = await chromium.launch({ headless: true, ...(process.env.DSH_TEST_BROWSER_CHANNEL ? { channel: process.env.DSH_TEST_BROWSER_CHANNEL } : {}) })
let injected = 0
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  await context.route('**/plugins/**', async route => {
    if (!route.request().url().includes('dsh-watchlist/client.js')) return route.continue()
    try {
      const response = await route.fetch({ timeout: 90000, maxRetries: 2 })
      const body = await response.text()
      const moduleStart = /window\.__ModuleLoader__\.load\(\{\s*id:\s*['"]@hongcha-dsh\/dsh-watchlist['"]/.exec(body)
      assert(moduleStart, 'Watchlist module missing from the host response')
      const next = body.indexOf('window.__ModuleLoader__.load(', moduleStart.index + moduleStart[0].length)
      const end = next === -1 ? body.length : next
      await route.fulfill({ response, body: body.slice(0, moduleStart.index) + fixtureSource + ';\n' + body.slice(end) })
      injected++
    } catch (error) {
      report.routeErrors.push(safe(error))
      await route.abort()
    }
  })
  await context.addInitScript(() => {
    if (!localStorage.getItem('dsh-watchlist:v1')) localStorage.setItem('dsh-watchlist:v1', JSON.stringify({
      ids: Array.from({ length: 10 }, (_, i) => 'watchlist-scroll-fixture-' + i), unread: [], order: {}, pinned: true,
    }))
  })
  const page = await context.newPage()
  page.on('pageerror', error => report.errors.push(safe(error)))
  const geometry = () => page.evaluate(() => {
    const panel = document.querySelector('.dshwl-panel')
    const list = document.querySelector('.dshwl-list')
    const region = document.querySelector('[data-dshwl-shared]')
    const viewport = document.querySelector('[data-sidebar-scrollport]')
    const workspace = document.querySelector('[data-slot="sidebar.workspaces"]')
    const workspaceList = document.querySelector('[data-sidebar-list-area]')
    const rect = element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, height: r.height, bottom: r.bottom } }
    return {
      rows: document.querySelectorAll('.dshwl-row').length,
      panel: panel && rect(panel),
      list: list && { height: list.clientHeight, content: list.scrollHeight, top: list.scrollTop },
      region: region && { ...rect(region), top: region.scrollTop },
      nav: viewport && { top: viewport.scrollTop },
      workspace: workspace && rect(workspace),
      workspaceList: workspaceList && { top: workspaceList.scrollTop },
      pin: document.querySelector('.dshwl-pin')?.getAttribute('aria-pressed'),
      mounted: !!region && region.contains(panel),
    }
  })
  const settle = () => page.waitForTimeout(200)
  const ready = async count => {
    await page.waitForFunction(n => document.querySelectorAll('.dshwl-row').length === n
      && !!document.querySelector('[data-dshwl-shared]>.dshwl-mount'), count)
    await settle()
  }
  const wheel = async (y, delta) => {
    const r = await page.locator('[data-dshwl-shared]').boundingBox()
    await page.mouse.move(r.x + 80, y)
    await page.mouse.wheel(0, delta)
    await settle()
  }
  const fullList = g => {
    assert(g.mounted, 'Watch and workspace must share a parent scroller')
    if (g.list) {
      assert(g.list.content <= g.list.height + 1, 'Watch list must have no internal overflow')
      assert.equal(g.list.top, 0)
      assert(g.panel.height > g.rows * 30, 'Watch rows must retain their natural height')
    }
  }
  await page.goto(testUrl, { waitUntil: 'domcontentloaded' })
  await ready(10)
  assert(injected > 0, 'The checkout source must actually run in the browser')
  await page.evaluate(() => {
    const fixture = document.createElement('div')
    fixture.style.height = '800px'
    fixture.textContent = 'Workspace scroll fixture'
    document.querySelector('[data-sidebar-list-area]').append(fixture)
  })
  report.before = await geometry()
  fullList(report.before)
  await wheel(report.before.panel.y + 80, 240)
  report.watchWheel = await geometry()
  assert(report.watchWheel.region.top > 0, 'Wheel over watch must scroll the common region')
  for (const part of ['panel', 'workspace']) assert(Math.abs(report.watchWheel[part].y
    - report.before[part].y + report.watchWheel.region.top) < 2, part + ' must move with the common region')
  assert.equal(report.watchWheel.list.top, 0)
  const y = Math.min(report.watchWheel.region.bottom - 30, Math.max(report.watchWheel.region.y + 10, report.watchWheel.workspace.y + 15))
  await wheel(y, 160)
  report.workspaceWheel = await geometry()
  assert(report.workspaceWheel.region.top > report.watchWheel.region.top, 'Workspace wheel must scroll the same region')
  assert.equal(report.workspaceWheel.workspaceList.top, 0)
  await wheel(report.workspaceWheel.region.y + 100, -2400)
  assert.equal((await geometry()).region.top, 0)
  for (const count of [0, 3, 6, 10, 50]) {
    await page.evaluate(n => localStorage.setItem('dsh-watchlist:v1', JSON.stringify({
      ids: Array.from({ length: n }, (_, i) => 'watchlist-scroll-fixture-' + i), unread: [], order: {}, pinned: true,
    })), count)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await ready(count)
    const g = await geometry()
    fullList(g)
    report.counts.push({ count, panelHeight: g.panel.height })
  }
  await page.setViewportSize({ width: 1440, height: 540 })
  await settle()
  const short = await geometry()
  await wheel(short.region.y + 80, 300)
  report.short = await geometry()
  fullList(report.short)
  assert(report.short.region.top > 0)
  await page.setViewportSize({ width: 900, height: 700 })
  await settle()
  assert.equal(await page.locator('.dshwl-panel').isVisible(), false)
  await page.setViewportSize({ width: 1440, height: 900 })
  await ready(50)
  await page.evaluate(() => { document.querySelector('[data-dshwl-shared]').scrollTop = 0 })
  report.stage = 'collapse sidebar'
  await page.locator('[data-sidebar-toggle]:visible').first().click({ timeout: 5000 })
  await settle()
  assert.equal(await page.locator('.dshwl-panel').isVisible(), false)
  report.stage = 'expand sidebar'
  await page.locator('[data-sidebar-toggle]:visible').first().click({ timeout: 5000 })
  await ready(50)
  fullList(await geometry())
  report.collapseExpand = true
  report.stage = 'unpin and repin'
  await page.locator('.dshwl-pin').click({ timeout: 5000 })
  await settle()
  const unpinned = await geometry()
  await wheel(Math.max(200, unpinned.panel.y + 80), 240)
  report.unpinned = await geometry()
  assert.equal(report.unpinned.pin, 'false')
  assert(report.unpinned.nav.top > unpinned.nav.top)
  assert.equal(report.unpinned.list.top, 0)
  await wheel(report.unpinned.region.y + 300, -2400)
  await page.locator('.dshwl-pin').click({ timeout: 5000 })
  await settle()
  report.repinned = await geometry()
  assert.equal(report.repinned.pin, 'true')
  fullList(report.repinned)
  assert.equal(report.errors.length, 0, 'Browser JavaScript errors')
  assert.equal(report.routeErrors.length, 0, 'Source injection errors')
  report.stage = 'complete'
  report.passed = true
} catch (error) {
  report.passed = false
  report.failure = safe(error)
  process.exitCode = 1
} finally {
  await browser.close()
  console.log(JSON.stringify(report, null, 2))
}
