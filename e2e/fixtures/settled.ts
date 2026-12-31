import { expect, type Page } from "@playwright/test";

/**
 * The server streams a page as a hidden copy (`<div hidden id="S:0">` at the end of the body) that
 * React puts in place, or drops when the browser has already drawn the page itself, up to 300 ms
 * later. Until then every element can exist twice, and a strict locator refuses to choose. Nobody sees
 * the copy. This waits until it is gone.
 */
async function settled(page: Page): Promise<void> {
  await expect(page.locator('body > div[hidden][id^="S:"]')).toHaveCount(0);
}

/** The same page, whose `goto` and `reload` come back once the page is there only once. */
export function settling(page: Page): Page {
  const goto = page.goto.bind(page);
  const reload = page.reload.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await settled(page);
    return response;
  };
  page.reload = async (options) => {
    const response = await reload(options);
    await settled(page);
    return response;
  };
  return page;
}
