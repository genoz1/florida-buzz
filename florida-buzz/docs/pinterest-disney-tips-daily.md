# Pinterest — Disney World Tips Daily

Account: [disneyworldtipsdaily](https://www.pinterest.com/disneyworldtipsdaily/)  
Publisher / destination site: **Florida Buzz** → [thefloridabuzz.com](https://thefloridabuzz.com)

## Boards (do not auto-create)

| Board | Env var |
| --- | --- |
| Disney World Planning Tips (fallback) | `PINTEREST_BOARD_ID` or `PINTEREST_BOARD_PLANNING` |
| Disney World Dining & Snacks | `PINTEREST_BOARD_DINING` |
| Disney World Resorts & Hotels | `PINTEREST_BOARD_RESORTS` |
| Disney World Rides & Park Strategies | `PINTEREST_BOARD_RIDES` |
| Disney World on a Budget | `PINTEREST_BOARD_BUDGET` |
| Disney World Packing & Family Tips | `PINTEREST_BOARD_PACKING` |

Resolve live IDs (never prints tokens):

```bash
node scripts/list-pinterest-boards.js
```

Copy the suggested env lines into DigitalOcean, then redeploy.

## What gets pinned

Only Walt Disney World planning content (parks, rides, dining, resorts, tickets,
budget, packing, transportation, seasonal planning, Disney Springs).

Excluded: general Florida news, city roundups, beaches, space, Universal,
SeaWorld, Disney cruises, Disneyland, brand/newsletter promos.

Shared gate: `lib/pinterestEligibility.js` → `lib/pinterestPublish.js`.

## After deploy

1. Confirm homepage `<head>` has:
   `<meta name="p:domain_verify" content="7f176fa7f8cdc478354ee286f0c9b8eb"/>`
2. Run `node scripts/list-pinterest-boards.js` on the droplet/app console
3. Pin one eligible guide (or `DRY_RUN=true` then live) and confirm the board
