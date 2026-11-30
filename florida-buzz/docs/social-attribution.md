# Social attribution in GA4

Every new automated outbound website link is tagged at the publishing boundary.
The URL path, unrelated query parameters and fragment are preserved. External
sources, affiliate destinations, media upload URLs, private/admin links and site
navigation are not retagged.

| Account | utm_source | utm_medium | utm_campaign | Profile website link |
| --- | --- | --- | --- | --- |
| Florida Buzz Facebook | facebook | organic_social | florida_buzz | https://thefloridabuzz.com/go/social/facebook |
| Disney World Tips Daily Facebook | facebook | organic_social | disney_world_tips_daily | https://thefloridabuzz.com/go/social/facebook-tips |
| Florida Buzz Instagram | instagram | organic_social | florida_buzz | https://thefloridabuzz.com/go/social/instagram |
| Florida Buzz Threads | threads | organic_social | florida_buzz | https://thefloridabuzz.com/go/social/threads |
| Disney World Tips Daily Pinterest | pinterest | organic_social | disney_world_tips_daily | https://thefloridabuzz.com/go/social/pinterest |
| Florida Buzz YouTube | youtube | organic_social | florida_buzz | https://thefloridabuzz.com/go/social/youtube |

`utm_content` identifies the article slug, destination/tool, or existing creative
identifier. Profile redirects use `profile`. Existing UTMs are replaced with the
actual publishing platform/account so copying a link from another channel does
not misattribute the visit. This standard applies to newly published links;
existing social posts are not rewritten retroactively.

Facebook photos, feed posts, videos, Reels and custom first comments are covered.
Instagram/Threads captions and Pinterest image/video Pins are covered. YouTube
uploads and description refreshes retag site links while preserving third-party
references. Tagged links remain whole when Threads prose must be shortened.
Legacy `/go/buzz` and `/go/ig` redirects preserve the inbound UTM fields. Their
untagged legacy defaults remain available for old posts.

Use the profile website links above in the corresponding external account bio.
They issue a 302 no-store redirect to the homepage with the right labels.
Canonical website/footer/schema social profile URLs remain untagged.
No new environment variables or API credentials are required.

In GA4 Traffic acquisition, use Session source / medium with Session campaign.
Session manual ad content gives the article/creative identifier. GA4 measures
site visits from these URLs, not in-app likes/comments or every platform click.
Instagram caption and YouTube Shorts description links can still be non-clickable;
profile website links provide a clickable tracked route where the platform allows.
Analytics consent, blockers and reporting latency still affect reported visits.
