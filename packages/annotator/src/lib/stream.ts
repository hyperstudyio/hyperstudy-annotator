// A video that is an HLS stream (a manifest, `.m3u8`, and the segments it lists) rather than one file: what
// HyperStudy serves, re-encoded, from its CDN. Played with hls.js, which is loaded only when a stream is opened (the
// desktop app plays files and never loads it); a browser that plays HLS itself and has no Media Source Extensions
// (an older iPhone) is given the manifest directly.
import type { VideoStream } from './source';

/** Whether the video is a stream: the source says so (`videoStream`), or its URL's path ends in `.m3u8`. */
export function isStream(url: string, stream?: VideoStream): boolean {
  if (stream) return true;
  try { return /\.m3u8$/i.test(new URL(url, 'http://stream.invalid/').pathname); } catch { return false; }
}

/** `url` with the stream's query (a signed URL's signature, which covers the segments as well as the manifest) when
 *  it is a request to the manifest's own origin and does not carry it already. Never added to a request elsewhere: a
 *  manifest can name any URL, and the signature is a credential. */
export function signedRequest(url: string, manifest: string, query: string | undefined, page = globalThis.location?.href ?? 'http://stream.invalid/'): string {
  const q = query?.replace(/^\?/, '');
  if (!q) return url;
  let to: URL, from: URL;
  try { to = new URL(url, page); from = new URL(manifest, page); } catch { return url; }
  if (to.origin !== from.origin) return url;
  const has = to.search.slice(1);
  if (has.split('&').length >= q.split('&').length && q.split('&').every((part) => has.split('&').includes(part))) return url;
  const hash = url.indexOf('#'), head = hash < 0 ? url : url.slice(0, hash), tail = hash < 0 ? '' : url.slice(hash);
  return `${head}${head.includes('?') ? '&' : '?'}${q}${tail}`;
}

/** Play the stream at `url` in `video`. Resolves to what stops it and frees the player. `onerror` is told when the
 *  stream cannot go on (a manifest that is not there, a signature that has run out), in words for the viewer. */
export async function attachStream(video: HTMLVideoElement, url: string, stream: VideoStream | undefined, onerror: (message: string) => void): Promise<() => void> {
  const manifest = signedRequest(url, url, stream?.query);
  const { default: Hls } = await import('hls.js');
  if (!Hls.isSupported()) {
    if (!video.canPlayType('application/vnd.apple.mpegurl')) { onerror('This browser cannot play the video stream.'); return () => {}; }
    // the browser's own player: it asks for the segments itself, so a signature must be one its cookies carry
    video.src = manifest;
    // only while it is still this stream's: a file given to the element meanwhile is not taken from it
    return () => { if (video.getAttribute('src') === manifest) { video.removeAttribute('src'); video.load(); } };
  }
  const hls = new Hls({ xhrSetup: (xhr, requestUrl) => { xhr.open('GET', signedRequest(requestUrl, url, stream?.query), true); } });
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;
    const status = data.response?.code;
    onerror(status === 403 || status === 401 ? 'The link to the video has run out. Reload the page to go on watching.'
      : `The video stream stopped (${data.details}).`);
    hls.destroy();
  });
  hls.loadSource(manifest);
  hls.attachMedia(video);
  return () => hls.destroy();
}
