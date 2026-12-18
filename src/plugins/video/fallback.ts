import type { GalleryItem } from '../../core/types';

/** DESIGN.md §4.3 "Embed fallback" — what a slide does when its embed can't play. */
export type EmbedErrorMode = 'link' | 'open' | 'none';

export interface FallbackLocale {
  videoUnavailable: string;
  /** `{provider}` is replaced with the provider's name ("YouTube", "Vimeo"). */
  watchVideo: string;
}

export const DEFAULT_FALLBACK_LOCALE: FallbackLocale = {
  videoUnavailable: "This video can't play here.",
  watchVideo: 'Watch on {provider}',
};

/**
 * Passed into each provider renderer: called once, the first time its
 * player reports an error. `reveal` is the renderer's own `onReady` from
 * core — the same path a playable embed takes, so the spinner/poster
 * cleanup stays core's (SlideManager.ts) and isn't duplicated here.
 */
export type EmbedErrorHandler = (
  container: HTMLElement,
  item: GalleryItem,
  reveal: () => void,
) => void;

export interface ProviderOptions {
  /** YouTube only: `https://www.youtube-nocookie.com` as the player host. */
  noCookie?: boolean;
  onEmbedError?: EmbedErrorHandler;
  /** DESIGN.md §4.3 "Player settings": captions off; YouTube's interface language; the volume at start (0–100). */
  captions?: 'auto' | 'off';
  language?: string;
  volume?: number;
}

/** A video item's `start` (seconds), or 0 — never negative, never NaN. */
export function startOf(item: GalleryItem): number {
  const v = item.video;
  const start = v && (v.provider === 'youtube' || v.provider === 'vimeo') ? v.start : undefined;
  return typeof start === 'number' && Number.isFinite(start) && start > 0 ? start : 0;
}

/** The provider's own page for this video, and the provider's display name — `null` for an item with no id to link to. */
export function providerPage(item: GalleryItem): { url: string; name: string } | null {
  const video = item.video;
  if (!video || (video.provider !== 'youtube' && video.provider !== 'vimeo')) return null;
  const id = video.id;
  if (video.provider === 'youtube') {
    const url =
      video.url ?? (id ? `https://www.youtube.com/watch?v=${encodeURIComponent(id)}` : null);
    return url ? { url, name: 'YouTube' } : null;
  }
  const url = video.url ?? (id ? `https://vimeo.com/${encodeURIComponent(id)}` : null);
  return url ? { url, name: 'Vimeo' } : null;
}

/**
 * Replaces what the viewer sees in `container` (the provider embed, left in
 * place but hidden — its own teardown still runs on the slide's abort
 * signal) with a short message and a link to the video's own page.
 */
export function renderEmbedFallback(
  container: HTMLElement,
  item: GalleryItem,
  locale: FallbackLocale,
): void {
  if (container.querySelector('.shoji-video-fallback')) return;
  for (const child of Array.from(container.children)) (child as HTMLElement).hidden = true;

  const box = document.createElement('div');
  box.className = 'shoji-video-fallback';
  const message = document.createElement('p');
  message.className = 'shoji-video-fallback-message';
  message.textContent = locale.videoUnavailable;
  box.appendChild(message);

  const page = providerPage(item);
  if (page) {
    const link = document.createElement('a');
    link.className = 'shoji-video-fallback-link';
    link.href = page.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = locale.watchVideo.replace('{provider}', page.name);
    box.appendChild(link);
  }
  container.appendChild(box);
}
