# Momentum Scanner

Momentum Scanner tracks US stocks across premarket, regular trading, after-hours, and overnight sessions. The standalone React app in `web/` fetches screener snapshots directly in the browser, applies your filters locally, stores settings per device in `localStorage`, and triggers in-app and optional webhook alerts.



## Scanner views & filters

The scanner shows the last successful results from IndexedDB while checking for fresh data. It polls only in visible tabs on weekdays from 4 a.m. to 8 p.m. Eastern. **Refresh** bypasses freshness checks for active requests.

- **Turnover**: Filters stocks using your configured price, session gain, volume, relative volume, free float, share/float turnover, and regular-hours support bounce settings.
  - **News** inside Turnover shows unique tickers across all scanner views and Turnover candidates with a catalyst or a headline in the past 36 hours.
- **Gainers**: Shows only stocks with market cap strictly above $50 billion, volume of at least 10 million shares, relative volume of at least 3×, and positive five-minute change, ranked by that change descending. This view ignores Turnover filters.
- **Dippers**: Applies the enabled Turnover filters, ranks matching stocks by percentage above the regular-session low and shows the closest 100. Outside regular hours it uses the latest regular close and low. A leading `* ` marks recent news (36 hours) or a catalyst.

When the filter panel is collapsed, a compact summary shows all currently active thresholds. You can toggle individual filters on/off or reset to defaults from the top bar. Tab counts follow each view’s selected result filter before text search. If no stocks pass every filter in Turnover, the results view lets you switch between **All filters** and **Price, gain & volume** candidates.

## Browser data cache

TanStack Query restores successful queries from IndexedDB, with a 10-day maximum age and one-second write throttling. Increase the buster in `web/src/cache.ts` when the cached format or scan logic changes. The app can still fetch data when browser storage is unavailable.

| Data | Weekdays 4 a.m.–8 p.m. ET | Other hours |
| --- | --- | --- |
| Scans and quotes | 20 seconds | 5 minutes |
| Headlines and catalysts by symbol | 5 minutes | 15 minutes |
| Current / completed session candles | 30 seconds / 7 days | 30 seconds / 7 days |
| Reference fields by listing | 24 hours | 24 hours |

- TradingView scanner POSTs include quotes and fundamentals. Views share identical in-flight payloads, and each view renders independently. The reference cache fills missing display fields after filtering.
- Overnight, the three Finsuba boards share the rate-limited Jina Reader queue. The TradingView enrichment POST needs their ticker list. Weekend pauses retain the last available scan.
- News loads progressively with up to six concurrent TradingView requests. Jina Reader is a fallback. Expanding a symbol also requests Finviz stories and visible Yahoo Finance charts through the same rate-limited reader.
- Browser-managed fonts and static assets, outbound links, notification webhooks and transient tick history are outside the query cache.

## Alerts & stock details

- **Match notifications**: New matches during active sessions (with a 10-minute cooldown per tab and ticker) play a Web Audio chime, display dismissible toast cards with key metrics (price, volume, relative volume, market cap, free float, and 5-minute gain), and trigger browser `Notification` popups when permitted.
- **External webhooks (optional)**: Configure `VITE_SLACK_WEBHOOK_URL` / `VITE_SMS_WEBHOOK_URL` at build time or set `momentum-scanner-slack-webhook` / `momentum-scanner-sms-webhook` in `localStorage` to forward alerts from the browser.
- **Fundamentals & charts**: Results include Overview, Prices, Sessions, Volume & float, and Signals column views (covering market cap, sector, analyst rating, P/E, EPS, dividend yield, 20-day EMA, and 14-day RSI). The second column shows a session sparkline. Multiple tickers can stay expanded across tab changes until closed or the page reloads. Expanding a ticker opens external links (Google Finance, Stock Analysis, TradingView), recent headlines, and a session sparkline.
- **News badges**: Fire and snowflake badges appear when a recent ticker headline (within 36 hours) describes a news-linked move matching the direction of the reported session change.
- **Sparklines**: Load available 5-minute Yahoo Finance history during premarket, regular trading, and after-hours, and plot live observed prices during overnight sessions.

## Market schedule & data sources

Scans follow the US market schedule from Sunday at 8 p.m. through Friday at 8 p.m. Eastern, subject to provider coverage:

- **Regular, premarket, and after-hours**: TradingView screener snapshots supply prices, volume, fundamentals, and technicals. Regular-hours support bounces use 5-minute bars against session or weekly lows; extended-hours sessions evaluate extended-hours lows and live scan ticks without blocking `Turnover` or `Gainers` matches when 5-minute bars are unavailable.
- **Overnight**: Prices and volume come from Finsuba leaderboards (fetched via Jina Reader), enriched with TradingView fundamentals and live scan tick momentum. Quotes may be delayed, and some overnight quotes lack trade timestamps or fundamentals.

## Releases

| Version | Open or install |
| --- | --- |
| Desktop | Open [v1-desktop.html](releases/v1-desktop.html) in a desktop browser. |
| Android tablet | Extract [v2-android-tablet.zip](releases/v2-android-tablet.zip) to an HTTPS static host. Open the URL in Chrome and choose **Install app** or **Add to Home screen**. |
| iPhone or iPad | Extract [v3-ios.zip](releases/v3-ios.zip) to an HTTPS static host. Open the URL in Safari and choose **Share → Add to Home Screen**. |

The mobile packages also run in the browser and register a service worker so the app shell can reopen offline after a successful online load. Quotes, sparklines, news, and scans require an internet connection.

## GitHub Pages

The browser-only app is published at [anoshf.github.io/scanner/](https://anoshf.github.io/scanner/).
The `anoshf/scanner` Pages repository calls [the deployment workflow](.github/workflows/deploy.yml) in `anoshf/marketscanner` to build the latest `main` from `web/`. Run **Deploy Momentum Scanner** from the Actions tab in `anoshf/scanner` to redeploy after a source update.

## Develop or rebuild (web)

```sh
npm --prefix web ci
npm --prefix web run dev
npm --prefix web run package
```

`npm --prefix web run package` builds `web/dist` and outputs the standalone desktop HTML and mobile PWA ZIPs into `releases/` (requires Node.js and the `zip` command).

## Local Python scanners (`v1` & `v2`)

The repository also includes local Python-backed scanner dashboards:

- **`v1/`**: Run `./v1/run.sh` to build `v1/web`, install `v1/requirements.txt` into `v1/.venv`, and start `v1/main.py` on `http://127.0.0.1:8765` with Slack alerts via `SLACK_WEBHOOK_URL`.
- **`v2/`**: Run `./v2/run.sh` to set up `v2/.venv` and `v2/web`, run the Python scanner API on port `8765`, and serve the Vite frontend on port `5173` (`--host 0.0.0.0`). Alert history is stored in `v2/.slack-alerts.sqlite3`, and notifications support:
  - **Slack**: `SLACK_WEBHOOK_URL`
  - **SMS**: `SMS_RECIPIENT`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
  - **Email**: `EMAIL_RECIPIENT`, `GMAIL_APP_PASSWORD` (and optional `GMAIL_USER`)
