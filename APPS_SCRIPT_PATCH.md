# Apps Script patch — share the web app's token

The 9 AM / 1 AM Chat snapshots still run in Apps Script and still need a 10MS
token. After this patch they read the token the web app keeps fresh in the
hidden `_WebApp State` tab, so you never paste a token into Script Properties again.

Replace `getAuthToken_()` in Code.gs with:

```javascript
function getAuthToken_() {
  // 1) Token kept fresh by the web app (hidden "_WebApp State" tab, cell B1)
  try {
    const state = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("_WebApp State");
    if (state) {
      const shared = String(state.getRange("B1").getValue() || "").trim().replace(/^Bearer\s+/i, "");
      if (shared && !isJwtExpired_(shared)) return shared;
    }
  } catch (error) {
    Logger.log("Shared token read failed: %s", error.message);
  }

  // 2) Old behaviour: Script Properties
  const properties = PropertiesService.getScriptProperties();
  const token =
    properties.getProperty("TEN_MS_AUTH_TOKEN") ||
    properties.getProperty("TENMS_AUTH_TOKEN");

  if (!token) {
    throw new Error(
      "No 10MS token: open the web app once (it renews automatically) or add TEN_MS_AUTH_TOKEN in Script properties."
    );
  }
  return String(token).trim().replace(/^Bearer\s+/i, "");
}

function isJwtExpired_(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(Utilities.newBlob(Utilities.base64Decode(part)).getDataAsString());
    return json.exp && json.exp * 1000 < Date.now() + 10 * 60 * 1000;
  } catch (error) {
    return false;
  }
}
```

Optional: the web app now does what the 5‑minute trigger did, faster and on demand.
You can remove it (10MS Audit → Remove my 5-minute trigger). The Chat snapshot
triggers call `refreshAutomationReport()` themselves, so they keep working.

The web app renews the token by itself: whenever it is used, and once a day
at 12:30 AM Dhaka time (before the 1 AM personal run) through a Vercel Cron (`/api/cron-renew`, needs `CRON_SECRET`
set in Vercel). So the 9 AM snapshot always finds a valid token.
