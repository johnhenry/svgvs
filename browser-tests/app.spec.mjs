// app/index.html in a real browser, served the way `npm start` serves it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { withPage } from './helpers.mjs';

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function withApp(fn) {
  const port = await freePort();
  const server = spawn(process.execPath, [fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await Promise.race([
      once(server.stdout, 'data'), // it prints its address once it listens
      once(server, 'exit').then(([code]) => { throw new Error('scripts/serve.mjs exited with ' + code); }),
    ]);
    return await withPage(async (page) => {
      await page.goto(`http://127.0.0.1:${port}/app/`);
      return fn(page);
    });
  } finally {
    server.kill();
  }
}

/** Drag from the middle of a handle to a point of the picture, in user units. */
async function dragTo(page, handle, [x, y]) {
  const from = await handle.boundingBox();
  const stage = await page.locator('#stage').boundingBox();
  const [, , width, height] = (await page.locator('#overlay').getAttribute('viewBox')).split(' ').map(Number);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + (x / width) * stage.width, stage.y + (y / height) * stage.height, { steps: 5 });
  await page.mouse.up();
}

/** The selected cut's points, as the app writes them in its text field. */
async function points(page) {
  const v = (await page.locator('#pts').inputValue()).split(/[\s,]+/).map(Number);
  return Array.from({ length: v.length / 2 }, (_, i) => v.slice(2 * i, 2 * i + 2));
}

function near(actual, expected) {
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  actual.forEach((p, i) => p.forEach((v, k) => {
    assert.ok(Math.abs(v - expected[i][k]) < 1, `${JSON.stringify(actual)} is not near ${JSON.stringify(expected)}`);
  }));
}

/** Wait until the preview shows other pieces than `before`, all of them drawn; returns their addresses. */
async function newPieces(page, before) {
  const handle = await page.waitForFunction((old) => {
    const imgs = [...document.querySelectorAll('#result img')];
    const srcs = imgs.map((i) => i.src);
    return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0) && srcs.every((s) => !old.includes(s)) && srcs;
  }, before);
  return handle.jsonValue();
}

test('dragging a handle moves the cut and redraws the pieces', () => withApp(async (page) => {
  let pieces = await newPieces(page, []);
  near(await points(page), [[240, 0], [240, 320]]);

  await dragTo(page, page.getByRole('button', { name: 'Cut 1, point 1.' }), [120, 40]);
  near(await points(page), [[120, 40], [240, 320]]);
  pieces = await newPieces(page, pieces);

  // Dragging a "+" adds a point there, which bends the cut into a curve.
  await dragTo(page, page.getByRole('button', { name: 'Add a point to cut 1 here' }), [300, 160]);
  near(await points(page), [[120, 40], [300, 160], [240, 320]]);
  assert.match(await page.locator('#overlay .over').getAttribute('d'), /C/);
  await newPieces(page, pieces);
  assert.match(await page.locator('#status').textContent(), /^2 pieces\./);
}));
