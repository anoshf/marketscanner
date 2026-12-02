# Momentum Scanner

The React app fetches US stock screener snapshots directly from TradingView, applies your filters in the browser, and saves settings and in-app alert history on each device.

## Releases

| Version | Open or install |
| --- | --- |
| Desktop | Open [v1-desktop.html](releases/v1-desktop.html) in a desktop browser. |
| Android tablet | Extract [v2-android-tablet.zip](releases/v2-android-tablet.zip) to an HTTPS static host. Open the URL in Chrome and choose **Install app** or **Add to Home screen**. |
| iPhone or iPad | Extract [v3-ios.zip](releases/v3-ios.zip) to an HTTPS static host. Open the URL in Safari and choose **Share → Add to Home Screen**. |

The mobile packages also run in the browser. You can host either ZIP on its own URL path. The app shell can reopen offline after a successful online load. Quotes and new scans need an internet connection. Keep the app open to receive in-app alerts.

Scans run on the weekday schedule from 4 a.m. to 8 p.m. Eastern, subject to available provider snapshots. The app checks up to 100 price-and-gain candidates per scan. Quotes may be delayed. The regular-hours support signal uses TradingView’s five-minute bar and session or weekly lows. During extended hours, disable the support filter to allow full matches. News catalysts are unverified.

## Develop or rebuild

```sh
npm --prefix web ci
npm --prefix web run dev
npm --prefix web run package
```

Packaging requires Node.js and the `zip` command. The releases need only a web browser and access to TradingView.
# marketscanner

## GitHub Pages

The browser-only app is published at [anoshf.github.io/ms/](https://anoshf.github.io/ms/).
The `anoshf/ms` Pages repository calls [the deployment workflow](.github/workflows/deploy.yml) in this repository to build the latest `main`. Run **Deploy Momentum Scanner** from the Actions tab in `anoshf/ms` to redeploy after a source update.

The local Python scanners read Slack delivery credentials from the `SLACK_WEBHOOK_URL` environment variable.
In `v2`, set `SMS_RECIPIENT` and `EMAIL_RECIPIENT` to enable the respective channels alongside their provider credentials.
