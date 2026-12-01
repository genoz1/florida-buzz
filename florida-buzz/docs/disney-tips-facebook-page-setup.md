# Disney Tips Facebook Page setup

Goal: a second Facebook Page for Disney tips/interaction that still links
readers to tip/guide pages on [TheFloridaBuzz.com](https://thefloridabuzz.com).

You do **not** need a brand-new Meta Developer app if Florida Buzz posting
already works. Reuse the same app and create a Page access token for the
new Page.

Suggested Page name: **Disney World Tips Daily**

## What posts where

| Content | Facebook Page | Link goes to |
| --- | --- | --- |
| **Walt Disney World** tip/guide stories only | Disney tips Page | `thefloridabuzz.com/article/...` tip/guide |
| WDW tip park Reels | Disney tips Page | Florida Buzz article |
| Engagement this-or-that (Disney park choices) | Disney tips Page | Florida Buzz homepage / tip URL |
| Tips boost (WDW evergreen only, 3×/day) | Disney tips Page | Florida Buzz tip/guide URL |
| Universal / SeaWorld / beaches / space / cruises / other Florida tips | Florida Buzz | Florida Buzz article |
| News articles | Florida Buzz | Florida Buzz article |
| Brand / newsletter promos | Florida Buzz | Florida Buzz |
| Disney-news Reels | Florida Buzz | Florida Buzz article |

**Gate:** `isDisneyWorldTipsEligible` — a WDW park/planning signal is required.
Category `theme-parks`, kind `guide`, or `is_evergreen` alone is **not** enough.

Until `FB_TIPS_PAGE_ID` + `FB_TIPS_PAGE_ACCESS_TOKEN` are set, everything
keeps posting to Florida Buzz only.

## Community tips voice

Tips Page captions are scrubbed of news-brand openers (“from The Florida Buzz”,
“Here’s the latest…”) and framed like a tips community:

1. Useful tip text  
2. Light engage prompt (“Would you try this?”)  
3. Soft link line: `Full tip:` + thefloridabuzz.com URL  

Automatic cadence on the Tips Page (Eastern): tip Reel 10:30am, tips boost
8am / 12pm / 5pm, engagement ~1:30pm, plus guides as they publish.

## Step 1 — Create the Page

1. Open [Facebook Pages](https://www.facebook.com/pages/create) or Meta Business Suite → **Pages** → **Create Page**.
2. Choose **Page** (not a personal profile).
3. Name it something like **Disney World Tips Daily**.
4. Category: **Travel Website** or **Tour Guide**.
5. Skip fancy branding for now — you can add a cover later.
6. Make sure **your same Facebook admin account** that already manages Florida Buzz is an admin of this new Page.

## Step 2 — Confirm the Page ID

1. Open the new Page.
2. Go to **About** / **Page transparency** / **Page settings**.
3. Copy the numeric **Page ID**.
4. You’ll put this in DigitalOcean as `FB_TIPS_PAGE_ID`.

## Step 3 — Get a Page access token from your existing Meta app

1. Open [Meta for Developers](https://developers.facebook.com/apps/) and select the **same app** Florida Buzz already uses.
2. Open **Graph API Explorer**.
3. In the app dropdown, select that same app.
4. Under **User or Page**, generate/select a user token that can manage Pages
   (needs permissions you already use for Florida Buzz, typically including
   `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`).
5. Click **Get Page Access Token** / choose the new **Disney World Tips Daily** Page.
6. Copy that **Page access token**.

### Make it long-lived

If Graph API Explorer gave you a short-lived token:

1. Exchange it for a long-lived user token (same flow you used for Florida Buzz), then
2. Request a long-lived **Page** token for the tips Page, or
3. Use the same Business/System User method you already use for `FB_PAGE_ACCESS_TOKEN`.

If your current Florida Buzz token came from a System User in Business Manager,
add the new Page to that System User and generate a Page token there — cleanest path.

## Step 4 — Add env vars in DigitalOcean

In the Florida Buzz App Platform env:

```text
FB_TIPS_PAGE_ID=your_new_page_id
FB_TIPS_PAGE_ACCESS_TOKEN=your_new_page_token
FB_TIPS_PAGE_NAME=Disney World Tips Daily
```

Optional pause switch:

```text
FB_TIPS_PAGE_ENABLED=false
```

Redeploy after saving.

## Step 5 — Quick smoke test

From the app console / one-off run:

```bash
DRY_RUN=true node -e "
const { postToRoutedFacebookPages } = require('./lib/facebook');
postToRoutedFacebookPages(
  { kind: 'guide', is_evergreen: true, title: 'Rope drop tip' },
  { message: 'Dry-run tip', link: 'https://thefloridabuzz.com', dryRun: true }
).then(console.log);
"
```

Or boost one tip manually:

```bash
DRY_RUN=true node scripts/facebook-tips-boost.js
node scripts/facebook-tips-boost.js
```

Then confirm a real evergreen guide / tip Reel / tips boost:

- landed on **Disney World Tips Daily**
- caption feels tippy (not news-brand), with a Florida Buzz tip/guide URL
- Florida Buzz news still lands on the main Page

## Troubleshooting

- **Posts still go to Florida Buzz only** → tips env vars missing/not deployed, or `FB_TIPS_PAGE_ENABLED=false`
- **(#200) permission error** → Page token doesn’t include `pages_manage_posts` for the new Page
- **Wrong Page** → confirm `FB_TIPS_PAGE_ID` matches About → Page ID
- **Self-check alarms on facebook_tips** → only after tips credentials are configured; quiet means no successful tips posts in the lookback window
