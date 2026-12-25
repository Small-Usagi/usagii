#!/usr/bin/env node
/**
 * Opt-in WebKit drift smoke test against the local component kit (`?dev=kit`).
 *
 * Requires `playwright` (with WebKit installed) to be available in the environment:
 *   WEBKIT_SMOKE_URL=http://localhost:1420/?dev=kit node scripts/webkit-smoke.mjs
 */

const targetUrl = process.env.WEBKIT_SMOKE_URL ?? 'http://localhost:1420/?dev=kit';

let playwright;
try {
  playwright = await import('playwright');
} catch {
  console.error(
    'playwright is not installed in this workspace. Install it globally or in a temp dir with WebKit (`npx playwright install webkit`) and re-run.',
  );
  process.exit(2);
}

const browser = await playwright.webkit.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 30_000 });
  await page.waitForSelector('#root > *', { timeout: 15_000 });

  const checks = await page.evaluate(() => {
    const root = document.getElementById('root');
    const bodyStyle = getComputedStyle(document.body);
    return {
      rootHeight: root ? root.getBoundingClientRect().height : 0,
      fontSmoothing: bodyStyle.getPropertyValue('-webkit-font-smoothing').trim(),
      fontFamily: bodyStyle.fontFamily,
    };
  });

  if (checks.rootHeight < 400) {
    throw new Error(`WKWebView flex root collapsed: height=${checks.rootHeight}px`);
  }
  if (checks.fontSmoothing !== 'antialiased') {
    throw new Error(`Expected -webkit-font-smoothing: antialiased, got "${checks.fontSmoothing}"`);
  }
  if (errors.length > 0) {
    throw new Error(`Uncaught WebKit page errors:\n${errors.join('\n')}`);
  }

  console.log('WebKit smoke passed:', checks);
} finally {
  await browser.close();
}
