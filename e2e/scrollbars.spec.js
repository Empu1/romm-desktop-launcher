const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  // Enough distinct platforms and games to overflow both axes.
  const platforms = Array.from({ length: 24 }, (_, i) => ({
    slug: `system-${i}`, name: `Test platform ${i}`,
  }));
  const roms = platforms.map(({ slug }, i) => ({
    id: i + 1, name: `Game ${i}`, platform_slug: slug,
  }));

  await page.route('**/*', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/': return route.fulfill({ path: 'public/index.html' });
      case '/library.js': return route.fulfill({ path: 'public/library.js' });
      case '/api/config': return route.fulfill({ json: { configured: true } });
      case '/api/status': return route.fulfill({ json: { state: 'idle' } });
      case '/api/library': return route.fulfill({ json: { platforms, roms } });
      default: return route.abort();
    }
  });
  await page.goto('http://launcher.test/');
  await expect(page.locator('#gameGrid .card')).toHaveCount(roms.length);
});

// Chromium's computed style for ::-webkit-scrollbar-thumb does not reliably
// reflect :hover. Sample the actual painted pixel at the center of the thumb.
async function pixelAt(page, x, y) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async base64 => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  }, png.toString('base64'));
}

function measureScrollbar(el, horizontal) {
  const rect = el.getBoundingClientRect();
  const size = horizontal ? el.clientWidth : el.clientHeight;
  const content = horizontal ? el.scrollWidth : el.scrollHeight;
  const thickness = horizontal ? rect.height - el.clientHeight : rect.width - el.clientWidth;
  const center = size * (size / content) / 2;

  // Resolve the theme's CSS colors to the same RGBA format as the screenshot.
  const color = variable => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = getComputedStyle(el).getPropertyValue(variable);
    ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  };
  return {
    x: Math.floor(horizontal ? rect.left + center : rect.right - thickness / 2),
    y: Math.floor(horizontal ? rect.bottom - thickness / 2 : rect.top + center),
    thickness,
    normal: color('--scrollbar-thumb'),
    hover: color('--accent-hover'),
    track: color('--scrollbar-track'),
  };
}

for (const [selector, horizontal] of [['#platformBar', true], ['main', false]]) {
  test(`${selector} scrollbar stays visible on hover and can be dragged`, async ({ page }) => {
    const scroller = page.locator(selector);
    const axis = horizontal ? 'scrollLeft' : 'scrollTop';
    await expect(scroller).toHaveJSProperty(axis, 0);
    const { x, y, thickness, normal, hover, track } = await scroller.evaluate(measureScrollbar, horizontal);
    expect(thickness).toBeGreaterThan(0);
    expect(normal).not.toEqual(track);
    expect(hover).not.toEqual(track);
    await expect.poll(() => pixelAt(page, x, y)).toEqual(normal);
    await page.mouse.move(x, y);
    await expect.poll(() => pixelAt(page, x, y)).toEqual(hover);

    await page.mouse.down();
    await expect.poll(() => pixelAt(page, x, y)).toEqual(hover);
    await page.mouse.move(x + (horizontal ? 100 : 0), y + (horizontal ? 0 : 100), { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => scroller.evaluate((el, axis) => el[axis], axis)).toBeGreaterThan(0);
  });
}
