import type { Gallery } from './Gallery';
import type { GalleryEvents, GalleryItem } from './types';
import type { Unsubscribe } from './EventBus';

/**
 * DESIGN.md §3 — the plugin contract. Plugins init at `new Shoji()`
 * construction time — the lightbox DOM (hidden, `display:none` until the
 * first `open()`) is built eagerly specifically so `init()` can rely on
 * `ctx.ui.*` synchronously, with zero queueing, from the very start. This
 * also means a plugin can act *before* any `open()` call — the layout
 * plugin (§5) depends on that: it renders `ctx.gallery.element` (the inline
 * thumbnail container) immediately, since that's what the viewer clicks to
 * open in the first place, not something that only matters once already open.
 */
export interface ShojiPlugin {
  name: string;
  version?: string;
  requires?: string[];
  defaults?: Record<string, unknown>;
  init(ctx: PluginContext): void | (() => void);
}

export interface ButtonSpec {
  label: string;
  icon?: string;
  onClick: (event: MouseEvent) => void;
}

export type KeySpec = string;

/**
 * DESIGN.md §4-video — supplies the embed for a non-`'html5'` provider.
 * Build into `container`, call `onReady()` once it should show (sync or
 * async — a spinner shows until then). `signal` fires `'abort'` once this
 * slide is no longer wanted; a returned cleanup can't work here since setup
 * is often async and may resolve after eviction — release everything on
 * abort instead, checking `signal.aborted` before acting on a stale slide.
 *
 * `setPoster(url)` — DESIGN.md §4.3 — shows `url` in place of the spinner
 * while still waiting on `onReady`. Only meaningful when `item.poster`
 * itself is unset: core already shows that immediately, before this
 * renderer even runs, and silently ignores `setPoster` in that case (a
 * host-supplied poster always wins). Meant for a provider-specific fallback
 * a renderer can resolve on its own (e.g. a predictable thumbnail URL) when
 * the host didn't supply one — entirely optional to call at all. A no-op
 * once `onReady` has already fired or `signal` has aborted, so a
 * slow-resolving fallback (an async fetch, say) can never replace an
 * already-showing real embed, or paint over a slide that's moved on.
 */
export type VideoProviderRenderer = (
  container: HTMLElement,
  item: GalleryItem,
  onReady: () => void,
  signal: AbortSignal,
  setPoster: (url: string) => void,
) => void;

export interface PluginContext {
  gallery: Gallery;
  options: Readonly<Record<string, unknown>>;
  on: Gallery['on'];
  /** Emits through the same typed bus `gallery.on()` reads from — this is how plugin-contributed events (e.g. `autoplayStart`/`autoplayStop`) reach host listeners. */
  emit<K extends keyof GalleryEvents>(event: K, detail: GalleryEvents[K]): void;
  ui: {
    toolbar(slot: 'left' | 'center' | 'right', el: HTMLElement | ButtonSpec): Unsubscribe;
    overlay(el: HTMLElement, layer?: number): Unsubscribe;
    outer(): HTMLElement;
    /** `key` = `event.key` (`' '` for Space). `'Shift+' + event.key` (e.g. `'Shift+ArrowLeft'`) only fires with Shift held, checked before the key's own binding; its handler returning `false` hands the key on to that binding (DESIGN.md §4.6). */
    registerShortcut(key: KeySpec, fn: (e: KeyboardEvent) => void | false): Unsubscribe;
    /** `name` matches `VideoDescriptor['provider']` (e.g. `'youtube'`). Last registration wins; unregistering a stale one is a no-op if something else has since replaced it. */
    registerVideoProvider(name: string, render: VideoProviderRenderer): Unsubscribe;
  };
  storage: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
}
