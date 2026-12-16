import type { SessionLink } from './api';

/** How a multi-repo session's link reads on its tile: a short word and its tone. */
export function linkWords(link: SessionLink): { word: string; tone: 'quiet' | 'warning' } {
  switch (link.state) {
    case 'linked':
      return { word: 'linked', tone: 'quiet' };
    case 'linking':
      return { word: 'linking…', tone: 'quiet' };
    case 'pending':
      return { word: 'to link', tone: 'quiet' };
    case 'notLinked':
      return { word: 'not linked', tone: 'warning' };
  }
}

/** `linked: libs/core → api` */
export function linkLabel(link: SessionLink): string {
  return `${linkWords(link).word}: ${link.library} → ${link.consumer}`;
}

/** Its tooltip: the package and its manager, why it is not linked, and how to link it by hand. */
export function linkTitle(link: SessionLink): string {
  return [
    `${link.package} (${link.manager})`,
    link.reason,
    link.state !== 'linked' && link.byHand ? `By hand: ${link.byHand}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}
