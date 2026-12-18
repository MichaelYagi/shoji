import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Gallery } from '../../../src/core';
import type { GalleryItem } from '../../../src/core/types';
import { Video } from '../../../src/plugins/video';
import { createVimeoRenderer } from '../../../src/plugins/video/vimeo';
import { createYouTubeRenderer } from '../../../src/plugins/video/youtube';

/**
 * DESIGN.md §4.3 "Player settings" — `captions: 'off'`, `language` (YouTube's `hl`),
 * `volume` (0–100) and a per-item `video.start`, each through the provider's own player:
 * YouTube's parameters and IFrame API, Vimeo's Player SDK. Unset, nothing changes.
 */

const PLAYING = 1;
const PAUSED = 2;

interface YTOpts {
  videoId: string;
  playerVars?: Record<string, unknown>;
  events?: { onReady?: () => void; onStateChange?: (e: { data: number }) => void };
}
interface FakeYT {
  el: HTMLElement;
  opts: YTOpts;
  setVolume: ReturnType<typeof vi.fn>;
  unloadModule?: ReturnType<typeof vi.fn>;
}
let yts: FakeYT[] = [];
let withUnload = true; // (a player without unloadModule: left alone)

interface FakeVimeo {
  setVolume: ReturnType<typeof vi.fn>;
  setCurrentTime: ReturnType<typeof vi.fn>;
  disableTextTrack: ReturnType<typeof vi.fn>;
  ready: () => Promise<void>;
}
let vimeos: FakeVimeo[] = [];
let vimeoRefuses = false;

beforeEach(() => {
  yts = [];
  vimeos = [];
  withUnload = true;
  vimeoRefuses = false;
  class YTPlayer {
    playVideo = vi.fn();
    pauseVideo = vi.fn();
    mute = vi.fn();
    unMute = vi.fn();
    isMuted = vi.fn(() => false);
    setVolume = vi.fn();
    unloadModule?: ReturnType<typeof vi.fn>;
    destroy = vi.fn();
    constructor(
      public el: HTMLElement,
      public opts: YTOpts,
    ) {
      if (withUnload) this.unloadModule = vi.fn();
      yts.push(this as unknown as FakeYT);
    }
  }
  (window as unknown as { YT: unknown }).YT = {
    Player: YTPlayer,
    PlayerState: { ENDED: 0, PLAYING, PAUSED },
  };
  class VimeoPlayer {
    play = vi.fn(() => Promise.resolve());
    pause = vi.fn(() => Promise.resolve());
    setMuted = vi.fn((m: boolean) => Promise.resolve(m));
    setVolume = vi.fn((v: number) =>
      vimeoRefuses ? Promise.reject(new Error('no')) : Promise.resolve(v),
    );
    setCurrentTime = vi.fn((t: number) =>
      vimeoRefuses ? Promise.reject(new Error('no')) : Promise.resolve(t),
    );
    disableTextTrack = vi.fn(() =>
      vimeoRefuses ? Promise.reject(new Error('no')) : Promise.resolve(),
    );
    getVideoWidth = vi.fn(() => Promise.resolve(0));
    getVideoHeight = vi.fn(() => Promise.resolve(0));
    destroy = vi.fn(() => Promise.resolve());
    ready = (): Promise<void> => Promise.resolve();
    on = vi.fn();
    constructor() {
      vimeos.push(this as unknown as FakeVimeo);
    }
  }
  (window as unknown as { Vimeo: unknown }).Vimeo = { Player: VimeoPlayer };
});

afterEach(() => {
  document.body.innerHTML = '';
  delete (window as unknown as { YT?: unknown }).YT;
  delete (window as unknown as { Vimeo?: unknown }).Vimeo;
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const yt = (start?: number): GalleryItem => ({
  id: 'yt',
  src: 'https://youtu.be/abc',
  video: { provider: 'youtube', id: 'abc', ...(start !== undefined ? { start } : {}) },
});
const vimeo = (start?: number): GalleryItem => ({
  id: 'vm',
  src: 'https://vimeo.com/76979871',
  video: { provider: 'vimeo', id: '76979871', ...(start !== undefined ? { start } : {}) },
});

function renderYT(item: GalleryItem, options: Parameters<typeof createYouTubeRenderer>[0] = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const onReady = vi.fn();
  createYouTubeRenderer(options)(container, item, onReady, new AbortController().signal, vi.fn());
  return { container, onReady };
}

describe('YouTube', () => {
  it('passes the language and the start (whole seconds) as the player’s own parameters', async () => {
    const { container } = renderYT(yt(42.7), { language: 'ja' });
    const src = new URL(container.querySelector('iframe')!.src);
    expect(src.searchParams.get('hl')).toBe('ja');
    expect(src.searchParams.get('start')).toBe('42');
    await flush();
    expect(yts[0]!.opts.playerVars).toMatchObject({ hl: 'ja', start: 42 });
  });

  it('unset: no hl, no start, no volume, captions left to YouTube', async () => {
    const { container } = renderYT(yt());
    const src = new URL(container.querySelector('iframe')!.src);
    expect(src.searchParams.has('hl')).toBe(false);
    expect(src.searchParams.has('start')).toBe(false);
    await flush();
    const p = yts[0]!;
    p.opts.events!.onReady!();
    p.opts.events!.onStateChange!({ data: PLAYING });
    expect(p.setVolume).not.toHaveBeenCalled();
    expect(p.unloadModule).not.toHaveBeenCalled();
  });

  it('a start of 0, negative or not a number: none', () => {
    for (const start of [0, -5, Number.NaN]) {
      const { container } = renderYT(yt(start));
      expect(new URL(container.querySelector('iframe')!.src).searchParams.has('start')).toBe(false);
    }
  });

  it('sets the volume once ready, before the slide is revealed', async () => {
    const { onReady } = renderYT(yt(), { volume: 40 });
    await flush();
    const p = yts[0]!;
    p.setVolume.mockImplementation(() => expect(onReady).not.toHaveBeenCalled());
    p.opts.events!.onReady!();
    expect(p.setVolume).toHaveBeenCalledWith(40);
    expect(onReady).toHaveBeenCalledOnce();
  });

  it("captions 'off': unloaded each time it starts playing (again after a seek or a loop), not on pause", async () => {
    renderYT(yt(), { captions: 'off' });
    await flush();
    const p = yts[0]!;
    p.opts.events!.onReady!();
    p.opts.events!.onStateChange!({ data: PLAYING });
    p.opts.events!.onStateChange!({ data: PAUSED });
    p.opts.events!.onStateChange!({ data: PLAYING });
    expect(p.unloadModule).toHaveBeenCalledTimes(2);
    expect(p.unloadModule).toHaveBeenCalledWith('captions');
  });

  it("captions 'off' with a player that has no unloadModule: nothing breaks", async () => {
    withUnload = false;
    const { container } = renderYT(yt(), { captions: 'off' });
    await flush();
    const playing = vi.fn();
    container.addEventListener('play', playing);
    const p = yts[0]!;
    p.opts.events!.onReady!();
    expect(() => p.opts.events!.onStateChange!({ data: PLAYING })).not.toThrow();
    expect(playing).toHaveBeenCalledOnce(); // (the play event still reaches the host)
  });
});

function renderVimeo(item: GalleryItem, options: Parameters<typeof createVimeoRenderer>[0] = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const onReady = vi.fn();
  createVimeoRenderer(options)(container, item, onReady, new AbortController().signal, vi.fn());
  return { container, onReady };
}

describe('Vimeo', () => {
  it('once ready: the volume (0–1), captions off, and the start (as given)', async () => {
    const { onReady } = renderVimeo(vimeo(12.5), { volume: 40, captions: 'off', language: 'ja' });
    await flush();
    const p = vimeos[0]!;
    expect(p.setVolume).toHaveBeenCalledWith(0.4);
    expect(p.disableTextTrack).toHaveBeenCalledOnce();
    expect(p.setCurrentTime).toHaveBeenCalledWith(12.5);
    expect(onReady).toHaveBeenCalledOnce();
  });

  it('unset: none of them', async () => {
    renderVimeo(vimeo());
    await flush();
    const p = vimeos[0]!;
    expect(p.setVolume).not.toHaveBeenCalled();
    expect(p.disableTextTrack).not.toHaveBeenCalled();
    expect(p.setCurrentTime).not.toHaveBeenCalled();
  });

  it('a player that refuses them still reveals the slide', async () => {
    vimeoRefuses = true;
    const { onReady } = renderVimeo(vimeo(5), { volume: 10, captions: 'off' });
    await flush();
    expect(onReady).toHaveBeenCalledOnce();
  });
});

describe('the plugin’s options', () => {
  async function opened(video: Record<string, unknown>): Promise<FakeYT> {
    const gallery = new Gallery(document.createElement('div'), {
      items: [yt(30)],
      plugins: [Video],
      preload: 0,
      video,
    });
    gallery.open(0);
    await flush();
    return yts[0]!;
  }

  it('reach the player: captions, language, volume, and the item’s start', async () => {
    const p = await opened({ captions: 'off', language: 'pt-BR', volume: 55 });
    expect(new URL((p.el as HTMLIFrameElement).src).searchParams.get('hl')).toBe('pt-BR');
    expect(new URL((p.el as HTMLIFrameElement).src).searchParams.get('start')).toBe('30');
    p.opts.events!.onReady!();
    p.opts.events!.onStateChange!({ data: PLAYING });
    expect(p.setVolume).toHaveBeenCalledWith(55);
    expect(p.unloadModule).toHaveBeenCalledWith('captions');
  });

  it('a language that isn’t a language tag is ignored', async () => {
    for (const language of ['<b>', 'english please', '', 7]) {
      yts = [];
      const p = await opened({ language });
      expect(new URL((p.el as HTMLIFrameElement).src).searchParams.has('hl')).toBe(false);
    }
  });

  it('the volume is kept to 0–100 and whole; anything else is ignored', async () => {
    for (const [given, set] of [
      [150, 100],
      [-5, 0],
      [33.6, 34],
    ] as const) {
      yts = [];
      const p = await opened({ volume: given });
      p.opts.events!.onReady!();
      expect(p.setVolume).toHaveBeenCalledWith(set);
    }
    yts = [];
    const p = await opened({ volume: 'loud' });
    p.opts.events!.onReady!();
    expect(p.setVolume).not.toHaveBeenCalled();
  });

  it("captions other than 'off': left to YouTube", async () => {
    const p = await opened({ captions: 'on' });
    p.opts.events!.onReady!();
    p.opts.events!.onStateChange!({ data: PLAYING });
    expect(p.unloadModule).not.toHaveBeenCalled();
  });
});
