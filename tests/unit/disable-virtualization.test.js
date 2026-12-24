import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(
  path.resolve(process.cwd(), 'content/core/disable-virtualization.js'),
  'utf8'
);

describe('Reddit feed virtualization guard (MAIN world)', () => {
  beforeEach(() => {
    document.body.setAttribute('data-reddit-grid-cols', '3');
    eval(source);
  });

  afterEach(() => {
    document.body.replaceChildren();
    document.body.removeAttribute('data-reddit-grid-cols');
    delete window.__rpDisableFeedVirtualization;
    vi.restoreAllMocks();
  });

  it('neutralizes shreddit-feed virtualization methods and restores topStack items', () => {
    const feed = document.createElement('shreddit-feed');
    const devirtSpy = vi.fn();
    const updateSpy = vi.fn();
    const virtTopSpy = vi.fn();
    const privateVirtTopSpy = vi.fn();
    const handleVirtSpy = vi.fn();

    // @ts-ignore
    feed.virtualization = {
      topPadding: 192,
      topStack: [{ el: 'post1' }, { el: 'post2' }],
      update: updateSpy,
      virtualizeTopElements: virtTopSpy,
      _virtualizeTop: privateVirtTopSpy,
      devirtualizeTopElements: devirtSpy,
      takeState: () => ({ saved: true }),
      hostConnected: vi.fn(),
    };
    // @ts-ignore
    feed.handleVirtualization = handleVirtSpy;
    document.body.appendChild(feed);

    // @ts-ignore
    const patched = window.__rpDisableFeedVirtualization(feed);
    expect(patched).toBe(true);
    expect(devirtSpy).toHaveBeenCalledTimes(1);

    // Calling patched methods must be no-ops
    // @ts-ignore
    feed.virtualization.update();
    // @ts-ignore
    feed.virtualization.virtualizeTopElements(100);
    // @ts-ignore
    feed.virtualization._virtualizeTop(100);
    // @ts-ignore
    feed.handleVirtualization();

    expect(updateSpy).not.toHaveBeenCalled();
    expect(virtTopSpy).not.toHaveBeenCalled();
    expect(privateVirtTopSpy).not.toHaveBeenCalled();
    expect(handleVirtSpy).not.toHaveBeenCalled();
    // @ts-ignore
    expect(feed.virtualization.takeState()).toBeNull();
  });

  it('leaves virtualization untouched in single-column mode', () => {
    document.body.setAttribute('data-reddit-grid-cols', '1');
    const feed = document.createElement('shreddit-feed');
    const updateSpy = vi.fn();
    // @ts-ignore
    feed.virtualization = {
      topStack: [],
      update: updateSpy,
    };
    document.body.appendChild(feed);

    // @ts-ignore
    const patched = window.__rpDisableFeedVirtualization(feed);
    expect(patched).toBe(false);
    // @ts-ignore
    feed.virtualization.update();
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });
});
