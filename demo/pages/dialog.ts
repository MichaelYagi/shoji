import Shoji from '../../src/index';
import type { GalleryItem } from '../../src/core';
import { wireStatus } from '../status';

const dialog = document.querySelector<HTMLDialogElement>('#host-dialog');
const thumbs = document.querySelector<HTMLDivElement>('#thumbs');
const status = document.querySelector<HTMLParagraphElement>('#status');

// Self-contained inline SVGs, not demo/assets/ photos (gitignored, so CI and
// a fresh clone have none) — same reasoning as video.ts's SPACER_TILE.
const tile = (label: string, fill: string): string =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${fill}"/><text x="400" y="300" font-size="110" fill="white" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif">${label}</text></svg>`,
  );

// An id that was never a real video: YouTube's player reports it as
// unavailable (onError), the same path an owner-disallowed or age-restricted
// one takes — a stable way to show the fallback without depending on some
// real video's embedding setting staying as it is.
const UNAVAILABLE_ID = 'xxxxxxxxxxx';

const items: GalleryItem[] = [
  { id: 'one', src: tile('One', '#607d8b'), thumb: tile('One', '#607d8b'), alt: 'One' },
  { id: 'two', src: tile('Two', '#8d6e63'), thumb: tile('Two', '#8d6e63'), alt: 'Two' },
  {
    id: 'yt-unavailable',
    src: `https://youtu.be/${UNAVAILABLE_ID}`,
    thumb: tile('Video', '#455a64'),
    alt: 'A video that cannot play here',
    video: { provider: 'youtube', id: UNAVAILABLE_ID },
  },
];

// A second set, for "Next set": one gallery reused for another list (a host showing
// one title's pictures, then the next title's) — DESIGN.md §2.3.
const nextItems: GalleryItem[] = [
  { id: 'three', src: tile('Three', '#6a1b9a'), thumb: tile('Three', '#6a1b9a'), alt: 'Three' },
  { id: 'four', src: tile('Four', '#2e7d32'), thumb: tile('Four', '#2e7d32'), alt: 'Four' },
];

if (dialog && thumbs && status) {
  const gallery = new Shoji(document.createElement('div'), {
    items,
    container: () => (dialog.open ? dialog : null),
    plugins: [Shoji.Video],
    video: { onEmbedError: 'link', noCookie: true },
  });
  const renderThumbs = (list: GalleryItem[]): void => {
    thumbs.innerHTML = list
      .map(
        (item, i) =>
          `<a href="#" data-index="${i}" data-shoji-id="${item.id}"><img src="${item.thumb}" alt="${item.alt}" /></a>`,
      )
      .join('');
  };
  renderThumbs(items);
  let showingNext = false;
  document.querySelector('#next-set')?.addEventListener('click', () => {
    showingNext = !showingNext;
    const list = showingNext ? nextItems : items;
    gallery.updateSlides(list);
    renderThumbs(list);
  });
  thumbs.addEventListener('click', (event) => {
    const link = (event.target as HTMLElement).closest<HTMLElement>('[data-index]');
    if (!link) return;
    event.preventDefault();
    gallery.open(Number(link.dataset.index));
  });
  document.querySelector('#open-dialog')?.addEventListener('click', () => dialog.showModal());
  document.querySelector('#close-dialog')?.addEventListener('click', () => dialog.close());
  wireStatus(gallery, status);
}
