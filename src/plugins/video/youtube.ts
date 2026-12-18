import type { VideoProviderRenderer } from '../../core/plugin';
import { startOf, type ProviderOptions } from './fallback';

/**
 * The bits of the YouTube IFrame Player API actually used here — not in
 * `lib.dom.d.ts` (a third-party global loaded on demand), so this is a
 * documented interop boundary (CLAUDE.md: `any` only there). Kept
 * intentionally minimal, not a full mirror of YouTube's own typings.
 */
interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setVolume(volume: number): void;
  /** Not in YouTube's own typings, long present: `'captions'` turns captions off (DESIGN.md §4.3 "Player settings"). */
  unloadModule?(name: string): void;
  destroy(): void;
}

interface YTPlayerStateEvent {
  data: number;
}

/**
 * Same `{ data: number }` shape as `YTPlayerStateEvent` — `data` holds an
 * error code there (2 invalid parameter, 5 HTML5 player error, 100 video
 * not found/private, 101/150 embedding disabled by the owner; undocumented
 * codes like 153 are also reported in the wild) rather than a player state.
 * Named separately from `YTPlayerStateEvent` for readability at the call
 * site, not because the shape actually differs.
 */
interface YTPlayerErrorEvent {
  data: number;
}

interface YTNamespace {
  Player: new (
    el: HTMLElement,
    opts: {
      videoId: string;
      /** DESIGN.md §4.3 `noCookie` — the IFrame API's own player-host option. */
      host?: string;
      playerVars?: { playsinline?: 0 | 1; rel?: 0 | 1; hl?: string; start?: number };
      events?: {
        onReady?: () => void;
        onStateChange?: (event: YTPlayerStateEvent) => void;
        onError?: (event: YTPlayerErrorEvent) => void;
      };
    },
  ) => YTPlayer;
  PlayerState: { ENDED: number; PLAYING: number; PAUSED: number };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTNamespace> | null = null;

/**
 * Loads `https://www.youtube.com/iframe_api` exactly once however many
 * YouTube slides/galleries end up on a page — the API itself is a single
 * global (`window.YT`), and re-injecting the script tag would be wasteful
 * and risks a second, conflicting `onYouTubeIframeAPIReady` firing. Composes
 * with a host's own `onYouTubeIframeAPIReady`, if one already exists
 * (e.g. the host embeds YouTube elsewhere too), instead of clobbering it.
 */
function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise((resolve) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT!);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(script);
  });
  return apiPromise;
}

/**
 * DESIGN.md §4-autoplay — Autoplay looks for exactly this shape (`.play`/
 * `.pause`/`.paused`/`.ended`, plus real `play`/`pause`/`ended` DOM events)
 * on whatever's active, native `<video>` or not. Augmenting `container`
 * this way is what makes slideshow sync work without Autoplay ever having
 * to know YouTube — or any other provider — exists.
 */
type PlayableElement = HTMLElement & {
  play: () => void;
  pause: () => void;
  paused: boolean;
  ended: boolean;
  muted: boolean;
};

/**
 * `muted` is a real accessor (not a plain property) backed by the player's
 * own `mute()`/`unMute()`/`isMuted()` — DESIGN.md §4.1's autoplay-policy fix
 * sets `video.muted = true` right before an *automatic* play, the same way
 * it would for a native `<video>`; a plain property here would just be
 * inert state that never actually silences the embed.
 */
function wirePlayableContract(container: HTMLElement, player: YTPlayer): PlayableElement {
  const playable = container as PlayableElement;
  playable.paused = true;
  playable.ended = false;
  playable.play = () => player.playVideo();
  playable.pause = () => player.pauseVideo();
  Object.defineProperty(playable, 'muted', {
    configurable: true,
    get: () => player.isMuted(),
    set: (value: boolean) => (value ? player.mute() : player.unMute()),
  });
  return playable;
}

function handleStateChange(
  event: YTPlayerStateEvent,
  YT: YTNamespace,
  playable: PlayableElement,
): void {
  if (event.data === YT.PlayerState.PLAYING) {
    playable.paused = false;
    playable.dispatchEvent(new Event('play'));
  } else if (event.data === YT.PlayerState.PAUSED) {
    playable.paused = true;
    playable.dispatchEvent(new Event('pause'));
  } else if (event.data === YT.PlayerState.ENDED) {
    playable.paused = true;
    playable.ended = true;
    playable.dispatchEvent(new Event('ended'));
  }
}

/**
 * DESIGN.md §4-video — `item.poster`, if the host supplied one, is already
 * shown by the time this runs (core's own doing, `SlideManager.ts`) and
 * always wins over the fallback below. Without one, this falls back to
 * YouTube's own predictable, unauthenticated thumbnail URL — no API call
 * needed, unlike Vimeo's oEmbed-based equivalent (`vimeo.ts`) — before
 * finally falling back to the plain spinner if even that never resolves.
 */
/**
 * DESIGN.md §4.3 — a YouTube renderer with the Video plugin's options
 * (`noCookie`, and the `onEmbedError` handler it builds); `renderYouTube`
 * below is the same with none, for direct use.
 */
export function createYouTubeRenderer(options: ProviderOptions = {}): VideoProviderRenderer {
  return (container, item, onReady, signal, setPoster) =>
    render(container, item, onReady, signal, setPoster, options);
}

const render = (
  container: HTMLElement,
  item: Parameters<VideoProviderRenderer>[1],
  onReady: () => void,
  signal: AbortSignal,
  setPoster: (url: string) => void,
  options: ProviderOptions,
): void => {
  if (item.video?.provider !== 'youtube') return;
  const videoId = item.video.id;
  if (!videoId) {
    // A misconfigured item — scan.ts (data-shoji-video-id / video: true /
    // video.id auto-fill) already warned about this at normalization time.
    // Same placeholder SlideManager itself uses for "no source"/"provider
    // not registered", so the spinner doesn't hang forever waiting for an
    // onReady that would never fire otherwise.
    const placeholder = document.createElement('div');
    placeholder.className = 'shoji-slide-placeholder';
    placeholder.textContent = 'Video';
    container.appendChild(placeholder);
    onReady();
    return;
  }

  // hqdefault.jpg exists for essentially every uploaded video (unlike
  // maxresdefault.jpg, which many older/short videos never got generated);
  // a 404 here just leaves the plain spinner showing, same as never calling
  // setPoster at all — no error handling needed for that.
  if (!item.poster) setPoster(`https://img.youtube.com/vi/${videoId}/hqdefault.jpg`);

  // DESIGN.md §4.3 — the iframe is built here (the player then attaches to
  // it), not left to the API: only an element we create can carry its own
  // referrerpolicy, and YouTube refuses (error 153) an embed whose page
  // sends no referrer — a host's own `Referrer-Policy: no-referrer` would
  // otherwise break every embed. The origin only, and only to YouTube.
  const host = options.noCookie ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
  // DESIGN.md §4.3 "Player settings": the interface language and where to start, as the
  // player's own parameters
  const start = Math.floor(startOf(item));
  const extra: { hl?: string; start?: number } = {
    ...(options.language ? { hl: options.language } : {}),
    ...(start > 0 ? { start } : {}),
  };
  const query = new URLSearchParams({
    enablejsapi: '1',
    playsinline: '1',
    rel: '0',
    origin: window.location.origin,
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, String(v)])),
  });
  const mount = document.createElement('iframe');
  mount.src = `${host}/embed/${encodeURIComponent(videoId)}?${query}`;
  mount.title = item.alt ?? '';
  mount.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  mount.setAttribute('allowfullscreen', '');
  mount.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  container.appendChild(mount);

  loadYouTubeApi().then((YT) => {
    if (signal.aborted) return; // navigated away before the (possibly first-ever, slow) API load resolved

    const playable = container as PlayableElement;
    let failed = false;
    const player = new YT.Player(mount, {
      videoId,
      ...(options.noCookie ? { host: 'https://www.youtube-nocookie.com' } : {}),
      playerVars: { playsinline: 1, rel: 0, ...extra },
      events: {
        // `new YT.Player()` returns before the embed's own internal bootstrap
        // (its postMessage handshake with youtube.com) finishes — calling
        // `player.mute()`/`playVideo()`/etc. before that completes can throw
        // ("player.isMuted is not a function") or silently no-op, even though
        // the constructor already returned an object. `onReady` is YouTube's
        // own signal that the real API surface is actually callable now, so
        // wiring the contract here — not synchronously after construction —
        // is what makes `findPlayable()`'s "is `.play` wired?" check in
        // Autoplay (DESIGN.md §4.1) an accurate proxy for "is it really
        // ready?" instead of just "did we build the wrapper closures?".
        onReady: () => {
          wirePlayableContract(container, player);
          if (options.volume !== undefined) player.setVolume(options.volume);
          onReady();
        },
        onStateChange: (event) => {
          // (the captions module loads as it plays, and again after a seek or a loop)
          if (options.captions === 'off' && event.data === YT.PlayerState.PLAYING) {
            player.unloadModule?.('captions');
          }
          handleStateChange(event, YT, playable);
        },
        // bubbles: true — reaches .shoji-slide-media (the pool slot, always
        // present regardless of readiness) without needing wirePlayableContract
        // to have run first; onError can fire instead of onReady entirely
        // (e.g. a removed/private video), so playable isn't a safe assumption
        // here the way it is in onStateChange. Autoplay (DESIGN.md §4.1)
        // listens for this to skip to the next slide instead of stalling.
        // DESIGN.md §4.3 "Embed fallback" — then, once, the plugin's
        // handler (a link to the video's page, or opening it).
        onError: (event) => {
          playable.dispatchEvent(
            new CustomEvent('error', { bubbles: true, detail: { code: event.data } }),
          );
          if (failed || signal.aborted) return;
          failed = true;
          options.onEmbedError?.(container, item, onReady);
        },
      },
    });
    signal.addEventListener('abort', () => player.destroy(), { once: true });
  });
};

export const renderYouTube: VideoProviderRenderer = createYouTubeRenderer();
