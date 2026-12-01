// Shared Facebook Page posting helper, used by scripts/automate.js (article
// posts) and scripts/generate-guide.js (evergreen guide posts).
// Supports the main Florida Buzz Page plus an optional Disney tips Page.
const { logPost, extractUrlFromText } = require('./postLog');
const {
  formatTipsPageCaption,
  getFacebookPageCredentials,
  resolveFacebookPageConfigs,
  tipsPageLinkLine,
} = require('./facebookPages');

const { trackSocialUrl, trackSocialText, facebookTrackingAccount } = require('./socialTracking');

const { compactSocialPreview } = require('./socialPreview');

const GRAPH_BASE = 'https://graph.facebook.com/v19.0';

/**
 * linkPlacement:
 * - 'caption' — append the URL to the photo/video caption (reliable site traffic).
 * - 'first_comment' — keep the caption link-free and post the URL as the first
 *   comment. Only use when the Page token can create comments; otherwise the
 *   post ships with no path back to the site.
 * @param {'caption'|'first_comment'} linkPlacement
 */
async function commentOnFacebookPost(postId, message, accessToken) {
  if (!postId || !message) return null;
  const res = await fetch(`${GRAPH_BASE}/${postId}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message,
      access_token: accessToken,
    }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload.error) {
    console.error(`  [warn] Facebook first-comment failed: ${JSON.stringify(payload)}`);
    return null;
  }
  return payload.id || null;
}

/**
 * @param {string} link
 * @param {'article'|'buzz_board'|'guide'} [kind='article']
 */
function firstCommentMessage(link, kind = 'article') {
  const { clickHereStoryLine } = require('./socialTracking');
  if (!link) return '';
  if (kind === 'buzz_board') {
    return `Continue the chat on Buzz Board (saves your answer + joins the community):\n${link}`;
  }
  if (kind === 'guide') {
    return clickHereStoryLine(link, { kind: 'guide' });
  }
  return clickHereStoryLine(link, { kind: 'story' });
}

/**
 * Publish a vertical MP4 as a Facebook Reel (not a regular Page /videos post).
 * Regular /videos uploads of 9:16 files often show letterboxed in feed; Reels
 * stay full-bleed. Uses Meta's 3-step video_reels + rupload file_url flow.
 * @see https://developers.facebook.com/docs/video-api/guides/reels-publishing/
 */
async function publishFacebookReel({
  videoUrl,
  description,
  title = null,
  accessToken = process.env.FB_PAGE_ACCESS_TOKEN,
  pageId = process.env.FB_PAGE_ID,
  logPlatform = 'facebook',
}) {
  if (!pageId || !accessToken) {
    throw new Error('FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN required for Reel publish');
  }
  if (!videoUrl) throw new Error('videoUrl required for Reel publish');
  description = trackSocialText(description, {
    account: facebookTrackingAccount({ pageId, logPlatform }),
  });

  const startRes = await fetch(`${GRAPH_BASE}/${pageId}/video_reels`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      upload_phase: 'start',
      access_token: accessToken,
    }),
  });
  const startPayload = await startRes.json().catch(() => ({}));
  if (!startRes.ok || startPayload.error || !startPayload.video_id) {
    throw new Error(`Facebook Reel start failed: ${JSON.stringify(startPayload)}`);
  }

  const videoId = startPayload.video_id;
  const uploadUrl = startPayload.upload_url
    || `https://rupload.facebook.com/video-upload/v19.0/${videoId}`;

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${accessToken}`,
      file_url: videoUrl,
    },
  });
  const uploadPayload = await uploadRes.json().catch(() => ({}));
  if (!uploadRes.ok || uploadPayload.error || uploadPayload.success === false) {
    throw new Error(`Facebook Reel upload failed: ${JSON.stringify(uploadPayload)}`);
  }

  const finishBody = {
    upload_phase: 'finish',
    video_id: videoId,
    video_state: 'PUBLISHED',
    description: description || '',
    access_token: accessToken,
  };
  if (title) finishBody.title = title;

  const finishRes = await fetch(`${GRAPH_BASE}/${pageId}/video_reels`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(finishBody),
  });
  const finishPayload = await finishRes.json().catch(() => ({}));
  if (!finishRes.ok || finishPayload.error) {
    throw new Error(`Facebook Reel finish failed: ${JSON.stringify(finishPayload)}`);
  }

  return {
    id: videoId,
    postId: finishPayload.post_id || videoId,
    videoId,
    finish: finishPayload,
  };
}

async function postToFacebookPage({
  message,
  link,
  imageUrl,
  videoUrl,
  dryRun = false,
  logDetail = null,
  returnResult = false,
  linkPlacement = 'caption',
  linkCommentKind = 'article',
  firstCommentText = null,
  /** When true + videoUrl, publish via /video_reels (vertical Reel) instead of /videos. */
  asReel = false,
  reelTitle = null,
  /** Override Page credentials (tips page / multi-page). */
  pageId = null,
  accessToken = null,
  logPlatform = null,
  pageKey = null,
  pageLabel = null,
}) {
  const page = pageId && accessToken
    ? {
      pageId,
      accessToken,
      logPlatform: logPlatform || (pageKey === 'tips' ? 'facebook_tips' : 'facebook'),
      label: pageLabel || (pageKey === 'tips' ? 'Disney tips page' : 'Florida Buzz'),
      key: pageKey || 'main',
    }
    : getFacebookPageCredentials(pageKey === 'tips' ? 'tips' : 'main');

  const resolvedPageId = pageId || page.pageId;
  const resolvedToken = accessToken || page.accessToken;
  const resolvedLogPlatform = logPlatform || page.logPlatform || 'facebook';
  const resolvedLabel = pageLabel || page.label || 'Facebook';

  const tracking = { account: facebookTrackingAccount({
    pageKey: pageKey || page.key, logPlatform: resolvedLogPlatform, pageId: resolvedPageId,
  }) };
  link = trackSocialUrl(link, tracking);
  message = trackSocialText(message, tracking);
  firstCommentText = trackSocialText(firstCommentText, tracking);
  // Compact when the destination is a story (full /article/ or short /go/s/ vanity).
  if (/\/(?:article|go\/s\/[a-z]+)\/[a-z0-9-]+/i.test(String(link || ''))) {
    message = compactSocialPreview(message);
  }
  let postMessage = message;
  if ((pageKey === 'tips' || resolvedLogPlatform === 'facebook_tips') && link) {
    postMessage = formatTipsPageCaption({ message, link });
  }

  const putLinkInFirstComment = linkPlacement === 'first_comment' && Boolean(link);
  const resolveFirstComment = () => {
    if (firstCommentText) return firstCommentText;
    if (pageKey === 'tips' || resolvedLogPlatform === 'facebook_tips') {
      return tipsPageLinkLine(link) || firstCommentMessage(link, linkCommentKind);
    }
    return firstCommentMessage(link, linkCommentKind);
  };

  if (dryRun) {
    const linkNote = putLinkInFirstComment
      ? ` (link in first comment: ${link})`
      : (link ? ` (link: ${link})` : '');
    const videoNote = videoUrl
      ? ` (${asReel ? 'reel' : 'video'}: ${videoUrl})`
      : imageUrl ? ` (image: ${imageUrl})` : '';
    console.log(`  [dry-run] Would post to ${resolvedLabel}: "${postMessage}"${linkNote}${videoNote}`);
    return returnResult
      ? { ok: true, dryRun: true, linkPlacement, asReel: Boolean(asReel && videoUrl), pageKey: page.key || pageKey || 'main' }
      : true;
  }

  const captionAlreadyHasLink = (base) => {
    if (!link || !base) return false;
    const text = String(base);
    if (text.includes(link)) return true;
    try {
      const path = new URL(link).pathname;
      return Boolean(path && path !== '/' && text.includes(path));
    } catch {
      return false;
    }
  };
  // Prefer a labeled link line; skip when the caller already embedded the URL
  // (park Reels / guide Reels captions often include "Full story:" already).
  const captionWithLink = (base) => {
    if (!link) return base;
    if (captionAlreadyHasLink(base)) return base;
    return `${base}\n\n${resolveFirstComment()}`;
  };

  if (videoUrl) {
    if (!resolvedPageId || !resolvedToken) {
      console.log(`  [skip] ${resolvedLabel} credentials not set — skipping Facebook video post.`);
      return false;
    }
    const description = putLinkInFirstComment
      ? postMessage
      : captionWithLink(postMessage);

    let payload;
    if (asReel) {
      try {
        payload = await publishFacebookReel({
          videoUrl,
          description,
          title: reelTitle,
          pageId: resolvedPageId,
          accessToken: resolvedToken,
          logPlatform: resolvedLogPlatform,
        });
      } catch (err) {
        const errText = err.message || String(err);
        await logPost({ platform: resolvedLogPlatform, status: 'failed', detail: errText });
        throw err;
      }
    } else {
      const res = await fetch(`${GRAPH_BASE}/${resolvedPageId}/videos`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_url: videoUrl, description, access_token: resolvedToken }),
      });
      payload = await res.json().catch(() => ({}));
      if (!res.ok || payload.error) {
        const errText = JSON.stringify(payload);
        await logPost({ platform: resolvedLogPlatform, status: 'failed', detail: errText });
        throw new Error(`Facebook video post failed: ${errText}`);
      }
    }

    const postId = payload.postId || payload.id || null;
    let commentId = null;
    if (putLinkInFirstComment && postId) {
      commentId = await commentOnFacebookPost(postId, resolveFirstComment(), resolvedToken);
    }
    const loggedLink = putLinkInFirstComment
      ? (commentId ? link : null)
      : (link || extractUrlFromText(description) || null);
    await logPost({
      platform: resolvedLogPlatform,
      status: 'success',
      detail: logDetail || postMessage.slice(0, 100),
      link: loggedLink,
    });
    return returnResult
      ? {
        ok: true,
        postId,
        commentId,
        linkPlacement,
        asReel: Boolean(asReel),
        videoId: payload.videoId || payload.id || null,
        pageKey: page.key || pageKey || 'main',
      }
      : true;
  }
  if (!resolvedPageId || !resolvedToken) {
    console.log(`  [skip] ${resolvedLabel} credentials not set — skipping Facebook post.`);
    return false;
  }

  // If we have an image, attach it directly via the /photos endpoint rather
  // than posting a bare link and relying on Facebook's own crawler to scrape
  // an og:image preview. That scrape-and-cache approach is timing-sensitive —
  // if Facebook's fetch of the image is slow (e.g. right after an image
  // finishes processing/uploading) it can silently fall back to a stale
  // cached image from an earlier, unrelated post on the same domain. Posting
  // the photo directly removes that failure mode entirely: the image shown
  // is always exactly the one we choose.
  if (imageUrl) {
    const caption = putLinkInFirstComment
      ? postMessage
      : captionWithLink(postMessage);
    const res = await fetch(`${GRAPH_BASE}/${resolvedPageId}/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: imageUrl,
        caption,
        access_token: resolvedToken,
      }),
    });

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.error) {
      const errText = JSON.stringify(payload);
      console.error(`  [error] ${resolvedLabel} photo post failed: ${errText}`);
      await logPost({ platform: resolvedLogPlatform, status: 'failed', detail: errText });
      return false;
    }

    const postId = payload.post_id || payload.id;
    let commentId = null;
    if (putLinkInFirstComment && postId) {
      commentId = await commentOnFacebookPost(postId, resolveFirstComment(), resolvedToken);
    }

    const loggedLink = putLinkInFirstComment
      ? (commentId ? link : null)
      : (link || extractUrlFromText(caption) || null);
    await logPost({
      platform: resolvedLogPlatform,
      status: 'success',
      detail: logDetail || postMessage.slice(0, 100),
      link: loggedLink,
    });
    if (!returnResult) return true;
    return {
      ok: true,
      postId,
      photoId: payload.id || null,
      commentId,
      linkPlacement,
      pageKey: page.key || pageKey || 'main',
    };
  }

  // No image available for this post (e.g. engagement posts, or a fallback
  // if image storage failed upstream) — fall back to the original link-only
  // post, same behavior as before. first_comment only works when we already
  // have a native post id, so bare link posts keep the link on the post.
  const body = {
    message: postMessage,
    access_token: resolvedToken,
  };
  if (link && !putLinkInFirstComment) body.link = link;

  const res = await fetch(`${GRAPH_BASE}/${resolvedPageId}/feed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload.error) {
    const errText = JSON.stringify(payload);
    console.error(`  [error] ${resolvedLabel} post failed: ${errText}`);
    await logPost({ platform: resolvedLogPlatform, status: 'failed', detail: errText });
    return false;
  }

  let commentId = null;
  if (putLinkInFirstComment && payload.id) {
    commentId = await commentOnFacebookPost(payload.id, resolveFirstComment(), resolvedToken);
  }

  const loggedLink = putLinkInFirstComment
    ? (commentId ? link : null)
    : (link || extractUrlFromText(body.message) || null);
  await logPost({
    platform: resolvedLogPlatform,
    status: 'success',
    detail: logDetail || postMessage.slice(0, 100),
    link: loggedLink,
  });
  return returnResult
    ? { ok: true, postId: payload.id, photoId: null, commentId, linkPlacement, pageKey: page.key || pageKey || 'main' }
    : true;
}

/**
 * Post to the correct Page(s) based on content routing (tips vs Florida Buzz).
 * Returns true if at least one target succeeded.
 */
async function postToRoutedFacebookPages(content, postArgs = {}) {
  const pages = resolveFacebookPageConfigs(content);
  if (!pages.length) {
    // Fall back to legacy single-page behavior.
    return postToFacebookPage(postArgs);
  }
  let anyOk = false;
  for (const page of pages) {
    console.log(`  Facebook target: ${page.label} (${page.key})`);
    const ok = await postToFacebookPage({
      ...postArgs,
      pageId: page.pageId,
      accessToken: page.accessToken,
      logPlatform: page.logPlatform,
      pageKey: page.key,
      pageLabel: page.label,
      linkCommentKind: postArgs.linkCommentKind
        || (page.key === 'tips' ? 'guide' : 'article'),
    });
    if (ok) anyOk = true;
  }
  return anyOk;
}

module.exports = {
  postToFacebookPage,
  postToRoutedFacebookPages,
  publishFacebookReel,
  commentOnFacebookPost,
  firstCommentMessage,
};
