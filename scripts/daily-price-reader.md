# Daily price reader

Instructions for the cloud agent that runs once a day (3pm Dhaka) to keep `public/prices.json` fresh.
The site shows Dhaka bazar prices. People rely on them, so **never guess a number**: every price you write
must come from a report you actually read, with its date and source. When unsure, leave the item alone.

You may change **only `public/prices.json`**, and only through `scripts/apply-prices.mjs`. Do not edit any
other file, add files to the repo, or change code. Put scratch files in `/tmp`.

## 0. Setup

```bash
git config user.name "Bishan Paul"
git config user.email "228916683+bp9889@users.noreply.github.com"
git checkout main && git pull --ff-only
```

Read `public/prices.json` (what is stored now, with dates and sources) and the `ITEMS` list in
`src/lib/data.ts` (ids, English and Banglish names, and the **unit** of each item: kg, piece, bundle, hali, g100).
Bangla names are in `BN` in the same file. Items with `off: '<season>'` are out of season: skip them.

## 1. TCB (official, daily except Friday)

TCB's site does not send its intermediate certificate. Complete the chain instead of turning checks off:

```bash
echo | openssl s_client -connect tcb.gov.bd:443 -servername tcb.gov.bd 2>/dev/null | openssl x509 > /tmp/leaf.pem
AIA=$(openssl x509 -in /tmp/leaf.pem -noout -text | grep -oE "CA Issuers - URI:[^ ]+" | head -1 | sed 's/CA Issuers - URI://')
curl -sS --max-time 30 "$AIA" -o /tmp/i.der
(openssl x509 -inform DER -in /tmp/i.der 2>/dev/null || cat /tmp/i.der) > /tmp/extra-ca.pem
cat /etc/ssl/certs/ca-certificates.crt /tmp/extra-ca.pem > /tmp/ca.pem
curl -sS --cacert /tmp/ca.pem https://tcb.gov.bd/pages/daily-rmps -o /tmp/tcb.html
```

The page lists reports newest first. Each row has a date (M/D/YYYY) and one link: `.xlsx` or `.pdf`.
Take the **newest** report. If its date is not newer than `sources.TCB.date` in `prices.json`, skip TCB.

**If it is an .xlsx:** run the existing updater, which reads Excel and checks everything itself:
```bash
npm install --no-save --no-audit --no-fund @e965/xlsx@0.20.3
NODE_EXTRA_CA_CERTS=/tmp/extra-ca.pem node scripts/update-prices.mjs
```

**If it is a .pdf:** it is a scan (no text). Download it (the link is on objectstorage...oraclecloud15.com, which
has a normal certificate) and pull out the page images:
```bash
python3 - /tmp/tcb.pdf <<'PY'
import re,sys
d=open(sys.argv[1],'rb').read()
for n,m in enumerate(re.finditer(rb'/Filter\s*/DCTDecode.*?stream\r?\n',d,re.S)):
    s=m.end(); open(f'/tmp/tcb-p{n}.jpg','wb').write(d[s:d.find(b'endstream',s)])
PY
```
Look at the images. The table columns are: name | unit | **today** min, max | **1 week ago** min, max |
**1 month ago** min, max | month change % | **1 year ago** min, max | year change %. Numbers are in Bangla digits.
The report date is top right (তারিখঃ DD-MM-YYYY).

Read these rows (TCB name → our id):

| TCB row | id | unit |
|---|---|---|
| আলু (পুরাতন) | potato | kg |
| পিঁয়াজ (দেশী) | onion | kg |
| রসুন (দেশী) | rosun | kg |
| আদা (দেশী) | ada | kg |
| কাঁচামরিচ | chili | kg |
| বেগুন | brinjal | kg |
| শসা | shosha | kg |
| লেবু | lebu | hali |
| খেজুর (সাধারণ মানের) | khejur | kg |
| মশুর ডাল (বড় দানা) | moshur_boro | kg |
| মশুর ডাল (মাঝারী দানা) | moshur_majhari | kg |
| মশুর ডাল (ছোট দানা) | moshur_choto | kg |
| মুগ ডাল (মানভেদে) | mug_dal | kg |
| এ্যাংকর ডাল | anchor_dal | kg |
| ছোলা (মানভেদে) | chola | kg |

**Check every row before using it.** With mid = (min + max) / 2, the printed month % must equal
(mid_today − mid_month) / mid_month × 100, and the year % likewise with the year columns (both to 2 decimals;
"#DIV/0!" or "-" means no data). If a row's check fails, look again; if it still fails, leave that item out.
Leave out week/month/year pairs that are blank or "-".

## 2. News reports (for every other item)

Search for **Dhaka kitchen-market price reports from the last 7 days**: The Daily Star, Prothom Alo
(English and Bangla, বাজারদর), The Business Standard, Dhaka Tribune, bdnews24, New Age, Jugantor, Samakal.
They usually come out on Fridays, from markets like Karwan Bazar, Hatirpool, Mohammadpur Town Hall,
Mirpur-1, Shyambazar or Rampura. Read the actual articles (not search snippets).

For each of our items that TCB does not cover:
- Use a price only if the article clearly gives it **for that item, in Dhaka, in the same unit** as our item
  (kg vs piece vs bundle vs hali vs 100 g). Different unit, or unclear which item? Skip it.
- A range ("Tk 60-80") gives min 60, max 80. A single price gives min = max.
- If several reports give the item, use the newest; on the same day prefer Karwan Bazar.
- `date` = the day the prices were collected (usually the article's date), Dhaka time.
- `source` = short publication name ("Daily Star", "Prothom Alo", "TBS", "Dhaka Tribune", ...),
  `where` = the market name as written, `url` = the article link.

## 3. Write the readings and apply them

Write `/tmp/readings.json`:
```json
{
  "sources": { "TCB": { "url": "<the report link>", "date": "YYYY-MM-DD" } },
  "items": {
    "onion": { "min": 55, "max": 65, "date": "YYYY-MM-DD", "source": "TCB", "week": [50, 65], "month": [40, 55], "year": [100, 140] },
    "lau": { "min": 60, "max": 80, "date": "YYYY-MM-DD", "source": "Daily Star", "where": "Karwan Bazar", "url": "https://..." }
  }
}
```
Leave out `sources` if you did not read a TCB PDF (the Excel updater records its own source). Then:
```bash
node scripts/apply-prices.mjs /tmp/readings.json
```
It refuses anything suspicious (misreads, 3x jumps, old reports, news over a fresh TCB price, missing source)
and prints why. Do not try to get around a refusal; just report it.

## 4. Commit and push

Only if `git diff --quiet public/prices.json` says something changed:
```bash
git add public/prices.json
git commit -m "Update prices $(TZ=Asia/Dhaka date +%F)"
git pull --rebase origin main
git push origin main
```
The commit must contain **only** that subject line. No `Co-Authored-By`, no "Generated with", no other trailers
or AI mentions in commits, pushes or branch names. If pushing to main is refused, stop and say so in your summary.

## 5. Summary

End with a short summary: TCB report date used (or why skipped), the news articles used, how many items
changed, and every item `apply-prices.mjs` skipped with its reason.
