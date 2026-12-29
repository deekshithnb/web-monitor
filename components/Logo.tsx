// The Sightglass mark: a round sight glass with a pulse line running through
// it, on a rounded tile. It takes its colours from the theme (the accent for
// the tile, the surface for the glass) so it reads in light and dark mode.
// app/icon.svg is the same drawing with fixed colours, for the browser tab.

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--accent)" />
      <g fill="none" stroke="var(--surface)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="16" cy="16" r="9" />
        <path d="M4 16.5h6.5l2.2-4.5 3.6 8.5 2.8-6 1.4 2H28" />
      </g>
    </svg>
  );
}
