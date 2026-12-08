import type { PluginContext, ShojiPlugin } from '../../core/plugin';
import type { GalleryItem } from '../../core/types';
import {
  DEFAULT_FALLBACK_LOCALE,
  providerPage,
  renderEmbedFallback,
  type EmbedErrorMode,
  type FallbackLocale,
} from './fallback';
import { createVimeoRenderer } from './vimeo';
import { createYouTubeRenderer } from './youtube';

export type { EmbedErrorMode } from './fallback';

/** DESIGN.md §4.3 — every option is optional; `new Shoji(el, { plugins: [Shoji.Video] })` needs none. */
export interface VideoOptions {
  /** What a slide does when its embed can't play (owner disallowed, age-restricted, private, removed, region-blocked): `'link'` (default) shows a link to the video's own page; `'open'` also opens it in a new tab and closes the gallery (falling back to the link if the browser blocks the tab); `'none'` does nothing beyond the plain `error` event. */
  onEmbedError?: EmbedErrorMode;
  /** YouTube's privacy-enhanced host (`www.youtube-nocookie.com`): no cookies until the viewer plays. Default `false`. */
  noCookie?: boolean;
  /** `videoUnavailable`, and `watchVideo` (`{provider}` is replaced with "YouTube"/"Vimeo"). */
  locale?: Partial<FallbackLocale>;
}

function readMode(value: unknown): EmbedErrorMode {
  return value === 'open' || value === 'none' ? value : 'link';
}

/**
 * DESIGN.md §4-video — renders `{ video: { provider: 'youtube' | 'vimeo', id } }`
 * items (produced by `scan.ts`'s `data-shoji-video` host detection, or
 * authored directly in dynamic mode) as a real embed instead of
 * `SlideManager`'s native-`<video>` fallback, which can't play either URL at
 * all. Autoplay (§4-autoplay) picks up real play/pause/ended sync
 * automatically; see `youtube.ts`'s/`vimeo.ts`'s `wirePlayableContract`.
 * An embed that can't play falls back per `onEmbedError` (§4.3).
 */
export const Video: ShojiPlugin = {
  name: 'video',
  defaults: { onEmbedError: 'link', noCookie: false } satisfies VideoOptions,

  init(ctx: PluginContext): () => void {
    const mode = readMode(ctx.options.onEmbedError);
    const locale: FallbackLocale = {
      ...DEFAULT_FALLBACK_LOCALE,
      ...(ctx.options.locale as Partial<FallbackLocale> | undefined),
    };
    // 'open' for an item that errored while it wasn't the one shown (a
    // preloaded neighbour): tried when the viewer navigates to it — that
    // navigation is the user gesture a new tab needs.
    const waiting = new Set<GalleryItem>();
    const isShown = (item: GalleryItem): boolean =>
      ctx.gallery.isOpen && ctx.gallery.items[ctx.gallery.currentIndex] === item;
    const openPage = (item: GalleryItem): void => {
      const page = providerPage(item);
      if (!page) return;
      const tab = window.open(page.url, '_blank');
      if (!tab) return; // blocked: the fallback link stays, on the open gallery
      try {
        tab.opener = null;
      } catch {
        // (some browsers make it read-only cross-origin: nothing to clear)
      }
      ctx.gallery.close();
    };

    const onEmbedError = (container: HTMLElement, item: GalleryItem, reveal: () => void): void => {
      if (mode === 'none') return;
      renderEmbedFallback(container, item, locale);
      reveal();
      if (mode !== 'open') return;
      if (isShown(item)) openPage(item);
      else waiting.add(item);
    };
    const offSlide = ctx.on('afterSlide', ({ to }) => {
      const item = ctx.gallery.items[to];
      if (item && waiting.delete(item)) openPage(item);
    });

    const providerOptions = { noCookie: ctx.options.noCookie === true, onEmbedError };
    const offYouTube = ctx.ui.registerVideoProvider(
      'youtube',
      createYouTubeRenderer(providerOptions),
    );
    const offVimeo = ctx.ui.registerVideoProvider('vimeo', createVimeoRenderer(providerOptions));
    return () => {
      offSlide();
      waiting.clear();
      offYouTube();
      offVimeo();
    };
  },
};
