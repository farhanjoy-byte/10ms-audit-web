# 10MS Audit: Content Completeness (web version)

The Project Tracking Automation sheet, rebuilt as a fast website. It shows the same report
(Daily Exam, Recorded Class, Lecture Slide and Lecture Sheet for every scheduled class)
and gives the same answers, in seconds instead of minutes.

**Same logic.** `lib/core.js` is the Apps Script matching code, copied as it is. The tests
run the original `Code.gs` and this app side by side: all 35 rows x 4 columns of the
13 to 15 Dec report come out identical, including which link gets picked.

**Faster.** The sheet asked 10MS one question at a time. This app asks up to 8 at once and
remembers answers for 3 minutes. Rows appear right away and statuses fill in as they arrive.

**No token pasting.** The server logs in to 10MS by itself with the liveclass_ops account,
keeps the token in a hidden `_WebApp State` tab and renews it every night.

**One source of truth.** Prog+Course and Manual Overrides stay in the same Google Sheet, so
the sheet, the website and the Chat snapshots always agree.

## Who sees what
| | Report | Prog+Course | Overrides | Settings |
|---|---|---|---|---|
| Admin (`ADMIN_EMAILS`, default farhan.joy@10minuteschool.com) | yes | yes | yes | yes |
| Any other @10minuteschool.com account | yes | no | no | no |

This is checked on the server, not just hidden in the menu.

People sign in with their **10 Minute School account** (email and password, checked by
10MS itself). Google sign-in is optional (step 4). The admin can also use `ADMIN_PASSWORD`.

## Setup

### 1. Let the website reach the sheet (Apps Script bridge, 3 minutes)
1. Open the Project Tracking Automation sheet, then **Extensions → Apps Script**.
2. Next to **Files**, click **+ → Script** and name it `WebAppBridge`. Paste in the
   `WebAppBridge.gs` you received (it already has the secret filled in), then save.
3. Click **Deploy → New deployment**, choose the type **Web app**, and set:
   *Execute as:* **Me**. *Who has access:* **Anyone**.
4. Click **Deploy**, allow access, and copy the **Web app URL** (it ends in `/exec`).

"Anyone" only means the URL is reachable. Every request must carry the secret, and only
your Vercel server knows it.

### 2. GitHub
```bash
git init && git add . && git commit -m "10MS Audit web app"
git branch -M main
git remote add origin https://github.com/<you>/10ms-audit-web.git
git push -u origin main
```

### 3. Vercel
1. Go to **Add New → Project** and import the repo. Framework: **Other**. Leave the build
   command and output folder empty.
2. Open **Environment Variables** and paste the whole `vercel.env` file into the first Key
   box. Vercel splits it into separate variables by itself. Then set `SHEETS_BRIDGE_URL` to
   the URL from step 1.
3. Click **Deploy**. Open the site and log in as admin. **Settings** shows whether the sheet,
   the 10MS login and the token are all working.

### 4. Google sign-in (optional)
In Google Cloud Console, go to **APIs & Services → Credentials → Create OAuth client ID →
Web application**. Add your Vercel URL under *Authorized JavaScript origins*. Put the client
ID in `GOOGLE_CLIENT_ID` and redeploy. After that, a "Google" tab appears on the login page
for @10minuteschool.com accounts.

### 5. Apps Script snapshots
Apply `APPS_SCRIPT_PATCH.md`. After that, the 9 AM and 1 AM Chat snapshots use the token
the website keeps fresh. You can also remove the 5-minute trigger now.

## Daily use
- **Dates:** the default is the past 7 days plus the next 7. There are quick buttons for
  today, yesterday and tomorrow, plus *তারিখ বাছাই* for any range. The URL remembers your
  choice.
- **Search and filters:** filter by program or status. Clicking a number card filters by it.
- **Refresh** checks everything again from 10MS. **CSV** downloads what you are looking at.
- **Admin, set a status by hand:** hover a status and click the pencil. It is saved in the
  Manual Overrides tab and survives every refresh.
- **Admin, Prog+Course:** add, edit or delete rows. A class that shows "ম্যাপিং নেই" has a
  *ম্যাপ করুন* button that fills the form for you. Paste any 10MS content link and the IDs
  fill in by themselves.

## Developers
```bash
npm install
cp .env.example .env.local    # fill in
npm run dev                   # http://localhost:3000
```
Tests (offline): put `sheets.json` (the exported sheet) and the current `Code.gs` in
`testdata/`, then run `npm test` and `node tests/bridge.js testdata/sheets.json`.

When you change a matching function in `Code.gs`, paste the same function over its
namesake in `lib/core.js` and run the tests again.

Instead of the bridge, a Google service account also works: set
`GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` and `AUDIT_SPREADSHEET_ID`.

## Security
- Passwords, tokens and secrets live only in Vercel's environment variables, never in the
  code or the browser. The 10MS token never reaches anyone's browser.
- Logins are signed, HttpOnly cookies that last 7 days.
- Anyone who can edit the sheet can read the token in `_WebApp State`, just as they could
  read Script Properties before.
