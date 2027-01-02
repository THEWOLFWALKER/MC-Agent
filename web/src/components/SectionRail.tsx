import React, { useLayoutEffect, useRef } from 'react';
import { Icon } from '../onboarding/ui';

const sections = ['overview', 'conversation', 'tasks', 'world', 'settings'] as const;
type Section = typeof sections[number];
type Props = { label: string; names: Record<Section, string>; current: Section; select: (key: Section) => void };

// Rounded rectangle: match --radius-button. No page pixels or DOM content are read.
function rim(width: number, height: number) {
  const map = document.createElement('canvas');
  map.width = Math.min(320, Math.ceil(width));
  map.height = Math.min(128, Math.ceil(height));
  const ctx = map.getContext('2d');
  if (!ctx) return '';
  const pixels = ctx.createImageData(map.width, map.height);
  const radius = Math.min(10, width / 2, height / 2);
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    const u = width * ((x + .5) / map.width - .5), v = height * ((y + .5) / map.height - .5);
    const dx = Math.sign(u) * Math.max(0, Math.abs(u) - width / 2 + radius);
    const dy = Math.sign(v) * Math.max(0, Math.abs(v) - height / 2 + radius);
    const distance = Math.hypot(dx, dy);
    const bend = 124 * Math.max(0, 1 - Math.abs(radius - distance - 3) / 10) ** 2 / (distance || 1);
    const i = (y * map.width + x) * 4;
    pixels.data[i] = 128 - dx * bend; pixels.data[i + 1] = 128 - dy * bend;
    pixels.data[i + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return map.toDataURL();
}

export function SectionRail({ label, names, current, select }: Props) {
  const [compact, setCompact] = React.useState(() => matchMedia('(max-width: 21rem)').matches);
  useLayoutEffect(() => {
    const media = matchMedia('(max-width: 21rem)');
    const change = () => setCompact(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const rail = useRef<HTMLElement>(null);
  const active = useRef(current);
  const choose = useRef(select);
  useLayoutEffect(() => { active.current = current; choose.current = select; }, [current, select]);
  useLayoutEffect(() => {
    const nav = rail.current!;
    const lens = nav.querySelector<HTMLElement>('.section-lens')!;
    const image = nav.querySelector('feImage')!;
    const buttons = Array.from(nav.querySelectorAll('button'));
    const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more), (update: slow)');
    const weak = navigator.hardwareConcurrency <= 2 || ((navigator as Navigator & {deviceMemory?: number}).deviceMemory ?? 8) <= 2;
    const app = nav.closest<HTMLElement>('.app');
    const changes = new MutationObserver(reset);
    function setOptics(mode: 'solid' | 'rim') {
      if (nav.dataset.optics === mode) return;
      nav.dataset.optics = mode;
      app?.toggleAttribute('data-solid', mode === 'solid');
      if (mode === 'rim') changes.observe(nav, { subtree:true, attributes:true, attributeFilter:['aria-pressed'] });
      else changes.disconnect();
    }
    let size = '', swallow = false;
    let drag: { id: number; x: number; y: number; start: HTMLButtonElement; moved: boolean;
      horizontal: boolean; width: number; height: number; dx: number; dy: number; bounds: DOMRect } | undefined;
    function settle() {
      // In solid mode the native pressed button is the entire resting selection.
      if (weak || reduced.matches || !CSS.supports('backdrop-filter', 'url(#mc-rim)')) {
        setOptics('solid');
        return;
      }
      const selected = buttons[sections.indexOf(active.current)]!;
      const w = selected.offsetWidth, h = selected.offsetHeight;
      if (!w || !h) return;
      place(selected.offsetLeft, selected.offsetTop, w, h);
      if (size !== `${w}:${h}`) {
        try {
          const map = rim(w, h);
          if (map) { image.setAttribute('href', map); size = `${w}:${h}`; }
        } catch { size = ''; }
      }
      setOptics(size ? 'rim' : 'solid');
    }
    function place(x: number, y: number, width: number, height: number) {
      lens.style.width = `${width}px`; lens.style.height = `${height}px`;
      lens.style.transform = `translate3d(${x}px,${y}px,0)`;
    }
    function reset() {
      if (drag) { swallow = true; drag = undefined; }
      delete nav.dataset.drag;
      settle();
    }
    function down(e: PointerEvent) {
      if (drag || !e.isPrimary || e.button !== 0) return;
      const start = (e.target as Element).closest('button');
      if (!start) return;
      swallow = false;
      const bounds = nav.getBoundingClientRect();
      drag = { id:e.pointerId, x:e.clientX, y:e.clientY, start, moved:false, bounds,
        horizontal:getComputedStyle(nav).flexDirection === 'row', width:start.offsetWidth, height:start.offsetHeight,
        dx:start.offsetLeft, dy:start.offsetTop };
      start.setPointerCapture(e.pointerId);
    }
    function move(e: PointerEvent) {
      if (!drag || e.pointerId !== drag.id) return;
      const x = e.clientX - drag.x, y = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(x, y) < 6) return;
      if (!drag.moved) {
        if (drag.horizontal ? Math.abs(x) <= Math.abs(y) : Math.abs(y) <= Math.abs(x)) { reset(); return; }
        drag.moved = true; nav.dataset.drag = 'true';
      }
      const { horizontal, bounds, width, height, dx, dy } = drag;
      const axis = horizontal ? x : y;
      const size = horizontal ? width : height;
      const end = (horizontal ? bounds.width : bounds.height) - size - 3;
      const position = Math.max(3, Math.min(end, (horizontal ? dx : dy) + axis));
      // Spend only real free space on stretch. Keep a 3px inset at both ends.
      const extra = nav.dataset.optics === 'rim' ? Math.min(position - 3, end - position,
        size * .075 * Math.tanh(Math.abs(axis) / 45)) : 0;
      if (horizontal) place(position - extra, dy, width + extra * 2, height);
      else place(dx, position - extra, width, height + extra * 2);
    }
    function finish(e: PointerEvent) {
      if (!drag || e.pointerId !== drag.id) return;
      let target = document.elementFromPoint(e.clientX, e.clientY)?.closest('button');
      if (drag.moved) {
        // Resolve from the final pointer, never from the stretched lens or a retained edge.
        const { horizontal, bounds } = drag;
        const across = horizontal ? e.clientY - bounds.top : e.clientX - bounds.left;
        const along = horizontal ? e.clientX - bounds.left : e.clientY - bounds.top;
        target = undefined;
        if (across >= -8 && across <= (horizontal ? bounds.height : bounds.width) + 8) {
          let best = Infinity;
          for (const button of buttons) {
            if (button.disabled || !button.offsetWidth) continue;
            const from = horizontal ? button.offsetLeft : button.offsetTop;
            const distance = Math.max(from - along, along - from - (horizontal ? button.offsetWidth : button.offsetHeight), 0);
            if (distance < best) { best = distance; target = button; }
          }
        }
      }
      const index = target ? buttons.indexOf(target) : -1;
      const moved = drag.moved;
      swallow = moved || target !== drag.start;
      drag = undefined;
      if (moved && index >= 0) {
        active.current = sections[index]!;
        choose.current(active.current);
        target?.focus({ preventScroll: true });
      }
      if (moved) reset();
    }
    function cancel(e: PointerEvent) { if (drag?.id === e.pointerId) reset(); }
    function key(e: KeyboardEvent) { if (e.key === 'Escape' && drag) reset(); }
    function click(e: MouseEvent) {
      if (swallow && e.detail) { e.stopPropagation(); e.preventDefault(); }
      swallow = false;
    }
    const observer = new ResizeObserver(() => {
      // Never interpolate from a retired layout (rotation, font or language change).
      reset();
      lens.getAnimations().forEach(animation => animation.cancel());
    });
    observer.observe(nav); buttons.forEach(button => observer.observe(button));
    const listener = new AbortController();
    const options = { signal: listener.signal };
    nav.addEventListener('pointerdown', down, options);
    nav.addEventListener('pointermove', move, options);
    nav.addEventListener('pointerup', finish, options);
    nav.addEventListener('pointercancel', cancel, options);
    nav.addEventListener('lostpointercapture', cancel, options);
    nav.addEventListener('click', click, { ...options, capture: true });
    window.addEventListener('blur', reset, options);
    window.addEventListener('keydown', key, options);
    reduced.addEventListener('change', reset, options);
    settle();
    return () => { listener.abort(); observer.disconnect(); changes.disconnect(); delete nav.dataset.optics; app?.removeAttribute('data-solid'); };
  }, []);
  return <nav ref={rail} className="app-tabs" aria-label={label}>
    <svg aria-hidden="true" width="0" height="0" style={{position:'absolute'}}>
      <defs><filter id="mc-rim" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feImage width="100%" height="100%" preserveAspectRatio="none" result="rim" />
        <feDisplacementMap in="SourceGraphic" in2="rim" scale="22" xChannelSelector="R" yChannelSelector="G" />
      </filter></defs>
    </svg>
    <span className="section-lens" aria-hidden="true" />
    {sections.map(key => {
      const short = names[key] === 'Overview' ? 'Home' : names[key] === 'Conversation' ? 'Control' : undefined;
      return <button key={key} onClick={() => select(key)} aria-pressed={current === key}>
        <Icon name={key} />{compact && short ? short : names[key]}
      </button>;
    })}
  </nav>;
}
