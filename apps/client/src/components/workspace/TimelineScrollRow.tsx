import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { computeHorizontalScrollHints } from './timelineToolbarScroll';

interface Props {
  children: ReactNode;
  className: string;
  testIdPrefix: string;
  scrollLeftLabel: string;
  scrollRightLabel: string;
  rightSlot?: ReactNode;
  role?: 'toolbar';
  'aria-label'?: string;
}

export function TimelineScrollRow({
  children, className, testIdPrefix, scrollLeftLabel, scrollRightLabel, rightSlot, ...attributes
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [hints, setHints] = useState(() => computeHorizontalScrollHints(0, 0, 0));

  useLayoutEffect(() => {
    const row = viewport.current!;
    const measure = () => {
      const next = computeHorizontalScrollHints(row.scrollLeft, row.clientWidth, row.scrollWidth);
      setHints((prev) => prev.canScrollLeft === next.canScrollLeft && prev.canScrollRight === next.canScrollRight
        && prev.hasOverflow === next.hasOverflow ? prev : next);
    };
    measure();
    row.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(row);
    observer?.observe(content.current!);
    if (!observer) window.addEventListener('resize', measure);
    return () => {
      row.removeEventListener('scroll', measure);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const edge = (left: boolean) => {
    const label = left ? scrollLeftLabel : scrollRightLabel;
    const Icon = left ? ChevronLeft : ChevronRight;
    return (
      <div className={`pointer-events-none absolute inset-y-0 z-10 flex w-9 items-center from-neutral-950 via-neutral-900/90 to-transparent ${left
        ? 'left-0 bg-gradient-to-r' : 'right-0 justify-end bg-gradient-to-l'}`}>
        <button type="button" data-testid={`${testIdPrefix}-${left ? 'left' : 'right'}`} aria-label={label} title={label}
          className="pointer-events-auto grid h-full w-6 place-items-center text-neutral-200 hover:text-white"
          onClick={() => viewport.current?.scrollBy({ left: left ? -180 : 180, behavior: 'smooth' })}>
          <Icon className="h-4 w-4" />
        </button>
      </div>
    );
  };

  return (
    <div {...attributes} className={`flex min-w-0 shrink-0 items-center ${className}`}>
      <div className="relative min-w-0 flex-1">
        <div ref={viewport} className="no-scrollbar overflow-x-auto scroll-px-6" style={{ touchAction: 'pan-x' }}>
          <div ref={content} className="flex w-max min-w-full items-center gap-1 px-2">{children}</div>
        </div>
        {hints.canScrollLeft && edge(true)}
        {hints.canScrollRight && edge(false)}
      </div>
      {rightSlot}
    </div>
  );
}
