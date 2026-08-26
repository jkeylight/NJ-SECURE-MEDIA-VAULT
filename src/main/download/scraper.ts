import { chromium } from 'playwright-extra';
import stealth from 'puppeteer-extra-plugin-stealth';

// Add stealth plugin to bypass Cloudflare/Captchas
chromium.use(stealth());

export class StealthScraper {
  private static instance: StealthScraper;
  
  private constructor() {}

  static getInstance(): StealthScraper {
    if (!StealthScraper.instance) {
      StealthScraper.instance = new StealthScraper();
    }
    return StealthScraper.instance;
  }

  async scrapeImages(url: string, proxy?: string): Promise<string[]> {
    const launchOptions: any = { headless: true };
    if (proxy) {
      launchOptions.proxy = { server: proxy };
    }

    const browser = await chromium.launch(launchOptions);
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await page.goto(url, { waitUntil: 'networkidle' });

      // Extract all image sources, including lazy-loaded
      const images = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('img'))
          .map(img => img.src || img.getAttribute('data-src'))
          .filter(src => src && src.startsWith('http')) as string[];
      });

      await browser.close();
      return [...new Set(images)]; // return unique images
    } catch (error) {
      await browser.close();
      console.error('Scraping failed:', error);
      return [];
    }
  }
}
