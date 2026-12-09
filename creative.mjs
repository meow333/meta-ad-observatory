import { addAppSecretProof } from './credentials.mjs';

// Snapshot pages contain creative media; the archive API itself has no image field.
export function snapshotThumbnail(html) {
  const decoded = html.replaceAll('&quot;', '"').replaceAll('&#34;', '"').replaceAll('&amp;', '&');
  for (const key of ['video_preview_image_url', 'original_image_url', 'resized_image_url']) {
    const pattern = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`, 'g');
    for (const match of decoded.matchAll(pattern)) {
      try {
        const url = new URL(JSON.parse(match[1]));
        if (url.protocol === 'https:' && /(^|\.)(fbcdn\.net|cdninstagram\.com)$/.test(url.hostname) &&
            !['access_token', 'appsecret_proof', 'app_secret'].some(key => url.searchParams.has(key))) {
          return { imageUrl: url.href, mediaType: key === 'video_preview_image_url' ? 'video' : 'image' };
        }
      } catch { /* A missing or malformed image leaves the original-ad link available. */ }
    }
  }
  return null;
}

export async function creativePreview({ adId, token, appSecret, fetchImpl = fetch }) {
  if (!/^\d{1,30}$/.test(adId ?? '')) throw new Error('A valid Ad Library ID is required.');
  const url = new URL('https://www.facebook.com/ads/archive/render_ad/');
  url.searchParams.set('id', adId);
  url.searchParams.set('access_token', token);
  addAppSecretProof(url, token, appSecret);
  // Do not forward credentials through redirects to login or another host.
  const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  if (!response.ok) return null;
  if (!response.body) return snapshotThumbnail(await response.text());
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 5_000_000) return null;
      html += decoder.decode(value, { stream: true });
    }
    return snapshotThumbnail(html + decoder.decode());
  } finally { await reader.cancel(); }
}
