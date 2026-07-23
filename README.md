# RBI Bank Holidays Scraper

This repository contains the `tests/RBI.spec.ts` Playwright test script. It scrapes the RBI Bank Holidays page and saves the extracted holidays data into a text file.

## What this script does

- Opens the RBI Bank Holidays page.
- Selects the Mumbai and Srinagar regional offices.
- Parses the holiday table by month and date.
- Writes the results to `output/RBI_Bank_Holidays_2001.txt`.
- Saves the page HTML to `output/holiday_page.html` for debugging.


## Setup

Install dependencies with:

```bash
npm install
```

## Run the RBI scraper test

Run the specific script using:

```bash
npx playwright test tests/RBI.spec.ts -g "RBI Bank Holidays Data Extraction"
```

## Generated output

The scraper writes data to:

- `output/RBI_Bank_Holidays_2001.txt`

Also saves:

- `output/holiday_page.html`

## Notes

- Keep `package-lock.json` in source control for dependency consistency.
- `node_modules/` should not be committed.
- The script uses TypeScript and Node.js built-in modules like `fs` and `path`.
