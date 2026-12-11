import { createLucideIcon, type LucideIcon } from 'lucide-react';
import { type SimpleIcon, siCloudflare, siDiscord, siDocker, siGithubcopilot, siOllama, siRailway } from 'simple-icons';

import { logoColor } from './techIcons';

/**
 * Brands' own marks (Simple Icons, CC0) as Lucide icons: filled in the text colour, they sit in the same menus, tabs
 * and navigation as the other icons, at the same size. Lucide has no brand icons.
 */
function brand(icon: SimpleIcon): LucideIcon {
  return createLucideIcon(icon.title, [
    ['path', { d: icon.path, fill: 'currentColor', stroke: 'none', key: icon.slug }],
  ]);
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
