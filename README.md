# Momentum Scanner

The React app fetches US stock screener snapshots directly from TradingView, applies your filters in the browser, and saves settings on each device.

## Releases

| Version | Open or install |
| --- | --- |
| Desktop | Open [v1-desktop.html](releases/v1-desktop.html) in a desktop browser. |
| Android tablet | Extract [v2-android-tablet.zip](releases/v2-android-tablet.zip) to an HTTPS static host. Open the URL in Chrome and choose **Install app** or **Add to Home screen**. |
| iPhone or iPad | Extract [v3-ios.zip](releases/v3-ios.zip) to an HTTPS static host. Open the URL in Safari and choose **Share → Add to Home Screen**. |

The mobile packages also run in the browser. You can host either ZIP on its own URL path. The app shell can reopen offline after a successful online load. Quotes and new scans need an internet connection.

Scans follow the US market schedule from Sunday at 8 p.m. through Friday at 8 p.m. Eastern, subject to provider coverage. Overnight prices and volume come from Finsuba, with TradingView supplying regular-session prices and fundamentals. The browser reads public overnight pages and headline feeds through Jina Reader. Quotes may be delayed, and some quotes lack trade timestamps or fundamentals. The browser support signal uses regular-hours five-minute bars. Turn off the support filter to allow full matches during sessions without support bars.

Fire and snowflake badges require a recent ticker headline describing a news-linked move in the direction of the reported session change. Open a ticker’s details to read recent headlines and follow their publisher links.

Sparklines show recent prices for the current session. The chart loads available five-minute history during premarket, regular trading, and after-hours. Overnight charts use prices observed while the scanner is open.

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
