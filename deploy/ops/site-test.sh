#!/bin/sh
# Runs inside a throwaway alpine container on the Docker bridge network; calls rbbrowser's scrape API for a list of sites.
apk add -q --no-cache curl jq >/dev/null 2>&1
B=${RBB:-http://172.16.0.4:3900}
t() { # name url [engine]
  ENG=${3:-auto}
  R=$(curl -s -m 150 -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
      -d "{\"url\":\"$2\",\"engine\":\"$ENG\",\"maxChars\":400}" "$B/v2/scrape")
  echo "$R" | jq -r --arg n "$1" --arg e "$ENG" '
    (.data.metadata // {}) as $m |
    "\(if .success and ($m.blocked|not) and ((.data.markdown // "")|length) > 150 then "OK " else "BLK" end) | \($n) [\($e)] | engine=\($m.engine // "-") status=\($m.statusCode // "-") | \($m.blocked // .error // "") | \((.data.markdown // "")|length) chars | \((.data.markdown // "")[0:110]|gsub("\n";" "))"' 2>/dev/null || echo "ERR | $1 | $(echo "$R" | head -c 200)"
}
echo "=== rbbrowser site test $(date -u)"
t "Wikipedia"            "https://en.wikipedia.org/wiki/T%2B1_settlement"
t "RBI press"            "https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx"
t "SEBI circulars"       "https://www.sebi.gov.in/sebiweb/home/HomeAction.do?doListing=yes&sid=1&ssid=7&smid=0"
t "Screener INFY"        "https://www.screener.in/company/INFY/"
t "BusinessLine markets" "https://www.thehindubusinessline.com/markets/"
t "Economic Times mkts"  "https://economictimes.indiatimes.com/markets"
t "Moneycontrol news"    "https://www.moneycontrol.com/news/business/markets/"
t "NSE quote page"       "https://www.nseindia.com/get-quotes/equity?symbol=INFY"
t "NSE quote page"       "https://www.nseindia.com/get-quotes/equity?symbol=INFY" browser
t "NSE API quote"        "https://www.nseindia.com/api/quote-equity?symbol=INFY"
t "NSE archives (bhav)"  "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
t "BSE quote API"        "https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=500209&seriesid="
t "Yahoo INFY.NS"        "https://query1.finance.yahoo.com/v8/finance/chart/INFY.NS?range=1d&interval=1d"
t "Google Finance"       "https://www.google.com/finance/quote/INFY:NSE"
t "MakeMyTrip flights"   "https://www.makemytrip.com/flights/"
t "Google Flights"       "https://www.google.com/travel/flights?q=flights%20from%20HYD%20to%20BOM"
t "ixigo flights"        "https://www.ixigo.com/flights"
echo "=== done"
