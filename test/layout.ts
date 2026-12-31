/**
 * Every screen that a browser test reaches is measured here: at 375 and 320 px, everything folded out, as it is and with the
 * longest label we ever had, and nothing on it may be translated. The values are what people compare. A label once left them a column one letter wide.
 */
import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

const LONGEST = 'Your agent’s code (ask your agent for it)';
const { SHOTS } = process.env;
let shot = 0;

export async function look(page: Page, name: string, prefix = '') {
  const size = page.viewportSize()!;
  const at = `${SHOTS}/${prefix}${String(++shot).padStart(2, '0')}-${name}`;
  if (SHOTS) await page.screenshot({ path: `${at}.png`, fullPage: true });
  // Only what we unfold ourselves is folded again.
  const folded = await page.evaluate(() => [...document.querySelectorAll('details')].filter((d) => !d.open).map((d) => { d.open = true; d.dataset.test = '1'; }).length);
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: size.height });
    const faults = await page.evaluate((longest) => {
      const found: string[] = [];
      // A browser that translates would send the 24 words away and show others, which then stand on the paper.
      for (const e of [document.documentElement, ...document.body.querySelectorAll<HTMLElement>('*')]) if (e.translate) found.push(`<${e.tagName} id="${e.id}"> may be translated`);
      if (!document.querySelector('meta[name=google][content=notranslate]')) found.push('the page does not say notranslate');
      for (const e of document.querySelectorAll('textarea')) {
        const got = ['autocomplete', 'autocorrect', 'autocapitalize', 'spellcheck', 'writingsuggestions'].map((k) => e.getAttribute(k)).join();
        if (got !== 'off,off,none,false,false') found.push(`the field "${e.id}" lets the browser change or keep what is typed: ${got}`);
      }
      for (const e of document.querySelectorAll('#phrase, .choices')) if (getComputedStyle(e).userSelect !== 'none') found.push('the words can be selected');
      const measure = (how: string) => {
        if (document.documentElement.scrollWidth > innerWidth) found.push(`${how}: the page scrolls sideways`);
        for (const d of document.querySelectorAll('dd')) {
          const share = d.getBoundingClientRect().width / d.parentElement!.getBoundingClientRect().width;
          if (d.checkVisibility() && share < 0.4) found.push(`${how}: "${d.previousElementSibling?.textContent}" leaves its value ${Math.round(share * 100)}%`);
        }
      };
      measure('as it is');
      const labels = [...document.querySelectorAll('dt')].map((d) => [d, d.textContent] as const);
      for (const [d] of labels) d.textContent = longest;
      measure('longest label');
      for (const [d, text] of labels) d.textContent = text;
      return found;
    }, LONGEST);
    assert.deepEqual(faults, [], `${name} at ${width} px`);
  }
  if (SHOTS && folded) await page.screenshot({ path: `${at}-unfolded.png`, fullPage: true });
  await page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>('details[data-test]').forEach((d) => { d.open = false; delete d.dataset.test; }));
  await page.setViewportSize(size);
}
