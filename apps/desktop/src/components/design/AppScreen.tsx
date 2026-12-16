import type { Areas } from '@/lib/design/installed';

/**
 * The phone's own screen over an installed app's page: the status bar and the home indicator, at the frame's scale. The
 * page goes under them (white, as iOS draws them over a page) or leaves them their place (`kept`).
 */
export function AppScreen({ areas, kept, width }: { areas: Areas; kept: Areas; width: number }) {
  const ink = kept.top > 0 ? '#000000' : '#ffffff';
  const tablet = width >= 744;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      style={{ fontFamily: '-apple-system, system-ui' }}
    >
      {areas.top > 0 && (
        <div
          className="absolute inset-x-0 top-0 flex items-center justify-between"
          style={{ height: areas.top, padding: tablet ? '0 20px' : '0 30px', color: ink }}
        >
          <span style={{ fontSize: areas.top > 24 ? 17 : 12, fontWeight: 600 }}>9:41</span>
          {areas.top >= 59 && (
            <span
              className="absolute left-1/2 -translate-x-1/2 rounded-full bg-black"
              style={{ top: 11, width: 125, height: 37 }}
            />
          )}
          <svg width="66" height="13" viewBox="0 0 66 13" fill={ink}>
            <rect x="0" y="8" width="3" height="4" rx="0.8" />
            <rect x="4.7" y="6" width="3" height="6" rx="0.8" />
            <rect x="9.4" y="3.5" width="3" height="8.5" rx="0.8" />
            <rect x="14.1" y="1" width="3" height="11" rx="0.8" />
            <path d="M29.5 3.2c2.2 0 4.2.9 5.7 2.3l1.1-1.2A9.8 9.8 0 0 0 29.5 1.500a9.800 9.800 0 0 0-6.800 2.800l1.100 1.200a8.200 8.200 0 0 1 5.700-2.300Zm0 3.700c1.200 0 2.300.5 3.100 1.200l1.200-1.200a6.200 6.200 0 0 0-8.600 0l1.200 1.200c.8-.7 1.900-1.200 3.100-1.200Zm0 3.400-1.700 1.100 1.700 1.100 1.700-1.100-1.700-1.100Z" />
            <rect x="40.500" y="1" width="21.500" height="11" rx="3.300" fill="none" stroke={ink} opacity="0.4" />
            <rect x="42" y="2.500" width="18.500" height="8" rx="2" />
            <path d="M63.200 4.800v3.400c.7-.3 1.200-1 1.200-1.700s-.5-1.400-1.200-1.700Z" opacity="0.5" />
          </svg>
        </div>
      )}
      {areas.bottom > 0 && (
        <div
          className="absolute left-1/2 -translate-x-1/2 rounded-full"
          style={{
            bottom: 8,
            width: tablet ? 230 : 139,
            height: 5,
            background: kept.bottom > 0 ? '#000000' : '#ffffff',
            mixBlendMode: kept.bottom > 0 ? 'normal' : 'difference',
          }}
        />
      )}
    </div>
  );
}
