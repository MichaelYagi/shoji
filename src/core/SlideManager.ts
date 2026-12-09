import type { VideoProviderRenderer } from './plugin';
import type { GalleryItem } from './types';
import { containedBox } from './zoomTransition';

interface Slot {
  root: HTMLElement;
  media: HTMLElement;
  /** Which pool position (`-preload…+preload`) this slot represents — reassigned by `render()`, not fixed at construction (see the class comment below). */
  offset: number;
  /** The index this slot currently wants to show, whether or not content has arrived — also how a later-resolving decode (`pending` below) finds the right slot. */
  assignedIndex: number | null;
  /** False from the moment a slot is (re)assigned a new index until that index's content has actually swapped in — see `isActiveReady()`. */
  ready: boolean;
  /** The item (`id ?? src`) that index held when assigned: content for a different item at the same index (the list changed) is stale (DESIGN.md §2.3). */
  assignedKey: string | null;
}

/** An item's identity, the same key `updateSlides()` diffs by. */
const keyOf = (item: GalleryItem | undefined): string | undefined =>
  item ? (item.id ?? item.src) : undefined;

/** A fully-built, ready-to-display node for a given item index — survives slot reassignment (see `cache` below), unlike `Slot.ready`, which resets the moment its slot moves on to a different index. */
interface CacheEntry {
  node: HTMLElement;
  item: GalleryItem;
}

export interface SlideManagerOptions {
  preload: number;
  videoProviders: Map<string, VideoProviderRenderer>;
}

/**
 * DESIGN.md §2.3 — only `currentIndex ± preload` exist in the DOM. Content
 * already resident and ready is never moved between slots — the slot that
 * already holds it just gets its own `offset` relabeled to its new pool
 * position; only content resident nowhere yet gets built fresh into
 * whatever's left over. O(preload) re-render cost either way, but never a
 * DOM reparent — which matters for a provider video's `<iframe>` (§4.3):
 * most browsers reload an iframe moved to a new parent, so a live embed can
 * only safely change position by relabeling, never by being moved.
 */
export class SlideManager {
  readonly element: HTMLElement;
  private readonly slots: Slot[];
  private readonly preload: number;
  private readonly videoProviders: Map<string, VideoProviderRenderer>;
  private dragOffsetPx = 0;

  /** Ready nodes keyed by item index — trimmed to `centerIndex ± preload` each `render()`, same window the slots cover, so an evicted entry's video/iframe resources get released even if no slot ever reclaims it. */
  private readonly cache = new Map<number, CacheEntry>();

  /**
   * Image decodes in flight, keyed by item index, not by whichever slot
   * started them — a real bug this fixes: navigating before a preload
   * decode resolved used to reassign that slot, abandoning the decode and
   * starting a duplicate elsewhere, so a slow preload could never finish,
   * only restart. `reveal()` looks up which slot currently wants this
   * index at resolve time, so a reshuffled pool still lands it correctly.
   */
  private readonly pending = new Map<number, { img: HTMLImageElement; key: string | undefined }>();

  constructor(options: SlideManagerOptions) {
    this.element = document.createElement('div');
    this.element.className = 'shoji-slides';
    this.preload = options.preload;
    this.videoProviders = options.videoProviders;

    const count = options.preload * 2 + 1;
    this.slots = Array.from({ length: count }, (_, i) => {
      const offset = i - options.preload;
      const root = document.createElement('div');
      root.className = 'shoji-slide';

      const media = document.createElement('div');
      media.className = 'shoji-slide-media';
      root.appendChild(media);

      this.element.appendChild(root);
      return { root, media, offset, assignedIndex: null, ready: false, assignedKey: null };
    });
    this.applyTransforms(null);
  }

  /** The active slot's `.shoji-slide-media` — not `.shoji-slide`, whose transform is owned by pool-offset positioning. */
  getActiveMedia(): HTMLElement | null {
    return this.slots.find((slot) => slot.offset === 0)?.media ?? null;
  }

  /** False while the active slot's content is still decoding — Gallery.ts uses this right after `render()` to show the loading state immediately, without waiting for `onLoad`. */
  isActiveReady(): boolean {
    return this.slots.find((slot) => slot.offset === 0)?.ready ?? false;
  }

  /**
   * DESIGN.md §2.4 — live drag-to-navigate feedback: every slot's
   * structural `offset * 100%` position gets this same `px` added on top,
   * so dragging left/right visually slides the whole pool together (the
   * adjacent preloaded slot already exists at `±100%`) — no new DOM, no
   * content re-render mid-drag. `transition`: `null` during the live drag
   * (1:1 with the pointer); a real value only for the post-release settle
   * animation, reset back to `null` once that transition ends.
   */
  setDragOffset(px: number, transition: string | null): void {
    this.dragOffsetPx = px;
    this.applyTransforms(transition);
  }

  /** The pool slot's `.shoji-slide` root at a structural offset — what the drag settle animation (§2.4) waits for `transitionend` on. */
  getSlotRoot(offset: number): HTMLElement | null {
    return this.slots.find((slot) => slot.offset === offset)?.root ?? null;
  }

  private applyTransforms(transition: string | null): void {
    for (const slot of this.slots) {
      slot.root.style.transition = transition ?? '';
      slot.root.style.transform = `translateX(calc(${slot.offset * 100}% + ${this.dragOffsetPx}px))`;
    }
  }

  /** Re-renders whichever slots need a different item; `onLoad` fires per index once its media settles. `openPlaceholderSrc` (only from `Gallery.open()`) swaps the centerIndex slot's spinner for a low-res placeholder once it decodes, if not already ready; `onOpenPlaceholderReady` fires once that swap happens (`Gallery.ts`'s `beginZoom` doc comment explains why). `openPlaceholderAlreadyVisible` (`Gallery.ts`'s own doc comment on it) skips that decode wait entirely when it's not actually needed. `loop` matches `Gallery.ts`'s own `nextIndex()`/`prevIndex()` wrap-around — without it, the pool slot just past the last (or before the first) item has no item to preload at all, so a boundary drag reveals nothing even though the completed navigation itself already wraps correctly. */
  render(
    items: readonly GalleryItem[],
    centerIndex: number,
    onLoad: (index: number) => void,
    openPlaceholderSrc?: string,
    loop = false,
    onOpenPlaceholderReady?: () => void,
    openPlaceholderAlreadyVisible = false,
  ): void {
    // A real bug found wiring this up, in two parts:
    // 1. Wrapping is only safe from an *index-collision* standpoint when
    //    there are enough real items to fill the whole pool without
    //    revisiting one twice. `items.length === this.slots.length`
    //    (`2*preload + 1`) looks like exactly enough — but that's the
    //    degenerate case where the pool *is* the whole gallery: the "prev"
    //    slot at the first item and the "next" slot at the last item both
    //    wrap to the *other* end, making the first and last items adjacent
    //    in the pool even though nothing actually collides on one index.
    //    Confirmed directly, reproduced in CI: a real fixture built
    //    specifically to keep two provider-video items apart (never within
    //    `preload` of each other, so at most one `.shoji-slide-provider-
    //    video` is ever resident) broke exactly this way once its
    //    `demo/assets/`-dependent photo tiles were empty (gitignored, so a
    //    fresh CI checkout has none) — collapsing it down to precisely
    //    `items.length === this.slots.length`, wrapping the two video items
    //    into each other's pool despite the fixture's own spacer tile still
    //    sitting between them in the array. Requiring *strictly* more items
    //    than pool slots (`>`, not `>=`) is what actually guarantees the
    //    first and last items are never both in the wrapped pool at once.
    // 2. Below that threshold, an out-of-range offset just shows nothing at
    //    that edge, same as `loop: false` — correct for a gallery too small
    //    to usefully "loop" through anyway.
    const canWrap = loop && items.length > this.slots.length;
    const targets = this.slots.map((_, i) => {
      const offset = i - this.preload;
      const rawIndex = centerIndex + offset;
      const index = canWrap ? ((rawIndex % items.length) + items.length) % items.length : rawIndex;
      const item = index >= 0 && index < items.length ? items[index] : undefined;
      return { offset, index, item };
    });

    // Trim the cache to the same window the slots above now cover — the
    // *wrapped* set of indices, not a raw numeric range, matching `loop`;
    // a raw-range check would otherwise immediately evict a just-cached
    // wrapped entry (e.g. index 0, preloaded one slot past the last item)
    // since it falls far outside `centerIndex ± preload` as plain numbers.
    // Releases a dropped video here rather than just letting the reference
    // disappear (which would leave it paused-in-place, never released).
    // DESIGN.md §2.3 — what's ready (or decoding) for an index that now holds a different
    // item (the list changed) is stale: dropped, so that index rebuilds like a new one.
    for (const [index, entry] of this.cache) {
      if (keyOf(entry.item) !== keyOf(items[index])) {
        releaseVideoNode(entry.node);
        this.cache.delete(index);
      }
    }
    for (const [index, decoding] of this.pending) {
      if (decoding.key !== keyOf(items[index])) this.pending.delete(index); // (its reveal is then discarded)
    }
    for (const slot of this.slots) {
      if (
        slot.assignedIndex === null ||
        slot.assignedKey === (keyOf(items[slot.assignedIndex]) ?? null)
      )
        continue;
      slot.assignedIndex = null;
      slot.assignedKey = null;
      slot.ready = false;
      releaseVideo(slot.media);
      slot.media.replaceChildren();
    }

    const windowIndices = new Set(targets.map((t) => t.index));
    for (const [index, entry] of this.cache) {
      if (!windowIndices.has(index)) {
        releaseVideoNode(entry.node);
        this.cache.delete(index);
      }
    }

    // Phase 1 — claim in place, before anything gets destructively
    // released. A target already resident and ready in *some* slot (not
    // necessarily the one whose own offset happens to match) stays exactly
    // where it is — only that slot's `offset` moves (see the class comment
    // above). Still mid-decode elsewhere isn't claimed here (no `ready`
    // slot yet) — falls through to phase 2, where `ensureImageDecoding`'s
    // in-flight guard reconciles it once the one real decode resolves.
    const claimedIndices = new Set<number>();
    const claimedSlots = new Set<Slot>();
    for (const target of targets) {
      if (!target.item) continue;
      const owner = this.slots.find((s) => s.assignedIndex === target.index && s.ready);
      if (!owner) continue;
      claimedIndices.add(target.index);
      claimedSlots.add(owner);
      if (owner.offset === target.offset) continue; // already exactly right, nothing to do
      owner.offset = target.offset;
      onLoad(target.index);
    }

    // Phase 2 — whatever's left: slots phase 1 didn't claim are free to
    // clear (out-of-range target) or take on fresh content (a genuinely
    // new index, or one already mid-decode elsewhere).
    const freeSlots = this.slots.filter((s) => !claimedSlots.has(s));
    const freeTargets = targets.filter((t) => !t.item || !claimedIndices.has(t.index));

    freeTargets.forEach((target, i) => {
      const slot = freeSlots[i]!;
      slot.offset = target.offset;
      const { index, item } = target;

      if (!item) {
        slot.assignedIndex = null;
        slot.assignedKey = null;
        slot.ready = false;
        releaseVideo(slot.media);
        slot.media.replaceChildren();
        return;
      }
      if (slot.assignedIndex === index) return; // unchanged — a decode already in flight here

      slot.assignedIndex = index;
      slot.assignedKey = keyOf(item) ?? null;
      slot.ready = false;
      releaseVideo(slot.media);
      slot.media.replaceChildren(createSpinner());
      // Early, not just from swapIn/moveIn/onReady below — a provider
      // video's poster (shown synchronously, well before onReady) needs
      // --shoji-provider-video-aspect (shoji.css) set before it ever
      // paints, or it always letterboxes to the 16:9 fallback regardless of
      // the item's own declared shape.
      this.applyAspect(slot, item);
      if (index === centerIndex && openPlaceholderSrc) {
        const naturalSize =
          item.width && item.height ? { width: item.width, height: item.height } : undefined;
        // The box's *shape*: item.thumbnailWidth/thumbnailHeight (the
        // placeholder image's own real shape) when declared, else
        // naturalSize's — same thumbnail-shape-wins priority as
        // Gallery.ts's resolveAspectRatio() and Layout's aspectOf(). A real
        // bug found via this exact demo item: sizing the placeholder box to
        // the real *photo*'s aspect (3:1) while its actual pixels are the
        // *thumbnail*'s (a square) left most of the box transparent —
        // object-fit: contain letterboxes the square into a thin strip
        // inside the wide box, reading as a "blank" flash once that box is
        // shrunk down to the origin thumbnail's on-screen size.
        const aspectRatio =
          item.thumbnailWidth && item.thumbnailHeight
            ? item.thumbnailWidth / item.thumbnailHeight
            : naturalSize && naturalSize.width / naturalSize.height;
        this.revealOpenPlaceholder(
          openPlaceholderSrc,
          slot,
          index,
          naturalSize,
          aspectRatio,
          onOpenPlaceholderReady,
          openPlaceholderAlreadyVisible,
        );
      }

      if (item.video?.provider === 'html5') {
        this.renderVideo(item, slot, index, onLoad);
      } else if (item.video) {
        this.renderProviderVideo(item, slot, index, onLoad);
      } else {
        this.ensureImageDecoding(item, index, onLoad); // no-ops if index is already being decoded elsewhere
      }
    });

    // Reflect any relabeling above immediately, never animated — masked
    // either by SlideTransition's own ghost-clone crossfade, or by landing
    // exactly on a completed drag's already-settled position (§2.4);
    // animating this too would fight both.
    this.applyTransforms(null);
  }

  private applyAspect(slot: Slot, item: GalleryItem): void {
    if (item.width && item.height) {
      slot.media.style.aspectRatio = `${item.width} / ${item.height}`;
    } else {
      slot.media.style.removeProperty('aspect-ratio');
    }
    // A provider video's real shape (YouTube/Vimeo iframe, via
    // shoji.css's cqw/cqh sizing) — kept separate from the aspect-ratio
    // above since that alone can't shape a non-replaced element like an
    // iframe/div (see shoji.css's own comment on this). Only set for a
    // video item: harmless either way, but meaningless for a photo, whose
    // own object-fit: contain already uses its real decoded dimensions
    // directly.
    if (item.video && item.width && item.height) {
      slot.media.style.setProperty(
        '--shoji-provider-video-aspect',
        `calc(${item.width} / ${item.height})`,
      );
    } else {
      slot.media.style.removeProperty('--shoji-provider-video-aspect');
    }
  }

  /** Releases the slot's old content and swaps the new node in, caching it. `ensureImageDecoding` goes through `moveIn` instead. */
  private swapIn(slot: Slot, node: HTMLElement, item: GalleryItem, index: number): void {
    releaseVideo(slot.media);
    this.applyAspect(slot, item);
    slot.media.replaceChildren(node);
    slot.ready = true;
    this.cache.set(index, { node, item });
  }

  /**
   * Inserts a just-decoded node into the slot waiting on it — skips
   * `releaseVideo`, unlike `swapIn`: this is its first insertion anywhere,
   * nothing outgoing to release. `render()`'s claim pass (Phase 1) never
   * calls this — it reuses `ready` content in place, no DOM touch at all.
   */
  private moveIn(slot: Slot, entry: CacheEntry, index: number): void {
    this.applyAspect(slot, entry.item);
    slot.media.replaceChildren(entry.node);
    slot.ready = true;
    this.cache.set(index, entry);
  }

  /** Starts decoding `item` for `index`, only if nothing already is (see `pending`). Resolves by looking up whichever slot currently wants this index, not the one active when the decode started. */
  private ensureImageDecoding(
    item: GalleryItem,
    index: number,
    onLoad: (index: number) => void,
  ): void {
    if (this.pending.has(index)) return;

    const img = document.createElement('img');
    img.className = 'shoji-slide-img';
    img.alt = item.alt ?? '';
    // A real bug: <img> is natively draggable by default in every browser
    // (drag-to-save-elsewhere). Left on, a real drag gesture — navigate,
    // vertical-close, or the zoom plugin's own pan — can lose the race to
    // the browser's own "start a native image drag" recognition, which
    // fires pointercancel and hands the interaction off to dragstart/drag
    // instead: the gesture appears to move once, then stop dead, since
    // every pointer event after the cancel is simply never dispatched here
    // again. Disabling native drag makes Pointer Events own the gesture
    // unconditionally.
    img.draggable = false;
    // The one image the viewer is actually waiting on — hint the browser to
    // schedule it ahead of any lower-priority background fetches contending
    // for the same connection pool.
    if ('fetchPriority' in img) img.fetchPriority = 'high';
    if (item.srcset) img.srcset = item.srcset;
    if (item.sizes) img.sizes = item.sizes;
    img.src = item.src;
    const decoding = { img, key: keyOf(item) };
    this.pending.set(index, decoding);

    const reveal = (): void => {
      if (this.pending.get(index) !== decoding) return; // dropped since: the list changed (§2.3)
      this.pending.delete(index);
      const entry: CacheEntry = { node: img, item };
      this.cache.set(index, entry);
      const slot = this.slots.find((s) => s.assignedIndex === index);
      if (!slot) return; // nobody currently wants it anymore
      this.moveIn(slot, entry, index);
      onLoad(index);
    };

    if (typeof img.decode === 'function') {
      img.decode().then(reveal, reveal);
    } else {
      img.addEventListener('load', reveal, { once: true });
      img.addEventListener('error', reveal, { once: true });
    }
  }

  /**
   * DESIGN.md §2.3 — swaps the spinner for the placeholder once *it*
   * decodes, not immediately: `item.thumb` is often just `item.src` again,
   * so an undecoded placeholder can leave as long a blank gap as the
   * spinner it replaces.
   *
   * A real bug: `.shoji-slide-open-placeholder`'s CSS unconditionally
   * force-fills the frame (deliberate default: a real photo is usually
   * bigger than the dialog). Wrong for a genuinely small photo with known
   * `item.width`/`item.height` — same "grows too big, snaps down once real"
   * symptom the zoom-in transition itself had (§2.3b), but that fix only
   * governs the animated *transform*, not this placeholder's own CSS box
   * once it settles. When `naturalSize` is known, sizes the placeholder
   * explicitly instead, reusing `containedBox` (`zoomTransition.ts`) —
   * unknown-size items keep the original force-fill guess.
   *
   * A second real bug in that same fix: measured `slot.media`'s own rect as
   * "the container" — but `slot.media` is the exact element the zoom-in
   * transition (§2.3b) animates a `scale()` transform on. `getBoundingClientRect()`
   * reflects whatever transform is *currently* applied, and the placeholder's
   * own decode typically resolves before that ~300ms animation settles — so
   * this measured a still-small, mid-animation rect (often the origin
   * thumbnail's own tiny size) instead of the real dialog size. `slot.root`
   * (`.shoji-slide`) fixes it: same box, only ever `translateX`'d for
   * pool-offset positioning, never scaled — a stable read regardless of
   * what its child is mid-animation through.
   *
   * A third real bug: `aspectRatio` (the box's *shape*) must come from the
   * thumbnail's own aspect (`item.thumbnailWidth`/`thumbnailHeight` when
   * declared, the caller's own doc comment on this call explains the
   * priority) — this image's actual pixels are the thumbnail's, and sizing
   * the box to `naturalSize`'s aspect (the real photo's) instead left most
   * of it transparent whenever the two differ, `object-fit: contain`
   * letterboxing the real thumbnail content down to a thin strip inside a
   * wrongly-shaped box (DESIGN.md §2.3b).
   */
  private revealOpenPlaceholder(
    src: string,
    slot: Slot,
    index: number,
    naturalSize?: { width: number; height: number },
    aspectRatio?: number,
    onReady?: () => void,
    alreadyVisible = false,
  ): void {
    const img = createOpenPlaceholder(src);
    const reveal = (): void => {
      if (slot.assignedIndex !== index) return; // stale — a newer render() call has since moved on
      if (slot.ready) {
        onReady?.(); // real content already won the race; onLoad already called this too, harmlessly (guarded there)
        return;
      }
      // Only loading indicators, not slot.media wholesale — a provider video
      // may have already appended its own (still-hidden) container alongside
      // it. A real bug: this only ever cleared the spinner, not a
      // `.shoji-slide-provider-poster` a provider video's `item.poster`
      // (`showProviderPoster`, below) may have *already* synchronously
      // inserted by the time this async decode resolves — leaving both
      // visible at once, the poster at its own small natural size next to
      // this placeholder's explicitly-computed large box.
      slot.media
        .querySelectorAll('.shoji-slide-spinner, .shoji-slide-provider-poster')
        .forEach((el) => el.remove());
      slot.media.appendChild(img);
      // aspectRatio, not naturalSize.width/naturalSize.height: naturalSize
      // is the real *photo*'s size (used below only to cap how large this
      // box can grow), but this image's actual pixels are the *thumbnail*'s
      // — sizing the box to the photo's aspect instead of the thumbnail's
      // own (the caller's own doc comment on this call explains why) left
      // most of it transparent, object-fit: contain letterboxing the square
      // thumbnail into a thin strip inside a wide box.
      if (aspectRatio) {
        const containerRect = slot.root.getBoundingClientRect();
        const box = containedBox(
          { left: 0, top: 0, width: containerRect.width, height: containerRect.height },
          aspectRatio,
          naturalSize,
        );
        img.style.width = `${box.width}px`;
        img.style.height = `${box.height}px`;
      }
      onReady?.();
    };
    if (alreadyVisible) {
      // `src` is the exact resource `origin`'s own <img> is already
      // decoded and painted with right now (Gallery.ts's own doc comment on
      // `openPlaceholderAlreadyVisible` explains why) — nothing left to
      // wait on. Still deferred a tick (not called inline here), not for
      // decode reasons but because `open()`'s own caller hasn't made the
      // dialog visible yet at this exact point in its synchronous body
      // (`classList.add('shoji-open')` runs right after this call
      // returns) — `zoomIn()`'s rect measurements need that to have
      // already happened.
      queueMicrotask(reveal);
    } else if (typeof img.decode === 'function') {
      img.decode().then(reveal, reveal);
    } else {
      img.addEventListener('load', reveal, { once: true });
      img.addEventListener('error', reveal, { once: true });
    }
  }

  /** Native `<video controls>` — real playback, not just a poster. Not autoplayed/muted: a deliberate click-to-play, not a background loop. */
  private renderVideo(
    item: GalleryItem,
    slot: Slot,
    index: number,
    onLoad: (index: number) => void,
  ): void {
    const hasSource = Boolean(item.src) || Boolean(item.sources && item.sources.length > 0);
    if (!hasSource) {
      const placeholder = document.createElement('div');
      placeholder.className = 'shoji-slide-placeholder';
      placeholder.textContent = 'Video';
      this.swapIn(slot, placeholder, item, index);
      onLoad(index);
      return;
    }

    const video = document.createElement('video');
    video.className = 'shoji-slide-video';
    video.controls = true;
    video.playsInline = true;
    // Same real bug as the image path's own `img.draggable = false` above
    // (`ensureImageDecoding()`), never fixed here since no e2e test
    // previously drove a real mouse drag over an actual native
    // `<video controls>` element to catch it: a `<video>` is natively
    // draggable by default too (drag-to-save-elsewhere), and left on, a
    // real drag gesture (navigate, vertical-close) can lose the race to the
    // browser's own "start a native media drag" recognition — it fires
    // `pointercancel` and hands the interaction to `dragstart`/`drag`
    // instead, so the gesture appears to move once, then stop dead, since
    // every pointer event after the cancel is simply never dispatched here
    // again. Confirmed directly: reproduced consistently (every browser
    // project) for a horizontal drag specifically, though the same
    // mechanism can affect vertical too. Disabling native drag makes
    // Pointer Events own the gesture unconditionally, same as for photos.
    video.draggable = false;
    if (item.poster) video.poster = item.poster;
    // Before `loadedmetadata`, a <video> has no real intrinsic size to
    // contain itself against (object-fit: contain, above) — the UA default
    // (300x150) until then, visibly jumping to the real shape once it
    // loads. item.width/item.height (already known up front, unlike a
    // photo's real dimensions) sidesteps that: same shape from the first
    // frame the poster shows, no jump once metadata actually arrives.
    if (item.width && item.height) {
      video.style.aspectRatio = `${item.width} / ${item.height}`;
    }

    if (item.sources && item.sources.length > 0) {
      for (const s of item.sources) {
        const source = document.createElement('source');
        source.src = s.src;
        source.type = s.type;
        video.appendChild(source);
      }
    } else {
      video.src = item.src;
    }

    // Inserted immediately (unlike the image path above) — the native
    // `poster` attribute already shows something meaningful without
    // waiting on `loadedmetadata`, so there's no decode-style gap to close
    // here; deferring would only make video slides slower to show anything.
    this.swapIn(slot, video, item, index);
    const reveal = (): void => onLoad(index);
    video.addEventListener('loadedmetadata', reveal, { once: true });
    video.addEventListener('error', reveal, { once: true });
  }

  /** DESIGN.md §4-video. Unregistered provider → same placeholder as no-source video. */
  private renderProviderVideo(
    item: GalleryItem,
    slot: Slot,
    index: number,
    onLoad: (index: number) => void,
  ): void {
    const video = item.video!;
    const renderFn =
      video.provider === 'custom' ? video.render : this.videoProviders.get(video.provider);

    if (!renderFn) {
      const placeholder = document.createElement('div');
      placeholder.className = 'shoji-slide-placeholder';
      placeholder.textContent = 'Video';
      this.swapIn(slot, placeholder, item, index);
      onLoad(index);
      return;
    }

    // DESIGN.md §4.3 — shows item.poster immediately, in place of the
    // generic spinner Phase 2 already put in slot.media, if the host
    // supplied one; same idea as native <video poster>, just applied to a
    // provider embed instead. A renderer without a host-supplied poster can
    // still resolve a fallback of its own via the setPoster callback below.
    if (item.poster) showProviderPoster(slot, item.poster);

    const container = document.createElement('div');
    container.className = 'shoji-slide-provider-video';
    container.hidden = true;
    const controller = new AbortController();
    providerAbortControllers.set(container, controller);

    // Unlike an <img> decode, an iframe embed only actually loads once
    // attached to the live document — attach now, hidden behind the
    // still-visible spinner (or poster, above), instead of deferring
    // attachment until ready.
    slot.media.appendChild(container);

    let revealed = false;
    const onReady = (): void => {
      if (revealed || controller.signal.aborted) return;
      revealed = true;
      container.hidden = false;
      // Whichever loading indicator(s) — Phase 2's spinner, a poster, an
      // open placeholder — are still sitting behind the now-visible embed,
      // never the embed itself. A real bug: a host-supplied `item.poster`
      // (`showProviderPoster`, above) and `Gallery.open()`'s own low-res
      // placeholder (`revealOpenPlaceholder`, below) are added independently
      // of each other and neither replaces the other, so *both* can be
      // sitting in `slot.media` at once by the time this runs.
      // `querySelector(...).remove()` only ever removed the first match in
      // DOM order, permanently leaking whichever indicator lost that
      // race — visible as the leaked one's image bleeding through the
      // transparent letterboxing gaps around a provider embed that isn't
      // exactly the container's own aspect ratio.
      slot.media
        .querySelectorAll(
          '.shoji-slide-spinner, .shoji-slide-open-placeholder, .shoji-slide-provider-poster',
        )
        .forEach((el) => el.remove());
      this.applyAspect(slot, item);
      slot.ready = true;
      this.cache.set(index, { node: container, item });
      onLoad(index);
    };
    const setPoster = (url: string): void => {
      // A host-supplied poster (above) always wins over a renderer's own
      // fallback — and once the real embed is showing, or this slide's
      // moved on, a fallback resolving late (e.g. an async fetch) must
      // never replace or paint over it.
      if (item.poster || revealed || controller.signal.aborted) return;
      showProviderPoster(slot, url);
    };
    renderFn(container, item, onReady, controller.signal, setPoster);
  }

  destroy(): void {
    for (const slot of this.slots) {
      releaseVideo(slot.media);
      slot.media.replaceChildren();
      slot.assignedIndex = null; // any decode still in `pending` correctly finds no slot wanting it once it resolves
      slot.assignedKey = null;
      slot.ready = false;
    }
    this.cache.clear();
    this.pending.clear();
    this.element.remove();
  }
}

/** DESIGN.md §4.3 — a provider video's loading placeholder, host-supplied (`item.poster`) or a renderer's own fallback (`setPoster`) — replaces whichever generic indicator (spinner, or an earlier poster call) is currently in `slot.media`, same "only one loading indicator at a time" rule `createOpenPlaceholder`'s own callers already follow. Reuses `.shoji-slide-img`'s sizing, same reasoning as that function. */
function showProviderPoster(slot: Slot, url: string): void {
  // A real bug: this only ever cleared the spinner/a previous poster, never
  // an already-shown `.shoji-slide-open-placeholder` (`revealOpenPlaceholder`,
  // above) — that placeholder's async image decode can resolve *before*
  // this (e.g. `setPoster`'s fallback, resolved later than the initial
  // synchronous poster call), leaving both visible at once.
  slot.media
    .querySelectorAll(
      '.shoji-slide-spinner, .shoji-slide-open-placeholder, .shoji-slide-provider-poster',
    )
    .forEach((el) => el.remove());
  const img = document.createElement('img');
  img.className = 'shoji-slide-img shoji-slide-provider-poster';
  img.alt = '';
  img.draggable = false;
  img.src = url;
  slot.media.appendChild(img);
}

/** DESIGN.md §2.3 — low-res open() placeholder; reuses .shoji-slide-img's sizing so the zoom-in FLIP measures it like real content (zoomTransition.ts's effectiveTargetBox only special-cases the spinner as non-content). */
function createOpenPlaceholder(src: string): HTMLImageElement {
  const img = document.createElement('img');
  img.className = 'shoji-slide-img shoji-slide-open-placeholder';
  img.alt = '';
  img.draggable = false;
  img.src = src;
  return img;
}

/** DESIGN.md §2.3 — shown in a slot while its content is still decoding/loading, replacing whatever a stale "keep the old image visible" approach would have left there (a previous version of this did that; it read as broken, not helpful, since the old image no longer matches the caption/counter/URL that already moved on). Purely CSS-animated (a rotating ring via `border`), no JS-driven layout. */
function createSpinner(): HTMLElement {
  const spinner = document.createElement('div');
  spinner.className = 'shoji-slide-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  return spinner;
}

const providerAbortControllers = new WeakMap<HTMLElement, AbortController>();

/** Pause/release a slot's previous <video> or provider content, if any. */
function releaseVideo(media: HTMLElement): void {
  const video = media.querySelector('video');
  if (video) releaseVideoNode(video);
  const provider = media.querySelector<HTMLElement>('.shoji-slide-provider-video');
  if (provider) releaseProviderNode(provider);
}

/**
 * Pauses whatever's playing in `media` — native `<video>`, or a provider
 * embed wired via `wirePlayableContract` (§4-video) — without
 * releasing/destroying it, unlike `releaseVideo` above. `Gallery` calls
 * this on `close()` and before every navigation, on the outgoing slide.
 */
export function pauseMedia(media: HTMLElement | null): void {
  const video = media?.querySelector('video');
  if (video) {
    video.pause();
    return;
  }
  const provider = media?.querySelector<HTMLElement & { pause?: () => void }>(
    '.shoji-slide-provider-video',
  );
  if (provider && typeof provider.pause === 'function') provider.pause();
}

/** Cache-eviction counterpart — the node itself might *be* the content. */
function releaseVideoNode(node: HTMLElement): void {
  if (node.tagName !== 'VIDEO') {
    releaseProviderNode(node);
    return;
  }
  const video = node as HTMLVideoElement;
  video.pause();
  video.removeAttribute('src');
  video.load();
}

function releaseProviderNode(node: HTMLElement): void {
  const controller = providerAbortControllers.get(node);
  if (!controller) return;
  providerAbortControllers.delete(node);
  controller.abort();
}
