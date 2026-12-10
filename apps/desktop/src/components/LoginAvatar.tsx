import { useState } from 'react';

import { avatarOf } from '@/lib/shared';

/**
 * A GitHub login's picture in a squircle, or its initial on a quiet tile when there is none (the browser preview) or
 * it fails to load.
 */
export function LoginAvatar({ login, className = 'size-6 text-[11px]' }: { login: string; className?: string }) {
  const src = avatarOf(login);
  const [failed, setFailed] = useState(false);
  if (src && !failed)
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={`shrink-0 bg-hover squircle ${className}`}
      />
    );
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center bg-active squircle leading-none font-semibold text-muted uppercase ${className}`}
    >
      {login.charAt(0)}
    </span>
  );
}
