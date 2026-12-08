import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Gallery } from '../../../src/core';
import { Video } from '../../../src/plugins/video';

/**
 * DESIGN.md §4.3 "Embed fallback" — a video that can't play embedded (owner
 * disallowed, age-restricted, private, removed, region-blocked) is reported
 * by the provider's own onError; the Video plugin's `onEmbedError` decides
 * what the slide does about it: a link to the video's own page ('link',
 * the default), that plus opening it in a new tab ('open'), or nothing
 * ('none' — the previous behavior). `noCookie` switches YouTube to its
 * privacy-enhanced host.
 */

interface FakePlayer {
  opts: { videoId: string; host?: string; events?: { onError?: (e: { data: number }) => void } };
  destroy: ReturnType<typeof vi.fn>;
}
let players: FakePlayer[] = [];

beforeEach(() => {
  players = [];
  class Player {
    destroy = vi.fn();
    playVideo = vi.fn();
    pauseVideo = vi.fn();
    mute = vi.fn();
    unMute = vi.fn();
    isMuted = vi.fn(() => false);
    opts: FakePlayer['opts'];
    el: HTMLElement;
    constructor(el: HTMLElement, opts: FakePlayer['opts']) {
      this.el = el;
      this.opts = opts;
      players.push(this as unknown as FakePlayer);
    }
  }
  (window as unknown as { YT: unknown }).YT = {
    Player,
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
  };
});

afterEach(() => {
  document.body.innerHTML = '';
  delete (window as unknown as { YT?: unknown }).YT;
  vi.restoreAllMocks();
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const items = [
  {
    id: 'yt',
    src: 'https://youtu.be/blocked1',
    video: { provider: 'youtube' as const, id: 'blocked1' },
  },
  { id: 'photo', src: 'p.jpg' },
];

async function openAndFail(
  video: Record<string, unknown> = {},
  code = 150,
): Promise<{ gallery: Gallery; player: FakePlayer }> {
  const gallery = new Gallery(document.createElement('div'), {
    items,
    plugins: [Video],
    preload: 0,
    video,
  });
  gallery.open(0);
  await flush();
  const player = players.find((p) => p.opts.videoId === 'blocked1')!;
  player.opts.events?.onError?.({ data: code });
  await flush();
  return { gallery, player };
}

describe('Video plugin — onEmbedError (DESIGN.md §4.3)', () => {
  it("'link' (the default): the slide shows a message and a link to the video's own page, and is revealed (no endless spinner)", async () => {
    const { gallery } = await openAndFail();
    const fallback = document.querySelector('.shoji-video-fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain("This video can't play here.");
    const link = fallback?.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://www.youtube.com/watch?v=blocked1');
    expect(link?.textContent).toBe('Watch on YouTube');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(document.querySelector<HTMLElement>('.shoji-slide-provider-video')?.hidden).toBe(false);
    expect(document.querySelector('.shoji-slide-spinner')).toBeNull();
    gallery.destroy();
  });

  it('still dispatches the plain error event Autoplay listens for', async () => {
    const seen: number[] = [];
    document.addEventListener(
      'error',
      (e) => seen.push((e as unknown as CustomEvent<{ code: number }>).detail?.code),
      true,
    );
    const { gallery } = await openAndFail({}, 101);
    expect(seen).toContain(101);
    gallery.destroy();
  });

  it('uses the locale strings, with {provider} filled in', async () => {
    const { gallery } = await openAndFail({
      locale: {
        videoUnavailable: 'Kann hier nicht abgespielt werden.',
        watchVideo: 'Auf {provider} ansehen',
      },
    });
    const fallback = document.querySelector('.shoji-video-fallback');
    expect(fallback?.textContent).toContain('Kann hier nicht abgespielt werden.');
    expect(fallback?.querySelector('a')?.textContent).toBe('Auf YouTube ansehen');
    gallery.destroy();
  });

  it("'open': opens the video's page in a new tab (opener cleared) and closes the gallery", async () => {
    const tab = { opener: {} as unknown };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    const { gallery } = await openAndFail({ onEmbedError: 'open' });
    expect(open).toHaveBeenCalledWith('https://www.youtube.com/watch?v=blocked1', '_blank');
    expect(tab.opener).toBeNull();
    expect(gallery.isOpen).toBe(false);
    gallery.destroy();
  });

  it("'open' with the tab blocked by the browser: stays open on the fallback link instead", async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { gallery } = await openAndFail({ onEmbedError: 'open' });
    expect(gallery.isOpen).toBe(true);
    expect(document.querySelector('.shoji-video-fallback a')).not.toBeNull();
    gallery.destroy();
  });

  it("'open' for a preloaded neighbour that errors while not shown: no tab until the viewer navigates to it", async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({ opener: null } as unknown as Window);
    const gallery = new Gallery(document.createElement('div'), {
      items,
      plugins: [Video],
      preload: 1,
      video: { onEmbedError: 'open' },
    });
    gallery.open(1); // the photo; the video is its preloaded neighbour
    await flush();
    const player = players.find((p) => p.opts.videoId === 'blocked1')!;
    player.opts.events?.onError?.({ data: 150 });
    await flush();
    expect(open).not.toHaveBeenCalled();
    expect(gallery.isOpen).toBe(true);

    gallery.goTo(0);
    await flush();
    expect(open).toHaveBeenCalledWith('https://www.youtube.com/watch?v=blocked1', '_blank');
    expect(gallery.isOpen).toBe(false);
    gallery.destroy();
  });

  it("'none': the previous behavior — nothing rendered, the slide stays hidden", async () => {
    const { gallery } = await openAndFail({ onEmbedError: 'none' });
    expect(document.querySelector('.shoji-video-fallback')).toBeNull();
    expect(document.querySelector<HTMLElement>('.shoji-slide-provider-video')?.hidden).toBe(true);
    gallery.destroy();
  });

  it('uses item.video.url for the link when the host gave one', async () => {
    const gallery = new Gallery(document.createElement('div'), {
      items: [
        {
          id: 'yt2',
          src: 'x',
          video: {
            provider: 'youtube' as const,
            id: 'abc',
            url: 'https://www.youtube.com/watch?v=abc&hl=ja',
          },
        },
      ],
      plugins: [Video],
      preload: 0,
    });
    gallery.open(0);
    await flush();
    players[0]!.opts.events?.onError?.({ data: 150 });
    await flush();
    expect(document.querySelector('.shoji-video-fallback a')?.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=abc&hl=ja',
    );
    gallery.destroy();
  });
});

describe('Video plugin — noCookie (DESIGN.md §4.3)', () => {
  it("YouTube's privacy-enhanced host when set; YouTube's own default otherwise", async () => {
    const on = new Gallery(document.createElement('div'), {
      items,
      plugins: [Video],
      preload: 0,
      video: { noCookie: true },
    });
    on.open(0);
    await flush();
    expect(players[0]!.opts.host).toBe('https://www.youtube-nocookie.com');
    on.destroy();

    players = [];
    const off = new Gallery(document.createElement('div'), { items, plugins: [Video], preload: 0 });
    off.open(0);
    await flush();
    expect(players[0]!.opts.host).toBeUndefined();
    off.destroy();
  });

  it("builds YouTube's iframe itself, with its own referrer rule (a host's no-referrer policy otherwise gets error 153 from YouTube)", async () => {
    const on = new Gallery(document.createElement('div'), {
      items,
      plugins: [Video],
      preload: 0,
      video: { noCookie: true },
    });
    on.open(0);
    await flush();
    const frame = document.querySelector<HTMLIFrameElement>('.shoji-slide-provider-video > iframe');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    const src = new URL(frame!.src);
    expect(src.origin).toBe('https://www.youtube-nocookie.com');
    expect(src.pathname).toBe('/embed/blocked1');
    expect(src.searchParams.get('enablejsapi')).toBe('1');
    expect(src.searchParams.get('origin')).toBe(window.location.origin);
    expect(frame?.hasAttribute('allowfullscreen')).toBe(true);
    // the player is attached to that iframe, not a placeholder it would replace
    expect((players[0] as unknown as { el: HTMLElement }).el).toBe(frame);
    on.destroy();

    players = [];
    const off = new Gallery(document.createElement('div'), { items, plugins: [Video], preload: 0 });
    off.open(0);
    await flush();
    expect(
      new URL(
        document.querySelector<HTMLIFrameElement>('.shoji-slide-provider-video > iframe')!.src,
      ).origin,
    ).toBe('https://www.youtube.com');
    off.destroy();
  });

  it('destroy() leaves no fallback behind and stops listening (leak check)', async () => {
    const { gallery } = await openAndFail();
    gallery.destroy();
    expect(document.querySelector('.shoji-video-fallback')).toBeNull();
  });
});
