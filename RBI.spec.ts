import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

interface HolidayData {
  month: string;
  day: number;
  occasion: string;
}

interface AnalysisResult {
  totalHolidays: number;
  monthWithMostHolidays: string;
  longWeekends: number;
  longestStretch: number;
}

test.describe('RBI Bank Holidays Data Extraction', () => {
  // Increase timeout for slow network/site responses
  test.setTimeout(120000);
  let allHolidaysData: Map<string, HolidayData[]> = new Map();

  // Helper: attempt to select an option using several selectors, falling back to setting value via JS
  async function trySelectOption(page: any, selectors: string[], optionLabelOrValue: string, timeout = 5000): Promise<boolean> {
    for (const sel of selectors) {
      try {
        const locator = page.locator(sel).first();
        const count = await locator.count();
        if (count === 0) continue;

        // Try native selectOption with label and value
        try {
          const res = await locator.selectOption({ label: optionLabelOrValue }).catch(() => []);
          if (res && (Array.isArray(res) ? res.length > 0 : !!res)) return true;
        } catch {}

        try {
          const res2 = await locator.selectOption({ value: optionLabelOrValue }).catch(() => []);
          if (res2 && (Array.isArray(res2) ? res2.length > 0 : !!res2)) return true;
        } catch {}

        // If still not selected, try JS fallback: set option by matching visible text then dispatch change
        const handle = await locator.elementHandle();
        if (!handle) continue;
        const ok = await page.evaluate((el, opt) => {
          const select = el as HTMLSelectElement;
          const lowerOpt = (opt || '').toLowerCase();
          for (const option of Array.from(select.options)) {
            const text = (option.text || '').trim().toLowerCase();
            const val = (option.value || '').toLowerCase();
            if (text === lowerOpt || val === lowerOpt || text.includes(lowerOpt) || val.includes(lowerOpt)) {
              select.value = option.value;
              select.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            }
          }
          return false;
        }, handle, optionLabelOrValue).catch(() => false);

        if (ok) return true;
      } catch (err) {
        // ignore and try next selector
        continue;
      }
    }
    return false;
  }

  test('Extract RBI Bank Holidays for 2001', async ({ page }) => {
    // Navigate to RBI website with a fallback if networkidle times out
    try {
      await page.goto('https://www.rbi.org.in/', { waitUntil: 'networkidle', timeout: 60000 });
    } catch (err) {
      console.log('networkidle navigation failed, retrying with load:', err);
      await page.goto('https://www.rbi.org.in/', { waitUntil: 'load', timeout: 120000 });
    }

    // Scroll to bottom to find Bank Holidays link
    await page.evaluate(() => {
      window.scrollBy(0, document.body.scrollHeight);
    });

    // Wait for page to load and find Bank Holidays link
    await page.waitForTimeout(2000);

    // Directly navigate to the Bank Holidays page to avoid fragile click/selectors
    const holidaysUrl = 'https://rbi.org.in/Scripts/HolidayMatrixDisplay.aspx';
    await page.goto(holidaysUrl, { waitUntil: 'networkidle', timeout: 120000 });
    const workingPage: any = page;

    // Extract holidays for Mumbai and Srinagar
    const regions = ['Mumbai', 'Srinagar'];
    const holidaysByRegion: Map<string, HolidayData[]> = new Map();

    for (const region of regions) {
      console.log(`\n========== Processing ${region} ==========`);

      // Select Regional Office using exact select id on the page
      try {
        const officeValue = await page.evaluate((region) => {
          const sel = document.querySelector('#drRegionalOffice') as HTMLSelectElement | null;
          if (!sel) return null;
          for (const opt of Array.from(sel.options)) {
            if ((opt.text || '').trim().toLowerCase() === region.toLowerCase()) return opt.value;
          }
          return null;
        }, region);

        if (officeValue) {
          await page.selectOption('#drRegionalOffice', officeValue);
        } else {
          console.log('Regional office option not found for:', region);
        }
      } catch (err) {
        console.log('Error selecting regional office:', err);
      }

      // Select Month (All Months)
      // Select Month: choose "All Months" which has value '0' on this page
      try {
        await page.selectOption('#drMonth', '0');
      } catch (err) {
        // fallback to helper
        await trySelectOption(page, ['select[name*="month"]', 'select[id*="month"]'], 'All Months');
      }

      // Select Year (2001)
      // Select Year: try to pick 2001 if available, otherwise leave the default
      try {
        const yearValue = await page.evaluate(() => {
          const sel = document.querySelector('#drYear') as HTMLSelectElement | null;
          if (!sel) return null;
          for (const opt of Array.from(sel.options)) {
            if ((opt.text || '').trim() === '2001' || (opt.value || '').trim() === '2001') return opt.value;
          }
          return null;
        });
        if (yearValue) {
          await page.selectOption('#drYear', yearValue);
        } else {
          console.log('Year 2001 not available in selector; leaving default year');
        }
      } catch (err) {
        console.log('Error selecting year:', err);
      }

      // Click GO button
      const goButton = page.locator('button:has-text("GO"), input[type="submit"]:has-text("GO"), button:has-text("Go")').first();
      await goButton.click();

      // Wait for table to load
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1500);

      // Extract table data from the working page
      // Save working page reference globally so we can dump HTML later
      (globalThis as any).currentHolidayPage = workingPage;
      const holidays = await extractHolidayTable(workingPage);
      holidaysByRegion.set(region, holidays);

      console.log(`${region}: ${holidays.length} holidays found`);
    }

    // Save data to file and perform analysis
    await saveAndAnalyzeData(holidaysByRegion);
  });

  async function extractHolidayTable(page: any): Promise<HolidayData[]> {
    const holidays: HolidayData[] = [];

    const monthOrder: { [key: string]: number } = {
      'January': 1, 'February': 2, 'March': 3, 'April': 4, 'May': 5, 'June': 6,
      'July': 7, 'August': 8, 'September': 9, 'October': 10, 'November': 11, 'December': 12,
      'Jan': 1, 'Feb': 2, 'Mar': 3, 'Apr': 4, 'Jun': 6, 'Jul': 7, 'Aug': 8, 'Sep': 9, 'Sept': 9, 'Oct': 10, 'Nov': 11, 'Dec': 12
    };

    function normalizeMonthName(input: string): string | null {
      if (!input) return null;
      const s = input.trim();
      for (const name of Object.keys(monthOrder)) {
        if (s.toLowerCase().startsWith(name.toLowerCase())) return name.length > 3 ? name : Object.keys(monthOrder).find(k => k === name) || name;
      }
      // try matching full names inside string
      for (const name of Object.keys(monthOrder)) {
        if (s.toLowerCase().includes(name.toLowerCase())) return name;
      }
      return null;
    }

    try {
      // Wait for table to be visible
      await page.waitForSelector('table', { timeout: 5000 }).catch(() => null);

      // Get all table rows (include th rows too)
      const rows = await page.locator('table tbody tr, table tr').all();

      console.log(`Found ${rows.length} rows in table`);

      let currentMonth: string | null = null;
      for (const row of rows) {
        // if this row contains a header with month name, update currentMonth
        const thCount = await row.locator('th').count();
        if (thCount > 0) {
          // try to read the month from .dop_header or th text
          const headerText = (await row.locator('th .dop_header').first().textContent().catch(() => null)) || (await row.locator('th').first().textContent().catch(() => null)) || '';
          const found = normalizeMonthName(headerText);
          if (found) {
            currentMonth = found;
            continue; // header row, proceed to next
          }
        }

        // get data cells
        const cellLocators = await row.locator('td').all();
        const cellTexts = [] as string[];
        for (const c of cellLocators) {
          const t = await c.textContent();
          cellTexts.push((t || '').trim());
        }

        if (cellTexts.length === 0) continue;

        let month: string | null = null;
        let day: number | null = null;
        let occasion = '';

        if (cellTexts.length >= 2) {
          // typical row: <td>day</td><td>occasion</td><td>icon</td>
          day = (() => {
            const m = cellTexts[0].match(/(\d{1,2})/);
            return m ? parseInt(m[1], 10) : null;
          })();
          occasion = cellTexts[1];
          month = currentMonth;
        } else if (cellTexts.length === 1) {
          // single-cell row may contain date and occasion combined
          const txt = cellTexts[0];
          const parts = txt.split(/[-—–,:]/).map(p => p.trim()).filter(Boolean);
          if (parts.length >= 2) {
            const datePart = parts[0];
            const dMatch = datePart.match(/(\d{1,2})/);
            const mName = normalizeMonthName(datePart);
            if (dMatch) day = parseInt(dMatch[1], 10);
            if (mName) month = mName;
            occasion = parts.slice(1).join(' - ');
          } else {
            const dMatch = txt.match(/(\d{1,2})/);
            if (dMatch) day = parseInt(dMatch[1], 10);
            month = month || currentMonth;
            occasion = txt.replace(/.*(\d{1,2}).*/,'').trim();
          }
        }

        if (!month) month = currentMonth;
        if (month && day && !isNaN(day) && day > 0 && day <= 31) {
          holidays.push({ month, day, occasion: occasion || '' });
        }
      }
    } catch (error) {
      console.log(`Error extracting table: ${error}`);
    }

    return holidays;
  }

  async function saveAndAnalyzeData(holidaysByRegion: Map<string, HolidayData[]>) {
    const outputPath = path.join(__dirname, '../output', 'RBI_Bank_Holidays_2001.txt');

    // Create output directory if it doesn't exist
    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    let fileContent = '';
    const allAnalysis: Map<string, AnalysisResult> = new Map();

    // Process each region
    for (const [region, holidays] of holidaysByRegion) {
      fileContent += `\n${'='.repeat(60)}\n`;
      fileContent += `REGIONAL OFFICE: ${region}\n`;
      fileContent += `${'='.repeat(60)}\n\n`;
      fileContent += 'Month,Day,Occasion\n';

      // Sort holidays by month and day
      const sortedHolidays = sortHolidaysByMonthAndDay(holidays);

      for (const holiday of sortedHolidays) {
        fileContent += `${holiday.month},${holiday.day},${holiday.occasion}\n`;
      }

      // Perform analysis
      const analysis = analyzeHolidays(sortedHolidays);
      allAnalysis.set(region, analysis);

      fileContent += `\n--- ANALYSIS ---\n`;
      fileContent += `Total Holidays: ${analysis.totalHolidays}\n`;
      fileContent += `Month with Highest Holidays: ${analysis.monthWithMostHolidays}\n`;
      fileContent += `Number of Long Weekends: ${analysis.longWeekends}\n`;
      fileContent += `Longest Stretch of Holidays: ${analysis.longestStretch} days\n`;
    }

    // Write to file
    fs.writeFileSync(outputPath, fileContent, 'utf-8');
    // Also save the current page HTML for inspection if available
    try {
      const pageHtml = await (globalThis as any).currentHolidayPage?.content?.();
      if (pageHtml) {
        const htmlPath = path.join(__dirname, '../output', 'holiday_page.html');
        fs.writeFileSync(htmlPath, pageHtml, 'utf-8');
        console.log(`Saved page HTML to: ${htmlPath}`);
      }
    } catch (err) {
      // ignore
    }
    console.log(`\nData saved to: ${outputPath}`);

    // Print summary
    console.log('\n========== SUMMARY ==========');
    for (const [region, analysis] of allAnalysis) {
      console.log(`\n${region}:`);
      console.log(`  Total Holidays: ${analysis.totalHolidays}`);
      console.log(`  Month with Most Holidays: ${analysis.monthWithMostHolidays}`);
      console.log(`  Long Weekends (3+ days): ${analysis.longWeekends}`);
      console.log(`  Longest Holiday Stretch: ${analysis.longestStretch} days`);
    }
  }

  function sortHolidaysByMonthAndDay(holidays: HolidayData[]): HolidayData[] {
    const monthOrder: { [key: string]: number } = {
      'January': 1, 'February': 2, 'March': 3, 'April': 4, 'May': 5, 'June': 6,
      'July': 7, 'August': 8, 'September': 9, 'October': 10, 'November': 11, 'December': 12
    };

    return holidays.sort((a, b) => {
      const monthCompare = (monthOrder[a.month] || 13) - (monthOrder[b.month] || 13);
      if (monthCompare === 0) {
        return a.day - b.day;
      }
      return monthCompare;
    });
  }

  function analyzeHolidays(holidays: HolidayData[]): AnalysisResult {
    // Calculate total holidays
    const totalHolidays = holidays.length;

    // Find month with most holidays
    const monthCounts: { [key: string]: number } = {};
    holidays.forEach(h => {
      monthCounts[h.month] = (monthCounts[h.month] || 0) + 1;
    });

    let monthWithMostHolidays = '';
    let maxHolidays = 0;
    for (const [month, count] of Object.entries(monthCounts)) {
      if (count > maxHolidays) {
        maxHolidays = count;
        monthWithMostHolidays = month;
      }
    }

    // Calculate long weekends and longest stretch
    const { longWeekends, longestStretch } = calculateWeekends(holidays);

    return {
      totalHolidays,
      monthWithMostHolidays,
      longWeekends,
      longestStretch
    };
  }

  function calculateWeekends(holidays: HolidayData[]): { longWeekends: number; longestStretch: number } {
    // Convert holidays to dates in 2001
    const monthMap: { [key: string]: number } = {
      'January': 0, 'February': 1, 'March': 2, 'April': 3, 'May': 4, 'June': 5,
      'July': 6, 'August': 7, 'September': 8, 'October': 9, 'November': 10, 'December': 11
    };

    const holidayDates: Date[] = holidays.map(h => new Date(2001, monthMap[h.month], h.day));
    holidayDates.sort((a, b) => a.getTime() - b.getTime());

    // Create a set of non-working days (holidays + weekends)
    const nonWorkingDays = new Set<string>();

    // Add holidays
    holidayDates.forEach(date => {
      nonWorkingDays.add(date.toISOString().split('T')[0]);
    });

    // Add weekends (Saturdays and Sundays)
    for (let month = 0; month < 12; month++) {
      for (let day = 1; day <= 31; day++) {
        const date = new Date(2001, month, day);
        if (date.getMonth() !== month) break; // Invalid date for this month

        const dayOfWeek = date.getDay();
        if (dayOfWeek === 0 || dayOfWeek === 6) { // Sunday or Saturday
          nonWorkingDays.add(date.toISOString().split('T')[0]);
        }
      }
    }

    // Calculate long weekends (3+ consecutive non-working days)
    let longWeekendCount = 0;
    let longestStretch = 0;
    let currentStretchLength = 0;

    const sortedDates = Array.from(nonWorkingDays).sort();

    for (let i = 0; i < sortedDates.length; i++) {
      if (i === 0) {
        currentStretchLength = 1;
      } else {
        const prevDate = new Date(sortedDates[i - 1]);
        const currentDate = new Date(sortedDates[i]);
        const dayDiff = (currentDate.getTime() - prevDate.getTime()) / (1000 * 60 * 60 * 24);

        if (dayDiff === 1) {
          currentStretchLength++;
        } else {
          if (currentStretchLength >= 3) {
            longWeekendCount++;
            longestStretch = Math.max(longestStretch, currentStretchLength);
          }
          currentStretchLength = 1;
        }
      }
    }

    // Check the last stretch
    if (currentStretchLength >= 3) {
      longWeekendCount++;
      longestStretch = Math.max(longestStretch, currentStretchLength);
    }

    return { longWeekends: longWeekendCount, longestStretch };
  }
});
