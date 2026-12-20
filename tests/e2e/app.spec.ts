import { expect, test } from '@playwright/test'

test('demo benchmark runs in the browser, streams events, and exports results', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Benchmark overview' })).toBeVisible()

  await page.getByRole('button', { name: 'New experiment' }).first().click()
  await expect(page.getByRole('heading', { name: 'New experiment' })).toBeVisible()

  await page.getByRole('button', { name: /Run demo/ }).click()

  // Live workspace with the clearly labeled demo badge
  await expect(page.getByText('Demo · mock provider')).toBeVisible({ timeout: 20_000 })

  // Genuine streamed activity from the SDK through the mock model
  const eventsMeta = page.getByText(/^\d+ events$/)
  await expect(eventsMeta).toBeVisible({ timeout: 20_000 })
  await expect
    .poll(async () => Number((await eventsMeta.textContent())?.split(' ')[0] ?? 0), { timeout: 30_000 })
    .toBeGreaterThan(0)

  // A real tool execution appears in the stream
  await expect(page.getByText('executed', { exact: true }).first()).toBeVisible({ timeout: 30_000 })

  // Export the current results as JSON through the real pipeline
  const downloadPromise = page.waitForEvent('download', { timeout: 15_000 })
  await page.getByRole('button', { name: /Download/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.json$/)

  // Stop if still running, then confirm the run is no longer active
  // The demo can finish between the enabled check and the click, so the
  // click is bounded and its outcome is not asserted.
  const stopButton = page.getByRole('button', { name: 'Stop' })
  if (await stopButton.isEnabled()) {
    await stopButton.click({ timeout: 5_000 }).catch(() => {})
  }
  await expect(stopButton).toBeDisabled({ timeout: 30_000 })

  // The experiment is persisted locally and visible in the overview table
  await page.getByRole('button', { name: 'Overview' }).click()
  await expect(page.getByText(/\[DEMO\]/).first()).toBeVisible({ timeout: 20_000 })

  // Failures explorer and context analysis pages render without crashing
  await page.getByRole('button', { name: 'Failures' }).click()
  await expect(page.getByRole('heading', { name: 'Failure explorer' })).toBeVisible()
  await page.getByRole('button', { name: 'Context analysis' }).click()
  await expect(page.getByRole('heading', { name: 'Context and compaction analysis' })).toBeVisible()
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(page.getByRole('heading', { name: 'Model comparison' })).toBeVisible()

  expect(pageErrors).toEqual([])
})
