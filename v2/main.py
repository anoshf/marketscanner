import time
import re
import json
import math
import os
import sqlite3
import smtplib
import ssl
import sys
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from datetime import datetime, time as clock_time, timezone, timedelta
from email.message import EmailMessage
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo
import requests
import numpy as np
import pandas as pd
import yfinance as yf
from bs4 import BeautifulSoup

# ==============================================================================
# CONFIGURATION
# ==============================================================================
SLACK_WEBHOOK_URL = os.getenv("SLACK_WEBHOOK_URL")

MIN_PRICE = 2.00
MAX_PRICE = 20.00
MIN_DAY_CHANGE_PCT = 15.0       # Minimum session gain in percent
MIN_VOLUME = 1_000_000                 # Minimum shares traded
MIN_REL_VOLUME = 5.0            # Over 5x average relative volume
MAX_FREE_FLOAT = 20_000_000     # Float < 20M shares
MIN_TURNOVER_PCT = 20.0         # High turnover % threshold
SUPPORT_TOLERANCE_PCT = 0.015   # Within 1.5% of lower support line
SCAN_INTERVAL_SEC = 15          # Seconds between scans by default

# Optional minimum time between alerts for a ticker on different trading dates.
ALERT_COOLDOWN_SEC = 1800
SLACK_ENABLED = True
SMS_ENABLED = False
EMAIL_ENABLED = False
NOTIFICATION_SETTINGS = {"SLACK_ENABLED", "SMS_ENABLED", "EMAIL_ENABLED"}
SMS_RECIPIENT = os.getenv("SMS_RECIPIENT")
EMAIL_RECIPIENT = os.getenv("EMAIL_RECIPIENT")
DISABLED_SETTINGS = []

CONFIG_DEFAULTS = {
    "MIN_PRICE": MIN_PRICE,
    "MAX_PRICE": MAX_PRICE,
    "MIN_DAY_CHANGE_PCT": MIN_DAY_CHANGE_PCT,
    "MIN_VOLUME": MIN_VOLUME,
    "MIN_REL_VOLUME": MIN_REL_VOLUME,
    "MAX_FREE_FLOAT": MAX_FREE_FLOAT,
    "MIN_TURNOVER_PCT": MIN_TURNOVER_PCT,
    "SUPPORT_TOLERANCE_PCT": SUPPORT_TOLERANCE_PCT,
    "SCAN_INTERVAL_SEC": SCAN_INTERVAL_SEC,
    "ALERT_COOLDOWN_SEC": ALERT_COOLDOWN_SEC,
    "SLACK_ENABLED": SLACK_ENABLED,
    "SMS_ENABLED": SMS_ENABLED,
    "EMAIL_ENABLED": EMAIL_ENABLED,
    "DISABLED_SETTINGS": DISABLED_SETTINGS,
}
CONFIG_PATH = Path(__file__).with_name("config.json")
ALERT_HISTORY_PATH = Path(__file__).with_name(".slack-alerts.sqlite3")
WEB_DIST_PATH = Path(__file__).with_name("web") / "dist"
latest_hits = []
latest_scan = None
latest_candidate_count = 0
latest_match_count = 0
latest_session = None
latest_scan_note = None
latest_price_gain_rows = []
alert_delivery = {}
scan_results_lock = threading.Lock()
config_lock = threading.Lock()
configuration_changed = threading.Event()


def validate_configuration(config):
    if not isinstance(config, dict):
        raise ValueError("Configuration must include all supported settings.")
    config = dict(config)
    legacy_bypass = config.pop("BYPASS_FILTERS", False)
    config.setdefault("MIN_VOLUME", CONFIG_DEFAULTS["MIN_VOLUME"])
    for key in NOTIFICATION_SETTINGS:
        config.setdefault(key, CONFIG_DEFAULTS[key])
    config.setdefault("DISABLED_SETTINGS", [
        key for key in CONFIG_DEFAULTS
        if legacy_bypass and key not in NOTIFICATION_SETTINGS | {"MIN_DAY_CHANGE_PCT", "SCAN_INTERVAL_SEC", "DISABLED_SETTINGS"}
    ])
    if set(config) != set(CONFIG_DEFAULTS):
        raise ValueError("Configuration must include all supported settings.")

    validated = {}
    for key in CONFIG_DEFAULTS:
        value = config[key]
        if key in NOTIFICATION_SETTINGS:
            if not isinstance(value, bool):
                raise ValueError(f"{key} must be on or off.")
            validated[key] = value
            continue
        if key == "DISABLED_SETTINGS":
            if not isinstance(value, list) or any(
                not isinstance(item, str) or item not in CONFIG_DEFAULTS or item in NOTIFICATION_SETTINGS | {key}
                for item in value
            ):
                raise ValueError("Disabled settings must be a list of supported field names.")
            validated[key] = sorted(set(value))
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{key} must be a number.")
        if not math.isfinite(value):
            raise ValueError(f"{key} must be finite.")
        validated[key] = int(value) if key in {"MAX_FREE_FLOAT", "MIN_VOLUME"} else float(value)

    if min(validated["MIN_PRICE"], validated["MAX_PRICE"]) <= 0:
        raise ValueError("Price limits must be positive.")
    if not {"MIN_PRICE", "MAX_PRICE"}.intersection(validated["DISABLED_SETTINGS"]):
        if validated["MAX_PRICE"] <= validated["MIN_PRICE"]:
            raise ValueError("Maximum price must be greater than minimum price.")
    if validated["MAX_FREE_FLOAT"] <= 0:
        raise ValueError("Maximum free float must be a positive whole number.")
    if validated["MAX_FREE_FLOAT"] != config["MAX_FREE_FLOAT"]:
        raise ValueError("Maximum free float must be a whole number.")
    if config["MIN_VOLUME"] < 0 or validated["MIN_VOLUME"] != config["MIN_VOLUME"]:
        raise ValueError("Minimum volume must be a nonnegative whole number of shares.")
    if validated["SCAN_INTERVAL_SEC"] < 1:
        raise ValueError("Scan interval must be at least one second.")
    if validated["ALERT_COOLDOWN_SEC"] < 0:
        raise ValueError("Alert cooldown cannot be negative.")
    if any(validated[key] < 0 for key in (
        "MIN_DAY_CHANGE_PCT", "MIN_REL_VOLUME", "MIN_TURNOVER_PCT"
    )):
        raise ValueError("Change, relative volume, and turnover thresholds cannot be negative.")
    if not 0 <= validated["SUPPORT_TOLERANCE_PCT"] <= 1:
        raise ValueError("Support tolerance must be between 0 and 1.")
    return validated


def apply_configuration(config, persist=False):
    with config_lock:
        if isinstance(config, dict):
            config = {**{key: globals()[key] for key in NOTIFICATION_SETTINGS}, **config}
        validated = validate_configuration(config)
        scanner_changed = any(
            globals()[key] != value for key, value in validated.items() if key not in NOTIFICATION_SETTINGS
        )
        if persist:
            temporary_path = CONFIG_PATH.with_suffix(".json.tmp")
            temporary_path.write_text(json.dumps(validated, indent=2) + "\n")
            temporary_path.replace(CONFIG_PATH)
        globals().update(validated)
        if persist and scanner_changed:
            configuration_changed.set()
    return validated


def current_configuration():
    with config_lock:
        return {key: globals()[key] for key in CONFIG_DEFAULTS}


def notification_availability():
    return {
        "SLACK_ENABLED": bool(SLACK_WEBHOOK_URL),
        "SMS_ENABLED": bool(SMS_RECIPIENT) and all(os.getenv(key) for key in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER")),
        "EMAIL_ENABLED": bool(EMAIL_RECIPIENT and os.getenv("GMAIL_APP_PASSWORD")),
    }


if CONFIG_PATH.exists():
    apply_configuration(json.loads(CONFIG_PATH.read_text()))


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIST_PATH), **kwargs)

    def do_GET(self):
        path = urlparse(self.path)
        endpoint = path.path
        if endpoint == "/api/config":
            self._send_json({
                "config": current_configuration(),
                "defaults": CONFIG_DEFAULTS,
                "notification_available": notification_availability(),
            })
        elif endpoint == "/api/stocks":
            with scan_results_lock:
                snapshot = {
                    "stocks": latest_hits,
                    "last_scan": latest_scan,
                    "candidate_count": latest_candidate_count,
                    "match_count": latest_match_count,
                    "session": latest_session,
                    "scan_note": latest_scan_note,
                    "price_gain_rows": latest_price_gain_rows,
                    "alert_delivery": alert_delivery.copy(),
                }
            self._send_json(snapshot)
        elif endpoint == "/api/history":
            ticker = parse_qs(path.query).get("symbol", [""])[0].upper()
            if not re.fullmatch(r"[A-Z0-9][A-Z0-9.-]{0,11}", ticker):
                self._send_json({"error": "Invalid stock symbol."}, status=400)
                return
            try:
                self._send_json(fetch_price_history(ticker))
            except (requests.RequestException, ValueError):
                self._send_json({"error": "Price history unavailable."}, status=502)
        elif endpoint == "/api/news":
            symbol = parse_qs(path.query).get("symbol", [""])[0].upper()
            if not re.fullmatch(r"(?:[A-Z0-9]{1,12}:)?[A-Z0-9.-]{1,12}", symbol):
                self._send_json({"error": "Invalid stock symbol."}, status=400)
                return
            try:
                response = requests.get(
                    "https://news-headlines.tradingview.com/v2/view/headlines/symbol",
                    params={"client": "web", "lang": "en", "symbol": symbol}, timeout=10,
                )
                response.raise_for_status()
                self._send_json(response.json())
            except (requests.RequestException, ValueError):
                self._send_json({"error": "News feed unavailable."}, status=502)
        elif endpoint.startswith("/api/"):
            self._send_json({"error": "Not found."}, status=404)
        else:
            super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path != "/api/config":
            self._send_json({"error": "Not found."}, status=404)
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 4096:
                raise ValueError("Request body must be between 1 and 4096 bytes.")
            payload = json.loads(self.rfile.read(content_length))
            config = apply_configuration(payload, persist=True)
            self._send_json({"config": config})
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json({"error": str(exc)}, status=400)
        except OSError as exc:
            self._send_json({"error": f"Could not save configuration: {exc}"}, status=500)

    def _send_json(self, payload, status=200):
        body = json.dumps(_json_safe(payload), allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        pass


def _json_safe(value):
    if isinstance(value, np.generic):
        return _json_safe(value.item())
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, dict):
        return {key: _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    return value


def fetch_price_history(ticker):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
    params = {"interval": "5m", "range": "1d", "includePrePost": "true"}
    try:
        response = requests.get(url, params=params, timeout=5)
        response.raise_for_status()
        return response.json()
    except (requests.RequestException, ValueError):
        response = requests.get(f"https://r.jina.ai/{url}", params=params, timeout=8)
        response.raise_for_status()
        return json.loads(response.text.split("Markdown Content:", 1)[-1].strip())


def start_dashboard_server():
    server = ThreadingHTTPServer(("127.0.0.1", 8765), DashboardHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()


# ==============================================================================
# CANDIDATE DISCOVERY
# ==============================================================================
MARKET_TIMEZONE = ZoneInfo("America/New_York")
OVERNIGHT_CLOSE = clock_time(4)
REGULAR_OPEN = clock_time(9, 30)
REGULAR_CLOSE = clock_time(16)
AFTER_HOURS_CLOSE = clock_time(20)


def market_session(now):
    weekday = now.weekday()
    clock = now.time()
    if weekday < 5:
        if clock < OVERNIGHT_CLOSE:
            return "overnight"
        if clock < REGULAR_OPEN:
            return "premarket"
        if REGULAR_OPEN <= clock < REGULAR_CLOSE:
            return "regular"
        if REGULAR_CLOSE <= clock < AFTER_HOURS_CLOSE:
            return "afterhours"
    if weekday in (6, 0, 1, 2, 3) and clock >= AFTER_HOURS_CLOSE:
        return "overnight"
    return None


def fetch_candidate_tickers(session="regular"):
    lists = ["gainers", "active", "losers"]
    if session == "afterhours":
        lists = ["afterhours/gainers", "afterhours/losers", *lists]
    elif session == "premarket":
        lists = ["premarket/gainers", "premarket/losers"]
    tickers = {}
    for path in lists:
        try:
            response = requests.get(f"https://stockanalysis.com/markets/{path}/", timeout=10)
            response.raise_for_status()
            table = re.search(r"<tbody\b[^>]*>(.*?)</tbody>", response.text, re.DOTALL)
            symbols = re.findall(r'href="/stocks/([a-z0-9.-]+)/"', table[1]) if table else []
            tickers.update(dict.fromkeys(symbol.upper().replace(".", "-") for symbol in symbols[:40]))
        except requests.RequestException:
            continue
    return list(tickers)


def fetch_overnight_quotes():
    quotes = {}
    checked_at = datetime.now().astimezone().isoformat()
    for ranking in ("gainers", "losers", "most-active"):
        url = f"https://www.finsuba.com/us-stocks/leaderboards/overnight-{ranking}-today/"
        try:
            response = requests.get(url, timeout=10)
            response.raise_for_status()
        except requests.RequestException:
            continue
        page = BeautifulSoup(response.text, "html.parser")
        header = page.select_one(".leaderboardHeaderRow")
        if header is None:
            continue
        columns = [cell.get_text(strip=True) for cell in header.find_all("div", recursive=False)]
        for row in page.select(".leaderboardRow"):
            ticker = row.select_one(".leaderboardTicker")
            name = row.select_one(".leaderboardName")
            if ticker is None:
                continue
            cells = row.find_all("div", recursive=False)
            fields = dict(zip(columns, (cell.get_text(strip=True) for cell in cells)))
            try:
                price = float(fields["Price"].removeprefix("$").replace(",", ""))
                gain = float(fields["Change %"].removesuffix("%").replace("−", "-"))
                volume = fields["Volume"].replace(",", "")
                multipliers = {"K": 1_000, "M": 1_000_000, "B": 1_000_000_000}
                shares = float(volume[:-1]) * multipliers[volume[-1]] if volume[-1:] in multipliers else float(volume)
            except (KeyError, ValueError):
                continue
            if price <= 0 or not all(math.isfinite(value) for value in (price, gain, shares)):
                continue
            shares = round(shares)
            symbol = ticker.get_text(strip=True)
            quotes.setdefault(symbol, {
                "ticker": symbol,
                "name": name.get_text(strip=True) if name is not None else symbol,
                "session": "overnight",
                "checked_at": checked_at,
                "price": price,
                "day_change_pct": gain,
                "volume": shares,
                "rel_volume": None,
                "free_float": None,
                "turnover_pct": None,
                "bounced_off": None,
                "has_catalyst": None,
            })
    return list(quotes.values())


def fetch_mover_quotes(session, trading_date, include_losers):
    """Read session-aligned quotes in bulk without Yahoo minute bars."""
    if session == "afterhours":
        gain_key, price_key, date_key = "postmarketChangePercent", "postmarketPrice", "postmarketDate"
    elif session == "premarket":
        gain_key, price_key, date_key = "premarketChangePercent", "premarketPrice", "premarketDate"
    else:
        gain_key, price_key, date_key = "change", "price", "priceDate"
    columns = [
        "s", "n", "price", "priceDate", "change", "close", "open", "high", "low",
        "volume", "averageVolume", "float", "sharesOut", "marketCap", "exchange", "premarketVolume",
        "postmarketPrice", "postmarketChangePercent",
    ]
    params = {
        "type": "s", "m": gain_key, "i": "stock-movers", "cn": 100,
        "c": ",".join(dict.fromkeys([*columns, gain_key, price_key, date_key])),
    }
    quotes = {}
    for direction in (["over", "under"] if include_losers else ["over"]):
        try:
            response = requests.get(
                "https://stockanalysis.com/_api/endpoints/screener/table",
                params={
                    **params,
                    "s": "desc" if direction == "over" else "asc",
                    "f": f"{gain_key}-{direction}-0,{date_key}-isLastTradingDay",
                },
                timeout=8,
            )
            response.raise_for_status()
            rows = response.json()["data"]["data"]
        except (requests.RequestException, ValueError, KeyError, TypeError):
            continue
        checked_at = datetime.now().astimezone().isoformat()
        for row in rows:
            symbol, price, gain = row.get("s"), row.get(price_key), row.get(gain_key)
            if not symbol or row.get(date_key) != trading_date.isoformat():
                continue
            if not all(isinstance(value, (int, float)) and math.isfinite(value) for value in (price, gain)):
                continue
            if price <= 0:
                continue
            regular = row
            volume = {"premarket": row.get("premarketVolume"), "regular": regular.get("volume")}.get(session)
            average_volume = row.get("averageVolume")
            shares = row.get("sharesOut") or row.get("float")
            prior_close, regular_price = regular.get("close"), regular.get("price")
            quotes[symbol] = {
                "ticker": symbol, "name": row.get("n") or symbol, "session": session,
                "exchange": row.get("exchange"),
                "checked_at": checked_at, "price": price, "day_change_pct": gain,
                "volume": volume, "average_volume": average_volume, "free_float": row.get("float"),
                "market_cap": row.get("marketCap"),
                "rel_volume": volume / average_volume if volume is not None and average_volume else None,
                "turnover_pct": volume / shares * 100 if volume is not None and shares else None,
                "bounced_off": None, "has_catalyst": None,
                "prior_close": prior_close, "open": regular.get("open"),
                "high": regular.get("high"), "low": regular.get("low"),
                "regular_change_pct": regular.get("change"),
                "regular_change": regular_price - prior_close if regular_price is not None and prior_close is not None else None,
                "afterhours_change_pct": row.get("postmarketChangePercent"),
                "afterhours_price": row.get("postmarketPrice"),
            }
    return list(quotes.values())


OVERVIEW_FIELDS = {
    "sector": "sector",
    "AnalystRating.tr": "analyst_rating",
    "EMA20": "ema_20",
    "RSI": "rsi_14",
    "price_earnings_ttm": "pe_ttm",
    "earnings_per_share_diluted_ttm": "eps_diluted_ttm",
    "earnings_per_share_diluted_yoy_growth_ttm": "eps_diluted_growth_pct",
    "dividends_yield_current": "dividend_yield_pct",
}


def enrich_quotes(quotes):
    if not quotes:
        return quotes
    symbols = list(dict.fromkeys(quote["ticker"].replace("-", ".") for quote in quotes))
    fields = {
        "name": None, "close": None, "change_abs": "regular_change", "change": "regular_change_pct",
        "open": "open", "high": "high", "low": "low", "postmarket_close": "afterhours_price",
        "postmarket_change": "afterhours_change_pct", "float_shares_outstanding": "free_float",
        "market_cap_basic": "market_cap", "average_volume_90d_calc": "average_volume",
        "total_shares_outstanding_fundamental": "shares_outstanding", "postmarket_volume": None,
        **OVERVIEW_FIELDS,
    }
    try:
        response = requests.post("https://scanner.tradingview.com/america/scan", json={
            "columns": list(fields),
            "filter": [{"left": "is_primary", "operation": "equal", "right": True},
                       {"left": "name", "operation": "in_range", "right": symbols}],
            "range": [0, len(symbols)],
        }, timeout=8)
        response.raise_for_status()
        rows = {str(row["d"][0]).replace(".", "-"): row for row in response.json()["data"]}
    except (requests.RequestException, ValueError, KeyError, TypeError, IndexError):
        return quotes
    for quote in quotes:
        row = rows.get(quote["ticker"].replace(".", "-"))
        if not row:
            continue
        values = dict(zip(fields, row["d"]))
        quote["exchange"] = row["s"].split(":")[0]
        for field, target in fields.items():
            if target and quote.get(target) is None:
                quote[target] = values.get(field)
        if quote.get("prior_close") is None and values.get("close") is not None and values.get("change_abs") is not None:
            quote["prior_close"] = values["close"] - values["change_abs"]
        if quote["session"] == "afterhours":
            quote["volume"] = values.get("postmarket_volume")
        volume = quote.get("volume")
        average = quote.get("average_volume")
        shares = quote.get("shares_outstanding") or quote.get("free_float")
        quote["rel_volume"] = volume / average if volume is not None and average else None
        quote["turnover_pct"] = volume / shares * 100 if volume is not None and shares else None
    return quotes


def filter_price_gain(quotes, config):
    disabled = config["DISABLED_SETTINGS"]
    return [
        quote for quote in quotes
        if ("MIN_PRICE" in disabled or quote["price"] >= config["MIN_PRICE"])
        and ("MAX_PRICE" in disabled or quote["price"] <= config["MAX_PRICE"])
        and ("MIN_DAY_CHANGE_PCT" in disabled or quote["day_change_pct"] >= config["MIN_DAY_CHANGE_PCT"])
        and ("MIN_VOLUME" in disabled or (
            quote.get("volume") is not None and quote["volume"] >= config["MIN_VOLUME"]
        ))
    ]


def scan_overnight(config):
    quotes = enrich_quotes(fetch_overnight_quotes())
    note = "Overnight leaderboard snapshots have no trade timestamps. Regular prices and fundamentals are supplemented by TradingView when available. Slack alerts are unavailable overnight."
    disabled = config["DISABLED_SETTINGS"]
    if "SUPPORT_TOLERANCE_PCT" not in disabled:
        return quotes, [], f"Overnight support bars are unavailable. {note}"
    hits = [
        quote for quote in filter_price_gain(quotes, config)
        if ("MIN_REL_VOLUME" in disabled or (quote.get("rel_volume") is not None and quote["rel_volume"] >= config["MIN_REL_VOLUME"]))
        and ("MAX_FREE_FLOAT" in disabled or (quote.get("free_float") and quote["free_float"] < config["MAX_FREE_FLOAT"]))
        and ("MIN_TURNOVER_PCT" in disabled or (quote.get("turnover_pct") is not None and quote["turnover_pct"] >= config["MIN_TURNOVER_PCT"]))
    ]
    if not quotes:
        note = f"No overnight quotes were returned. {note}"
    return quotes, hits, note


# ==============================================================================
# FORMATTING HELPERS (MATCHING SCREENSHOT KEY STATISTICS)
# ==============================================================================
def fmt_compact(val):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return "--"
    abs_v = abs(val)
    if abs_v >= 1_000_000_000:
        return f"{val / 1_000_000_000:.2f}B"
    if abs_v >= 1_000_000:
        return f"{val / 1_000_000:.2f}M"
    if abs_v >= 1_000:
        return f"{val / 1_000:.2f}K"
    return f"{val:.2f}"


def fmt_num(val, decimals=3, default="N/A"):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return default
    return f"{val:.{decimals}f}"


def fmt_pct(val, decimals=2, default="--"):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return default
    return f"{val:.{decimals}f}%"


def fmt_date(ts):
    if not ts:
        return "--"
    try:
        if isinstance(ts, (int, float)):
            return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%m/%d/%Y")
        return str(ts)
    except Exception:
        return "--"


# ==============================================================================
# NEWS CATALYST CHECK
# ==============================================================================
def check_news_catalyst(ticker_obj):
    """Checks for news published in the last 36 hours (preferred filter)."""
    try:
        news_items = ticker_obj.news or []
        cutoff = datetime.now(timezone.utc) - timedelta(hours=36)
        for item in news_items:
            content = item.get("content", item)
            title = content.get("title") or item.get("title")
            pub_str = content.get("pubDate")
            pub_ts = item.get("providerPublishTime")

            is_recent = False
            if pub_ts:
                pub_dt = datetime.fromtimestamp(pub_ts, tz=timezone.utc)
                is_recent = pub_dt >= cutoff
            elif pub_str:
                pub_dt = datetime.fromisoformat(pub_str.replace("Z", "+00:00"))
                is_recent = pub_dt >= cutoff

            if title and is_recent:
                return True, title
    except Exception:
        return None, None
    return False, None


# ==============================================================================
# CORE STOCK EVALUATION & SUPPORT BOUNCE LOGIC
# ==============================================================================
def analyze_ticker(symbol, config=None, scan_time=None):
    if config is None:
        config = current_configuration()
    disabled = config["DISABLED_SETTINGS"]
    require_bounce = "SUPPORT_TOLERANCE_PCT" not in disabled
    scan_time = scan_time or datetime.now(MARKET_TIMEZONE)
    session = market_session(scan_time)
    if session not in {"premarket", "regular", "afterhours"}:
        return None
    tk = yf.Ticker(symbol)
    try:
        info = tk.info or {}
    except Exception:
        info = {}

    # Daily history (10 days to compute Yesterday & Last 5 Days support/resistance)
    daily_df = tk.history(period="10d", interval="1d", prepost=False)
    if require_bounce and (daily_df is None or len(daily_df) < 2):
        return None

    # Intraday 1-minute data (with pre/post market) for exact 5m change & bounce detection
    intra_df = tk.history(period="2d", interval="1m", prepost=True)
    if intra_df is None or len(intra_df) < (10 if require_bounce else 1):
        return None

    # Identify today's intraday session bars
    latest_date = intra_df.index[-1].date()
    if latest_date != scan_time.date():
        return None
    today_intra = intra_df[intra_df.index.date == latest_date]
    bar_times = today_intra.index.time
    premarket_intra = today_intra[(bar_times >= OVERNIGHT_CLOSE) & (bar_times < REGULAR_OPEN)]
    regular_intra = today_intra[(bar_times >= REGULAR_OPEN) & (bar_times < REGULAR_CLOSE)]
    afterhours_intra = today_intra[(bar_times >= REGULAR_CLOSE) & (bar_times < AFTER_HOURS_CLOSE)]
    session_intra = {"premarket": premarket_intra, "regular": regular_intra, "afterhours": afterhours_intra}[session]
    if len(session_intra) < (6 if require_bounce else 1):
        return None

    current_price = float(session_intra["Close"].iloc[-1])
    if not math.isfinite(current_price):
        return None
    if "MIN_PRICE" not in disabled and current_price < config["MIN_PRICE"]:
        return None
    if "MAX_PRICE" not in disabled and current_price > config["MAX_PRICE"]:
        return None

    # Yesterday & Last 5 Days Support / Resistance from completed daily bars
    completed_days = pd.DataFrame(columns=["Low", "High", "Close"])
    if daily_df is not None and not daily_df.empty:
        completed_days = daily_df[daily_df.index.date < latest_date]
        if completed_days.empty:
            completed_days = daily_df.iloc[:-1]

    yesterday_bar = completed_days.iloc[-1] if not completed_days.empty else {
        "Low": np.nan, "High": np.nan, "Close": np.nan,
    }
    last_5d_bars = completed_days.tail(5)

    yesterday_support = float(yesterday_bar["Low"])
    yesterday_resistance = float(yesterday_bar["High"])
    support_5d = float(last_5d_bars["Low"].min())
    resistance_5d = float(last_5d_bars["High"].max())

    # Show regular-session OHLC when available.
    quote_bars = regular_intra if not regular_intra.empty else completed_days.tail(1)
    today_open = float(quote_bars["Open"].iloc[0]) if not quote_bars.empty else np.nan
    today_high = float(quote_bars["High"].max())
    today_low = float(quote_bars["Low"].min())
    today_support = float(session_intra["Low"].min())
    today_resistance = float(session_intra["High"].max())
    today_volume = float(session_intra["Volume"].sum())
    if "MIN_VOLUME" not in disabled and (
        not math.isfinite(today_volume) or today_volume < config["MIN_VOLUME"]
    ):
        return None

    prior_close = next(
        (
            float(value) for value in (yesterday_bar["Close"], info.get("previousClose"))
            if value and math.isfinite(float(value)) and float(value) > 0
        ),
        None,
    )
    regular_price = float(regular_intra["Close"].iloc[-1]) if not regular_intra.empty else None
    if session == "afterhours":
        closing_price = info.get("regularMarketPrice") or regular_price
        if daily_df is not None and not daily_df.empty:
            daily_today = daily_df.loc[daily_df.index.date == latest_date, "Close"].dropna()
            if not daily_today.empty:
                closing_price = daily_today.iloc[-1]
    else:
        closing_price = prior_close
    prev_close = float(closing_price or np.nan)
    has_reference_price = math.isfinite(prev_close) and prev_close > 0
    day_change_pct = ((current_price - prev_close) / prev_close) * 100.0 if has_reference_price else None
    if "MIN_DAY_CHANGE_PCT" not in disabled:
        if day_change_pct is None or day_change_pct < config["MIN_DAY_CHANGE_PCT"]:
            return None

    if session == "afterhours" and has_reference_price:
        regular_price = prev_close
    regular_change = regular_price - prior_close if regular_price is not None and prior_close else None
    regular_change_pct = regular_change / prior_close * 100 if regular_change is not None else None
    afterhours_price = float(afterhours_intra["Close"].iloc[-1]) if not afterhours_intra.empty else None
    afterhours_change_pct = (
        (afterhours_price - regular_price) / regular_price * 100
        if afterhours_price is not None and regular_price else None
    )

    # Average Volume (3M) & Relative Volume
    avg_vol_3m = float(info.get("averageDailyVolume3Month") or info.get("averageVolume") or 0)
    rel_volume = today_volume / avg_vol_3m if avg_vol_3m > 0 else 0
    if "MIN_REL_VOLUME" not in disabled and (avg_vol_3m <= 0 or rel_volume < config["MIN_REL_VOLUME"]):
        return None

    # Free Float & % Turnover (Webull calculates % Turnover = Volume / Shares Outstanding * 100)
    free_float = info.get("floatShares")
    shares_out = info.get("sharesOutstanding")
    if "MAX_FREE_FLOAT" not in disabled and (not free_float or free_float >= config["MAX_FREE_FLOAT"]):
        return None

    turnover_shares = shares_out or free_float
    turnover_pct = today_volume / turnover_shares * 100.0 if turnover_shares else None
    float_turnover_pct = today_volume / free_float * 100.0 if free_float else None
    if "MIN_TURNOVER_PCT" not in disabled and not any(
        rate is not None and rate >= config["MIN_TURNOVER_PCT"]
        for rate in (turnover_pct, float_turnover_pct)
    ):
        return None

    # % Change Last 5 Minutes
    price_5m_ago = float(session_intra["Close"].iloc[-6]) if len(session_intra) >= 6 else 0
    pct_change_5m = ((current_price - price_5m_ago) / price_5m_ago) * 100.0 if price_5m_ago else np.nan

    # Support Bounce Check:
    # Recent 5-minute window touched/tested one of the lower support lines and reversed upward
    recent_5_bars = session_intra.tail(5)
    recent_low = float(recent_5_bars["Low"].min())
    last_bar = session_intra.iloc[-1]
    prev_bar = session_intra.iloc[-2] if len(session_intra) >= 2 else last_bar

    support_levels = {
        "Today Support": today_support,
        "Yesterday Support": yesterday_support,
        "5-Day Support": support_5d,
    }

    bounced_level_name = None
    for name, lvl in support_levels.items():
        if lvl > 0 and abs(recent_low - lvl) / lvl <= config["SUPPORT_TOLERANCE_PCT"]:
            bounced_level_name = name
            break

    # Reversed momentum: bounced off support, positive 5m change, and green reversal candle
    momentum_reversed = (
        bounced_level_name is not None
        and current_price > recent_low
        and pct_change_5m > 0
        and float(last_bar["Close"]) >= float(prev_bar["Close"])
    )
    if require_bounce and not momentum_reversed:
        return None

    # News Catalyst (Preferred)
    has_catalyst, catalyst_headline = check_news_catalyst(tk)

    # All Remaining Screenshot Key Statistics
    pct_range = ((today_high - today_low) / prev_close) * 100.0 if has_reference_price else None
    dollar_turnover = today_volume * current_price
    market_cap = info.get("marketCap") or (shares_out * current_price if shares_out else None)
    free_float_mkt_cap = free_float * current_price if free_float else None

    # Next Earnings Date
    next_earnings = "--"
    try:
        cal = tk.calendar
        if isinstance(cal, dict) and "Earnings Date" in cal and len(cal["Earnings Date"]) > 0:
            next_earnings = str(cal["Earnings Date"][0])
    except Exception:
        pass

    return {
        "name": info.get("shortName") or info.get("longName") or symbol,
        "ticker": symbol,
        "exchange": info.get("exchange"),
        "price": current_price,
        "day_change_pct": day_change_pct,
        "regular_change_pct": regular_change_pct,
        "regular_change": regular_change,
        "prior_close": prior_close,
        "afterhours_price": afterhours_price,
        "afterhours_change_pct": afterhours_change_pct,
        "session": session,
        "trading_date": latest_date.isoformat(),
        "bounced_off": bounced_level_name if momentum_reversed else None,
        "has_catalyst": has_catalyst,
        "catalyst_headline": catalyst_headline,
        # Support & Resistance
        "today_support": today_support,
        "yesterday_support": yesterday_support,
        "support_5d": support_5d,
        "today_resistance": today_resistance,
        "yesterday_resistance": yesterday_resistance,
        "resistance_5d": resistance_5d,
        # Core Momentum & Float Metrics
        "volume": today_volume,
        "rel_volume": rel_volume,
        "turnover_pct": turnover_pct,
        "float_turnover_pct": float_turnover_pct,
        "free_float": free_float,
        "pct_change_5m": pct_change_5m,
        # All Screenshot Key Statistics
        "open": today_open,
        "high": today_high,
        "low": today_low,
        "prev_close": prev_close,
        "market_cap": market_cap,
        "avg_vol_3m": avg_vol_3m,
        "wk52_high": info.get("fiftyTwoWeekHigh"),
        "wk52_low": info.get("fiftyTwoWeekLow"),
        "dollar_turnover": dollar_turnover,
        "pct_range": pct_range,
        "pe_ttm": info.get("trailingPE"),
        "pe_forecast": info.get("forwardPE"),
        "pb": info.get("priceToBook"),
        "ps": info.get("priceToSalesTrailing12Months"),
        "bps": info.get("bookValue"),
        "eps_ttm": info.get("trailingEps"),
        "dividend": info.get("dividendRate"),
        "div_yield": (info.get("dividendYield") * 100.0) if info.get("dividendYield") else 0.0,
        "free_float_mkt_cap": free_float_mkt_cap,
        "shares_outstanding": shares_out,
        "next_earnings": next_earnings,
        "lot_size": 1,
        "ex_date": fmt_date(info.get("exDividendDate")),
    }


# ==============================================================================
# SLACK WEBHOOK ALERT DISPATCHER
# ==============================================================================
def send_slack_alert(data):
    catalyst_tag = (
        f"🔥 YES — {data['catalyst_headline']}"
        if data["has_catalyst"]
        else "Unverified" if data["has_catalyst"] is None else "⚪ No recent headline detected"
    )

    alert_title = "SUPPORT BOUNCE MOMENTUM ALERT" if data["bounced_off"] else "GAIN ALERT"
    trigger = f"Bounced off *{data['bounced_off']}*" if data["bounced_off"] else "Scanner criteria met"
    session_label = "After hours" if data.get("session") == "afterhours" else "Today"
    gain = data["day_change_pct"]
    gain_text = f"{gain:+.2f}%" if gain is not None else "--"
    message = (
        f"🚨 *{alert_title}: {data['name']} ({data['ticker']})* 🚨\n"
        f"*Price:* `${data['price']:.3f}` (*{gain_text}* {session_label}) | "
        f"*Trigger:* {trigger}\n"
        f"*News Catalyst:* {catalyst_tag}\n\n"
        f"*--- Support & Resistance Levels ---*\n"
        f"• *Support (Today / Yesterday / 5-Day):* "
        f"`${data['today_support']:.3f}` / `${data['yesterday_support']:.3f}` / `${data['support_5d']:.3f}`\n"
        f"• *Resistance (Today / Yesterday / 5-Day):* "
        f"`${data['today_resistance']:.3f}` / `${data['yesterday_resistance']:.3f}` / `${data['resistance_5d']:.3f}`\n\n"
        f"*--- Volume, Float & Short-Term Momentum ---*\n"
        f"• *Volume:* `{fmt_compact(data['volume'])}` | *Relative Volume:* `{data['rel_volume']:.2f}x`\n"
        f"• *% Turnover:* `{fmt_pct(data['turnover_pct'])}` *(Float Turnover: {fmt_pct(data['float_turnover_pct'])})*\n"
        f"• *Free Float:* `{fmt_compact(data['free_float'])}`\n"
        f"• *% Change (Last 5 Min):* `{data['pct_change_5m']:+.2f}%`\n\n"
        f"*--- Full Key Statistics ---*\n"
        f"• *Open:* `{data['open']:.3f}` | *High:* `{data['high']:.3f}` | *Low:* `{data['low']:.3f}` | *Prev Close:* `{data['prev_close']:.3f}`\n"
        f"• *Avg Vol(3M):* `{fmt_compact(data['avg_vol_3m'])}` | *Market Cap:* `{fmt_compact(data['market_cap'])}`\n"
        f"• *52 Wk High:* `{fmt_num(data['wk52_high'], 3, '--')}` | *52 Wk Low:* `{fmt_num(data['wk52_low'], 3, '--')}`\n"
        f"• *Turnover ($):* `{fmt_compact(data['dollar_turnover'])}` | *% Range:* `{fmt_pct(data['pct_range'])}`\n"
        f"• *P/E(TTM):* `{fmt_num(data['pe_ttm'], 2)}` | *P/E Ratio(Forecast):* `{fmt_num(data['pe_forecast'], 2)}`\n"
        f"• *P/B:* `{fmt_num(data['pb'], 3)}` | *P/S:* `{fmt_num(data['ps'], 3)}`\n"
        f"• *BPS:* `{fmt_num(data['bps'], 4)}` | *EPS (TTM):* `{fmt_num(data['eps_ttm'], 4)}`\n"
        f"• *Dividend:* `{fmt_num(data['dividend'], 2, '--')}` | *Div Yield:* `{fmt_pct(data['div_yield'])}`\n"
        f"• *Free Float Mkt Cap:* `{fmt_compact(data['free_float_mkt_cap'])}` | *Shares Outstanding:* `{fmt_compact(data['shares_outstanding'])}`\n"
        f"• *Next Earnings:* `{data['next_earnings']}` | *Lot Size:* `{data['lot_size']}` | *Ex-Date:* `{data['ex_date']}`"
    )

    resp = requests.post(SLACK_WEBHOOK_URL, json={"text": message}, timeout=10)
    resp.raise_for_status()


# ==============================================================================
# CONTINUOUS SCANNER LOOP
# ==============================================================================
def send_sms_alert(data):
    sid = os.environ["TWILIO_ACCOUNT_SID"]
    gain = fmt_pct(data["day_change_pct"])
    response = requests.post(
        f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
        auth=(sid, os.environ["TWILIO_AUTH_TOKEN"]),
        data={
            "From": os.environ["TWILIO_FROM_NUMBER"],
            "To": SMS_RECIPIENT,
            "Body": f"Momentum Scanner: {data['ticker']} at ${data['price']:.4g}, session change {gain}.",
        },
        timeout=10,
    )
    response.raise_for_status()


def send_email_alert(data):
    sender = os.getenv("GMAIL_USER", EMAIL_RECIPIENT)
    message = EmailMessage()
    message["From"] = sender
    message["To"] = EMAIL_RECIPIENT
    message["Subject"] = f"Momentum Scanner alert: {data['ticker']}"
    message.set_content(
        f"{data['name']} ({data['ticker']})\n"
        f"Trading date: {data['trading_date']} ({data['session']})\n"
        f"Price: ${data['price']:.4g}\n"
        f"Session change: {fmt_pct(data['day_change_pct'])}\n"
        f"Support bounce: {data['bounced_off'] or 'None detected'}\n"
        f"Catalyst: {data['catalyst_headline'] or 'No headline available'}"
    )
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=10, context=ssl.create_default_context()) as smtp:
        smtp.login(sender, os.environ["GMAIL_APP_PASSWORD"].replace(" ", ""))
        smtp.send_message(message)


def reserve_alert(delivery_key, trading_date, cooldown):
    now = time.time()
    with closing(sqlite3.connect(ALERT_HISTORY_PATH)) as history, history:
        history.execute("""
            CREATE TABLE IF NOT EXISTS alert_attempts (
                ticker TEXT NOT NULL,
                trading_date TEXT NOT NULL,
                attempted_at REAL NOT NULL,
                PRIMARY KEY (ticker, trading_date)
            )
        """)
        # Record the attempt before delivery, since a timeout can occur after Slack receives it.
        inserted = history.execute("""
            INSERT OR IGNORE INTO alert_attempts (ticker, trading_date, attempted_at)
            SELECT ?, ?, ?
            WHERE NOT EXISTS (
                SELECT 1 FROM alert_attempts WHERE ticker = ? AND attempted_at > ?
            )
        """, (delivery_key, trading_date, now, delivery_key, now - cooldown))
        return inserted.rowcount == 1


def dispatch_alerts(hit, cooldown):
    channels = (
        ("SLACK_ENABLED", "", send_slack_alert),
        ("SMS_ENABLED", "sms:", send_sms_alert),
        ("EMAIL_ENABLED", "email:", send_email_alert),
    )
    available = notification_availability()
    for setting, prefix, send in channels:
        try:
            with config_lock:
                if not globals()[setting] or not available.get(setting, True):
                    continue
                if market_session(datetime.now(MARKET_TIMEZONE)) != hit["session"]:
                    return
                if reserve_alert(prefix + hit["ticker"], hit["trading_date"], cooldown):
                    send(hit)
                    with scan_results_lock:
                        alert_delivery[setting] = "accepted"
        except Exception:
            with scan_results_lock:
                alert_delivery[setting] = "failed"


def run_scanner(startup_output=None):
    global latest_hits, latest_scan, latest_candidate_count, latest_match_count
    global latest_session, latest_scan_note
    global latest_price_gain_rows
    start_dashboard_server()
    if startup_output is not None:
        with startup_output:
            print("Starting Momentum Support Bounce Scanner...", file=startup_output)
            print("Dashboard available at http://127.0.0.1:8765", file=startup_output)
    results_scope = None
    session_hits = {}
    quote_cache_key = None
    quote_cache_until = 0
    mover_quotes = []
    yahoo_retry_at = 0
    while True:
        configuration_changed.clear()
        now = time.time()
        config = current_configuration()
        disabled = config["DISABLED_SETTINGS"]
        scan_time = datetime.fromtimestamp(now, MARKET_TIMEZONE)
        session = market_session(scan_time)
        interval = CONFIG_DEFAULTS["SCAN_INTERVAL_SEC"] if "SCAN_INTERVAL_SEC" in disabled else config["SCAN_INTERVAL_SEC"]
        if session is None:
            with scan_results_lock:
                latest_session = "paused"
                latest_scan_note = "Scanning is paused outside the three scheduled sessions."
            configuration_changed.wait(min(interval, 30))
            continue
        criteria = tuple(
            (key, config[key]) for key in CONFIG_DEFAULTS
            if key not in disabled and key not in NOTIFICATION_SETTINGS | {"DISABLED_SETTINGS", "SCAN_INTERVAL_SEC", "ALERT_COOLDOWN_SEC"}
        )
        session_date = scan_time.date()
        if session == "overnight" and scan_time.time() >= AFTER_HOURS_CLOSE:
            session_date += timedelta(days=1)
        scope = (session_date, session, criteria)
        if scope != results_scope:
            session_hits.clear()
            results_scope = scope
        if session == "overnight":
            candidates, scored_hits, scan_note = scan_overnight(config)
            price_gain_rows = filter_price_gain(candidates, config)
        else:
            include_losers = "MIN_DAY_CHANGE_PCT" in disabled
            quote_key = (session, session_date, include_losers)
            if quote_key != quote_cache_key or time.monotonic() >= quote_cache_until:
                mover_quotes = enrich_quotes(fetch_mover_quotes(session, session_date, include_losers))
                quote_cache_key = quote_key
                quote_cache_until = time.monotonic() + interval
            price_gain_rows = filter_price_gain(mover_quotes, config)
            scored_hits = []
            scan_note = None
            candidates = list(dict.fromkeys(quote["ticker"] for quote in mover_quotes))
            if time.monotonic() >= yahoo_retry_at:
                candidates = list(dict.fromkeys([
                    *(row["ticker"] for row in sorted(price_gain_rows, key=lambda row: (
                        row["turnover_pct"] if row["turnover_pct"] is not None else -math.inf,
                        row["day_change_pct"],
                    ), reverse=True)),
                    *fetch_candidate_tickers(session),
                    *candidates,
                ]))
                with ThreadPoolExecutor(max_workers=6) as workers:
                    scans = [workers.submit(analyze_ticker, sym, config, scan_time) for sym in candidates]
                    for scan in as_completed(scans):
                        try:
                            result = scan.result()
                        except yf.exceptions.YFRateLimitError:
                            yahoo_retry_at = time.monotonic() + 120
                            for pending in scans:
                                pending.cancel()
                            break
                        except Exception:
                            continue
                        if result:
                            scored_hits.append(result)
            if time.monotonic() < yahoo_retry_at:
                scan_note = "Yahoo Finance is rate-limiting full-filter checks. Price & gain quotes come from Stock Analysis."

        if configuration_changed.is_set() or market_session(datetime.now(MARKET_TIMEZONE)) != session:
            continue

        completed_at = datetime.now().astimezone().isoformat()
        quote_details = {quote["ticker"]: quote for quote in price_gain_rows}
        missing_quotes = [
            {"ticker": hit["ticker"], "session": session}
            for hit in scored_hits
            if hit["ticker"] not in quote_details
        ]
        for quote in enrich_quotes(missing_quotes):
            quote_details[quote["ticker"]] = {key: quote.get(key) for key in OVERVIEW_FIELDS.values()}
        for hit in scored_hits:
            detail = dict(hit)
            for key, value in quote_details.get(hit["ticker"], {}).items():
                if detail.get(key) is None or (isinstance(detail[key], float) and not math.isfinite(detail[key])):
                    detail[key] = value
            if session != "overnight":
                detail["support_checked"] = True
            session_hits[hit["ticker"]] = {**detail, "matched_at": completed_at}
        # Attach signals from the current analysis only, so cached quotes never imply a fresh signal.
        scanned = {hit["ticker"]: hit for hit in scored_hits}
        price_gain_rows = [
            {
                **quote,
                "exchange": quote.get("exchange") or scanned[quote["ticker"]].get("exchange"),
                "bounced_off": scanned[quote["ticker"]]["bounced_off"],
                "support_checked": True,
                "has_catalyst": scanned[quote["ticker"]]["has_catalyst"],
                "catalyst_headline": scanned[quote["ticker"]]["catalyst_headline"],
            }
            if session != "overnight" and quote["ticker"] in scanned else quote
            for quote in price_gain_rows
        ]
        rows = sorted(
            session_hits.values(),
            key=lambda hit: (hit["matched_at"], bool(hit["has_catalyst"]), hit["rel_volume"] or 0),
            reverse=True,
        )
        with scan_results_lock:
            latest_hits = rows
            latest_scan = completed_at
            latest_candidate_count = len(candidates)
            latest_match_count = len(scored_hits)
            latest_price_gain_rows = price_gain_rows
            latest_session = session
            latest_scan_note = scan_note

        if session != "overnight":
            cooldown = 0 if "ALERT_COOLDOWN_SEC" in disabled else config["ALERT_COOLDOWN_SEC"]
            for hit in sorted(scored_hits, key=lambda row: (bool(row["has_catalyst"]), row["rel_volume"]), reverse=True):
                dispatch_alerts(hit, cooldown)

        configuration_changed.wait(interval)


if __name__ == "__main__":
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    startup_output = os.fdopen(3, "w") if sys.argv[1:] == ["--announce-startup"] else None
    run_scanner(startup_output)
