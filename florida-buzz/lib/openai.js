// OpenAI retired gpt-image-1 on October 23, 2026.
// Preserve the existing prompts, quality, size, and base64 image contract.
const { logAiUsage } = require('./aiUsage');
const { createImageApiError } = require('./imageApiErrors');
const IMAGE_MODEL = 'gpt-image-2.5-sunburst';

function requestIdFrom(res) {
  return res?.headers?.get?.('x-request-id') || res?.headers?.get?.('openai-request-id') || null;
}

async function throwImageApiError(res, { endpoint, model }) {
  const errText = await res.text();
  const err = createImageApiError({
    status: res.status,
    bodyText: errText,
    headers: res.headers,
    model,
    endpoint,
  });
  console.error(
    `[openai] ${endpoint} failed status=${res.status} kind=${err.kind}`
    + ` request_id=${err.requestId || 'none'} model=${model}`
    + ` moderation_stage=${err.moderationStage || 'n/a'} at=${err.timestamp}`
  );
  throw err;
}

async function generateImage(prompt, { quality = 'medium', size = '1536x1024' } = {}) {
  const endpoint = 'https://api.openai.com/v1/images/generations';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: IMAGE_MODEL,
      prompt,
      n: 1,
      size,
      quality,
    }),
  });

  if (!res.ok) {
    await throwImageApiError(res, { endpoint, model: IMAGE_MODEL });
  }

  const data = await res.json();
  logAiUsage({ kind: 'image-generate', model: IMAGE_MODEL, usage: data.usage || null });
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI image API returned no image data');
  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.length) throw new Error('OpenAI image API returned an empty image');
  buffer.openaiRequestId = requestIdFrom(res);
  buffer.openaiModel = IMAGE_MODEL;
  return buffer;
}

/**
 * Generate from a real reference photograph via /v1/images/edits so architecture
 * and place layout stay honest for podcast YouTube stills.
 */
async function editImageFromReference(
  prompt,
  imageBuffer,
  {
    quality = 'high',
    size = '1536x1024',
    mimeType = 'image/png',
  } = {}
) {
  if (!Buffer.isBuffer(imageBuffer) || !imageBuffer.length) {
    throw new Error('editImageFromReference requires a reference image buffer');
  }
  const mime = String(mimeType || 'image/png').split(';')[0].trim().toLowerCase() || 'image/png';
  const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
  const form = new FormData();
  form.append('model', IMAGE_MODEL);
  form.append('prompt', String(prompt || '').slice(0, 32000));
  form.append('n', '1');
  form.append('size', size);
  form.append('quality', quality);
  form.append('image', new Blob([imageBuffer], { type: mime }), `reference.${ext}`);

  const endpoint = 'https://api.openai.com/v1/images/edits';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: form,
  });

  if (!res.ok) {
    await throwImageApiError(res, { endpoint, model: IMAGE_MODEL });
  }

  const data = await res.json();
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI image edit API returned no image data');
  logAiUsage({ kind: 'image-edit', model: IMAGE_MODEL, usage: data.usage || null });
  const buffer = Buffer.from(b64, 'base64');
  buffer.openaiRequestId = requestIdFrom(res);
  buffer.openaiModel = IMAGE_MODEL;
  return buffer;
}

module.exports = { generateImage, editImageFromReference, IMAGE_MODEL };
