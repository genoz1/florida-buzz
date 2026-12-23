# Florida Buzz cost optimization

This document records the hosting architecture prepared for Florida Buzz (`hammerhead-app`, thefloridabuzz.com). It does not change Health Rep Careers, Cartzilla, or Villages Golf Cart Trader.

## Why the 16 GB instance exists

Measured production memory (4–22 Dec 2026) is usually under 1 GB, with rare peaks up to 13.52 GB. The web process currently also runs:

- article / guide / dining AI jobs
- image generation, review, and Jimp compression
- Facebook park Reel ffmpeg
- podcast weekly generation
- YouTube stills render (4K pan filters, ffmpeg, Jimp)

Those heavy jobs can overlap. Dining directory previously launched five park refreshes at once. The instance was sized for the worst overlapping media job, not for page traffic.

## Target architecture

Keep the current `apps-d-4vcpu-16gb` service until the split is proven.

Then:

| Component | Size | Role | Monthly |
| --- | --- | --- | --- |
| Web service | `apps-s-1vcpu-2gb` ($25) | HTTP + light social/newsletter crons (`FB_PROCESS_ROLE=web`) | $25 |
| Scheduled dispatcher job | `apps-s-2vcpu-4gb` ($50 equivalent, billed only while running) | `node scripts/job-dispatcher.js` every 15 minutes | usage |

Dispatcher claims use `scheduled_job_runs.job_key` so two overlapping runners cannot publish the same slot. Missed slots stay recoverable for 26 hours, oldest first, capped per tick.

Jobs on App Platform are billed per second while running. A 4 GB job running about 80–120 hours/month is roughly $5–$8. Target total: about $30–$40, inside the $34–$60 band if job runtime stays in that range. YouTube renders that regularly exceed 4 GB need `apps-d-2vcpu-8gb` for the job only.

Do not switch `FB_PROCESS_ROLE=web` until the dispatcher job exists. Default remains `all`.

## Dispatcher cutover

Apply `supabase/migrations/20261223013000_scheduled_job_runs.sql` and `supabase/migrations/20261223020000_scheduled_job_runs_cutover.sql` before the first dispatcher run.

Set `FB_DISPATCH_CUTOVER_AT` to the instant the web service stops owning heavy jobs. The dispatcher will not execute without that timestamp. Slots before the timestamp are reconciled from existing articles, guides, image-repair rows, restaurant refreshes, and park Reel `post_log` rows. A completed pre-cutover slot is recorded and not published again. A slot with no completion evidence is recovered once. Unverified slots are skipped.

`DRY_RUN=true` lists due slots and writes nothing to `scheduled_job_runs`.

Keep the web service on `apps-d-4vcpu-16gb` with `FB_PROCESS_ROLE` unset until this cutover is approved. Switch the web service to `FB_PROCESS_ROLE=web` in the same change that enables the dispatcher job. Do not leave both schedulers active.

## Rollback

1. Set the web service `FB_PROCESS_ROLE` back to `all` (or unset it).
2. Remove or disable the dispatcher job component.
3. Restore instance size `apps-d-4vcpu-16gb` if it was reduced.
4. Redeploy the previous healthy commit if the new revision misbehaves.

## What this change does not do

- It does not downgrade production capacity in the same deploy.
- It does not change article, guide, image, or research models.
- It does not pause or merge Supabase projects.
