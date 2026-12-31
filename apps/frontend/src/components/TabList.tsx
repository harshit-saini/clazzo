import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

/**
 * The pill-shaped tab track. On a phone the track scrolls sideways, so the
 * selected tab can start (or end up) outside it, for instance when a link opens
 * a page straight on its third tab. This keeps the selected one in view.
 */
export function TabList({
  label,
  active,
  onKeyDown,
  children,
}: {
  label: string;
  /** Key of the selected tab; the track re-centres whenever it changes. */
  active: string;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);

  // Moves only the track itself. scrollIntoView() could also scroll the page.
  useEffect(() => {
    const track = trackRef.current;
    const tab = track?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!track || !tab) return;
    const trackBox = track.getBoundingClientRect();
    const tabBox = tab.getBoundingClientRect();
    track.scrollLeft += tabBox.left + tabBox.width / 2 - (trackBox.left + trackBox.width / 2);
  }, [active]);

  return (
    <div ref={trackRef} className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
