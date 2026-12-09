import { expect, test, type Page } from '@playwright/test';
import { ORIGIN, serveApp, type MockState } from './app';

// Viewport smoke test (task 8.3, Req 22.1): no screen scrolls horizontally
// at 360×640 or 430×932 (one Playwright project per size). It walks the
// splash view, Start, Moderator review, Build (empty and full), Replay,
// Result (success with leaderboard, Awards and the comment preview, then a
// failure with the saving banner), Ghost boats and a ghost Replay.

type OverflowReport = {
  innerWidth: number;
  clientWidth: number;
  docScrollWidth: number;
  bodyScrollWidth: number;
  /** Visible elements reaching past the viewport edge (clipped by overflow-x-hidden). */
  outside: string[];
};

function measureOverflow(): OverflowReport {
  const doc = document.documentElement;
  const width = doc.clientWidth;
  const outside: string[] = [];

  /** True when an ancestor scrolls horizontally on purpose. */
  const inScroller = (el: Element): boolean => {
    for (let p = el.parentElement; p !== null && p !== document.body; p = p.parentElement) {
      const x = getComputedStyle(p).overflowX;
      if (x === 'auto' || x === 'scroll') return true;
    }
    return false;
  };

  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (rect.right <= width + 0.5 && rect.left >= -0.5) continue;
    if (inScroller(el)) continue;
    const label = el.getAttribute('aria-label') ?? el.textContent ?? '';
    outside.push(
      `<${el.tagName.toLowerCase()}> "${label.trim().slice(0, 40)}" ` +
        `left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)}`
    );
    if (outside.length >= 8) break;
  }

  return {
    innerWidth: window.innerWidth,
    clientWidth: width,
    docScrollWidth: doc.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    outside,
  };
}

async function expectNoHorizontalOverflow(page: Page, screen: string): Promise<void> {
  const expected = page.viewportSize()?.width;
  const report = await page.evaluate(measureOverflow);
  const detail = `${screen}: ${JSON.stringify(report, null, 2)}`;
  // The page was not zoomed out to fit wider content.
  expect(report.innerWidth, detail).toBe(expected);
  expect(report.docScrollWidth, detail).toBeLessThanOrEqual(report.clientWidth);
  expect(report.bodyScrollWidth, detail).toBeLessThanOrEqual(report.clientWidth);
  expect(report.outside, detail).toEqual([]);
}

function cell(page: Page, row: number, col: number) {
  return page.getByRole('button', { name: new RegExp(`^Row ${row}, column ${col}:`) });
}

/** Level 1 Reference_Solution, as in the component tests. */
async function buildReferenceRaft(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Barrel/ }).click();
  for (const col of [3, 4, 5]) await cell(page, 1, col).click();
  await page.getByRole('button', { name: /^Plank/ }).click();
  for (const col of [3, 4, 5]) await cell(page, 2, col).click();
  await page.getByRole('button', { name: 'Bunny 1' }).click();
  await cell(page, 3, 3).click();
  await cell(page, 3, 5).click();
}

/** One plank carrying one bunny: too heavy for its buoyancy, so it fails. */
async function buildSinkingRaft(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Plank/ }).click();
  await cell(page, 1, 1).click();
  await page.getByRole('button', { name: 'Bunny 1' }).click();
  await cell(page, 2, 1).click();
}

test('no screen scrolls horizontally', async ({ page, context }) => {
  const state: MockState = { failSubmit: false };
  await serveApp(context, state);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await test.step('splash', async () => {
    await page.goto(`${ORIGIN}/splash.html`);
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'splash');
  });

  await page.goto(`${ORIGIN}/game.html`);

  await test.step('start', async () => {
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
    await expect(page.getByText('Wobbly Barrel Boat No 99').first()).toBeVisible();
    await expectNoHorizontalOverflow(page, 'start');
  });

  await test.step('moderator review', async () => {
    await page.getByRole('button', { name: 'Moderator review' }).click();
    await expect(page.getByRole('list', { name: 'Reported boats' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'moderator review');
    await page.getByRole('button', { name: 'Back' }).click();
  });

  await test.step('build', async () => {
    await page.getByRole('button', { name: 'Play' }).click();
    await expect(page.getByRole('group', { name: /^Build grid/ })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'build (empty)');
    await buildReferenceRaft(page);
    await expect(page.getByRole('button', { name: 'Launch!' })).toBeEnabled();
    await expectNoHorizontalOverflow(page, 'build (full raft)');
  });

  await test.step('replay', async () => {
    await page.getByRole('button', { name: 'Launch!' }).click();
    const skip = page.getByRole('button', { name: 'Skip replay and show the result' });
    await expect(skip).toBeVisible();
    await expectNoHorizontalOverflow(page, 'replay');
    await skip.click();
  });

  await test.step('result (success)', async () => {
    await expect(page.getByRole('heading', { name: 'Made it across!' })).toBeVisible();
    await expect(page.getByText(/very_long_username20/).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, 'result (success)');
  });

  await test.step('comment preview', async () => {
    await page.getByRole('button', { name: /Comment my result/ }).click();
    await expect(page.getByRole('group', { name: 'Confirm comment' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'comment preview');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  await test.step('ghost boats', async () => {
    await page.getByRole('button', { name: /Ghost boats/ }).click();
    await expect(page.getByRole('list', { name: 'Ghost boats' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'ghost boats');
    await page.getByRole('button', { name: 'Watch Wobbly Barrel Boat No 99' }).click();
    const skip = page.getByRole('button', { name: 'Skip replay and show the result' });
    await expect(skip).toBeVisible();
    await expectNoHorizontalOverflow(page, 'ghost replay');
    await skip.click();
    await expect(page.getByRole('list', { name: 'Ghost boats' })).toBeVisible();
    await page.getByRole('button', { name: 'Back' }).click();
  });

  await test.step('result (failure, saving unavailable)', async () => {
    state.failSubmit = true;
    await page.getByRole('button', { name: 'Retry' }).click();
    await page.getByRole('button', { name: 'Clear' }).click();
    await page.getByRole('button', { name: 'Yes, clear' }).click();
    await buildSinkingRaft(page);
    await page.getByRole('button', { name: 'Launch!' }).click();
    await page.getByRole('button', { name: 'Skip replay and show the result' }).click();
    await expect(page.getByRole('heading', { name: 'Voyage failed' })).toBeVisible();
    await expect(page.getByText(/Saving is temporarily unavailable/).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, 'result (failure)');
  });

  expect(errors).toEqual([]);
});
