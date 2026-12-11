# Momentum Scanner

Momentum Scanner tracks US stocks across premarket, regular trading, after-hours, and overnight sessions. The standalone React app in `web/` fetches screener snapshots directly in the browser, applies your filters locally, stores settings per device in `localStorage`, and triggers in-app and optional webhook alerts.


## Scanner views & filters

The web scanner polls every 15 seconds across three views:

- **Turnover**: Filters stocks using your configured price, session gain, volume, relative volume, free float, share/float turnover, and regular-hours support bounce settings.
- **Gainers**: Scans a `$2`–`$1,500` price range with your enabled gain, volume, relative volume, float, and turnover filters, requiring positive 5-minute/session momentum and sorting by session gain.
- **Dipped**: Scans the `$2`–`$1,500` price range for stocks bouncing near daily or weekly support with bullish short-term momentum (1-minute green candle confirmation and MACD/EMA20 alignment).

When the filter panel is collapsed, a compact summary shows all currently active thresholds. You can toggle individual filters on/off or reset to defaults from the top bar. If no stocks pass every filter, the results view lets you switch between **All filters** and **Price, gain & volume** candidates.

## Alerts & stock details

- **Match notifications**: New matches during active sessions (with a 10-minute cooldown per tab and ticker) play a Web Audio chime, display dismissible toast cards with key metrics (price, volume, relative volume, market cap, free float, and 5-minute gain), and trigger browser `Notification` popups when permitted.
- **External webhooks (optional)**: Configure `VITE_SLACK_WEBHOOK_URL` / `VITE_SMS_WEBHOOK_URL` at build time or set `momentum-scanner-slack-webhook` / `momentum-scanner-sms-webhook` in `localStorage` to forward alerts from the browser.
- **Fundamentals & charts**: Results include Overview, Prices, Sessions, Volume & float, and Signals column views (covering market cap, sector, analyst rating, P/E, EPS, dividend yield, 20-day EMA, and 14-day RSI). Expanding a ticker opens external links (Google Finance, Stock Analysis, TradingView), recent headlines, and a session sparkline.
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
