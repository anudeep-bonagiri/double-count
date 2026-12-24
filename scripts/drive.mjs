// Watches the cut play by itself on a running page, then starts over, drives the cut by hand and photographs it before, during and after.
// Usage: node scripts/drive.mjs [url] [out-prefix]
import { chromium } from "playwright-core";
const url = process.argv[2] ?? "http://localhost:5533/";
const out = process.argv[3] ?? "shots/drive";
const browser = await chromium.launch({ channel: "chrome", headless: true });
for (const [name, viewport, touch] of [["phone", { width: 390, height: 844 }, true], ["desktop", { width: 1280, height: 800 }, false]]) {
  const page = await browser.newPage({ viewport, hasTouch: touch, deviceScaleFactor: 1 });
  page.on("console", (m) => { if (m.type() === "error") console.log(`${name} console error: ${m.text()}`); });
  page.on("pageerror", (e) => console.log(`${name} page error: ${e.message}`));
  await page.goto(url);
  await page.waitForSelector('main[data-stage="ready"]', { timeout: 60000 });
  const read = () => page.$$eval(".win", (w) => w.map((x) => x.dataset.value).join(" / "));
  await page.waitForSelector(".line.red", { timeout: 20000 }); // the cut plays by itself, once
  await page.waitForTimeout(1500);
  console.log(`${name} by itself: ${await read()} | sign: ${await page.textContent(".says")}`);
  await page.screenshot({ path: `${out}.${name}.0-by-itself.png` });
  await page.click("#again"); // a hand on the page: from here the cut is the visitor's
  await page.waitForSelector('main[data-stage="ready"]');
  await page.waitForTimeout(2600);
  console.log(`${name} before: ${await read()} | plate: ${await page.textContent(".plate")}`);
  await page.screenshot({ path: `${out}.${name}.1-before.png` });
  const frames = [];
  await page.evaluate(() => { window.__f = []; let t = performance.now(); const f = (n) => { window.__f.push(n - t); t = n; requestAnimationFrame(f); }; requestAnimationFrame(f); });
  let box;
  for (;;) { // wait for the carton to be on the belt, well before the eye
    box = await page.locator("#run .body").boundingBox(); // the carton itself, without its cut tag
    if (box && box.x > 30 && box.x + box.width < viewport.width * 0.55) break;
    await page.waitForTimeout(50);
  }
  const x = box.x + box.width / 2 + 6;
  await page.mouse.move(x, box.y - 6);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 20, { steps: 3 });
  await page.mouse.move(x, box.y + 60, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${out}.${name}.2-cut.png` });
  await page.waitForSelector(".line.red", { timeout: 20000 });
  await page.waitForTimeout(1500);
  console.log(`${name} cut: ${await read()} | sign: ${await page.textContent(".says")} | plate: ${await page.textContent(".plate")}`);
  await page.screenshot({ path: `${out}.${name}.3-counted-twice.png` });
  await page.click(".knife");
  await page.waitForSelector(".line.green", { timeout: 20000 });
  await page.waitForTimeout(1500);
  console.log(`${name} fixed: ${await read()} | sign: ${await page.textContent(".says")}`);
  await page.screenshot({ path: `${out}.${name}.4-fixed.png` });
  const f = (await page.evaluate(() => window.__f)).slice(5);
  const slow = f.filter((d) => d > 25).length;
  console.log(`${name} frames: ${f.length}, median ${f.sort((a, b) => a - b)[f.length >> 1].toFixed(1)} ms, over 25 ms: ${slow}`);
  console.log(`${name} sideways scroll: ${await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)} px`);
  await page.close();
}
await browser.close();
