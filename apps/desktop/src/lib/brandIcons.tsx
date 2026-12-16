import { type IconProps, useIconContext } from '@getnothing/icons';
import { type SimpleIcon, siCloudflare, siDiscord, siDocker, siGithubcopilot, siOllama, siRailway } from 'simple-icons';

import type { IconComponent } from './icons';
import { logoColor } from './techIcons';

/**
 * Brands' own marks (Simple Icons, CC0) as icons drawn like `@getnothing/icons`'s: filled in the text colour, sized by
 * the same provider and props, they sit in the same menus, tabs and navigation as the other icons. getnothing's brand
 * marks are Phosphor's, without these.
 */
function brand(icon: SimpleIcon): IconComponent {
  function BrandIcon({ size, variant: _variant, title, className, ...props }: IconProps) {
    const context = useIconContext();
    const resolved = size ?? context.size ?? '1em';
    const labelled = Boolean(title?.trim());
    return (
      <svg
        width={resolved}
        height={resolved}
        focusable="false"
        {...props}
        viewBox="0 0 24 24"
        fill="currentColor"
        className={['nt-icon', className].filter(Boolean).join(' ')}
        role={labelled ? 'img' : undefined}
        aria-hidden={labelled ? undefined : true}
      >
        {labelled && <title>{title}</title>}
        <path d={icon.path} />
      </svg>
    );
  }
  BrandIcon.displayName = `${icon.title}Icon`;
  return BrandIcon;
}

export const CloudflareIcon = brand(siCloudflare);
export const DiscordIcon = brand(siDiscord);
export const DockerIcon = brand(siDocker);
export const GitHubCopilotIcon = brand(siGithubcopilot);
export const OllamaIcon = brand(siOllama);
export const RailwayIcon = brand(siRailway);

/** A brand's colour where a mark is shown in colour (an editor tab), the text colour when it is near black or white. */
export const BRAND_COLORS = {
  docker: logoColor(siDocker.hex),
} as const;
