import { useEffect } from 'react';

/**
 * Spatial D-Pad / Keyboard Arrow navigation hook for Smart TV, Google TV, and keyboard accessibility.
 */
export function useTvSpatialNavigation(enabled = true) {
  useEffect(() => {
    if (!enabled) return;

    const getFocusable = (): HTMLElement[] => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-tv-focus="true"], a[href], button:not([disabled]), [tabindex="0"]'
        )
      );
      return nodes.filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (window.history.length > 1 && window.location.hash && window.location.hash !== '#/') {
          e.preventDefault();
          window.history.back();
        }
        return;
      }

      if (
        e.key !== 'ArrowUp' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowRight'
      ) {
        return;
      }

      const items = getFocusable();
      if (items.length === 0) return;

      const current = document.activeElement as HTMLElement | null;
      const currentRect = current?.getBoundingClientRect();
      if (!current || !currentRect || !items.includes(current)) {
        e.preventDefault();
        items[0]?.focus({ preventScroll: false });
        return;
      }

      const cx = currentRect.left + currentRect.width / 2;
      const cy = currentRect.top + currentRect.height / 2;

      let bestEl: HTMLElement | null = null;
      let bestScore = Infinity;

      for (const candidate of items) {
        if (candidate === current) continue;
        const r = candidate.getBoundingClientRect();
        const tx = r.left + r.width / 2;
        const ty = r.top + r.height / 2;
        const dx = tx - cx;
        const dy = ty - cy;

        const validDir =
          (e.key === 'ArrowRight' && dx > 10) ||
          (e.key === 'ArrowLeft' && dx < -10) ||
          (e.key === 'ArrowDown' && dy > 10) ||
          (e.key === 'ArrowUp' && dy < -10);

        if (!validDir) continue;

        const primary = e.key === 'ArrowRight' || e.key === 'ArrowLeft' ? Math.abs(dx) : Math.abs(dy);
        const cross = e.key === 'ArrowRight' || e.key === 'ArrowLeft' ? Math.abs(dy) : Math.abs(dx);
        const score = primary + cross * 2.4;

        if (score < bestScore) {
          bestScore = score;
          bestEl = candidate;
        }
      }

      if (bestEl) {
        e.preventDefault();
        bestEl.focus({ preventScroll: false });
        bestEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
