import { afterEach, describe, expect, it } from 'vitest';
import { Gallery } from '../../src/core';

/**
 * DESIGN.md §2.9 — `container`: where `.shoji-outer` is attached. Default
 * `document.body`; an element, or a function resolved on every `open()`
 * (so one instance can follow whichever host dialog is open); anything
 * unusable falls back to `document.body`.
 */
afterEach(() => {
  document.body.innerHTML = '';
});

const items = [
  { id: 'a', src: 'a.jpg' },
  { id: 'b', src: 'b.jpg' },
];

function outer(): HTMLElement | null {
  return document.querySelector('.shoji-outer');
}

describe('container option (DESIGN.md §2.9)', () => {
  it('defaults to document.body, unchanged from before the option existed', () => {
    const gallery = new Gallery(document.createElement('div'), { items });
    gallery.open(0);
    expect(outer()?.parentElement).toBe(document.body);
    gallery.destroy();
  });

  it('attaches inside a given element — e.g. a host modal <dialog>, so the lightbox is above it and not inert', () => {
    const dialog = document.createElement('dialog');
    document.body.appendChild(dialog);
    const gallery = new Gallery(document.createElement('div'), { items, container: dialog });
    gallery.open(0);
    expect(outer()?.parentElement).toBe(dialog);
    gallery.destroy();
  });

  it('resolves a function on every open(), moving the closed lightbox to wherever it now points', () => {
    const first = document.createElement('div');
    const second = document.createElement('div');
    document.body.append(first, second);
    let target: HTMLElement | null = first;
    const gallery = new Gallery(document.createElement('div'), {
      items,
      container: () => target,
    });

    gallery.open(0);
    expect(outer()?.parentElement).toBe(first);
    gallery.close();

    target = second;
    gallery.open(1);
    expect(outer()?.parentElement).toBe(second);
    gallery.close();

    target = null; // nothing to mount into: back to document.body
    gallery.open(0);
    expect(outer()?.parentElement).toBe(document.body);
    gallery.destroy();
  });

  it('falls back to document.body for an element no longer in the document (never left detached, and so invisible)', () => {
    const gone = document.createElement('div'); // never attached
    const gallery = new Gallery(document.createElement('div'), { items, container: gone });
    gallery.open(0);
    expect(outer()?.parentElement).toBe(document.body);
    gallery.destroy();
  });

  it('destroy() removes the lightbox from inside its container', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const gallery = new Gallery(document.createElement('div'), { items, container: host });
    gallery.open(0);
    expect(host.querySelector('.shoji-outer')).not.toBeNull();
    gallery.destroy();
    expect(host.querySelector('.shoji-outer')).toBeNull();
    expect(outer()).toBeNull();
  });

  it('Escape that closes the lightbox is marked handled, so a host dialog around it does not close too', () => {
    const dialog = document.createElement('dialog');
    document.body.appendChild(dialog);
    const gallery = new Gallery(document.createElement('div'), { items, container: dialog });
    gallery.open(0);
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    expect(gallery.isOpen).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    gallery.destroy();
  });

  it("stops the container's own scrolling while open (its scrollbar would show through the lightbox), and restores it after", async () => {
    const dialog = document.createElement('dialog');
    dialog.style.overflow = 'auto';
    document.body.appendChild(dialog);
    const gallery = new Gallery(document.createElement('div'), { items, container: dialog });
    gallery.open(0);
    expect(dialog.style.overflow).toBe('hidden');
    gallery.close();
    await new Promise((r) => setTimeout(r, 1000)); // (close runs its own transition first)
    expect(dialog.style.overflow).toBe('auto');

    gallery.open(1);
    expect(dialog.style.overflow).toBe('hidden');
    gallery.destroy(); // destroyed while open: restored too
    expect(dialog.style.overflow).toBe('auto');
  });

  it('leaves document.body to the page scroll lock (unchanged) when there is no container', () => {
    document.body.style.overflow = '';
    const gallery = new Gallery(document.createElement('div'), { items });
    gallery.open(0);
    gallery.destroy();
    expect(document.body.style.overflow).toBe('');
  });
});
