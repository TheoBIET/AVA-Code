import { siGitlab } from 'simple-icons';

import type { RepoProvider } from '@/lib/api';

import { GitHubMark } from './GitHubMark';

/** GitLab's tanuki (Simple Icons, CC0), in the text's colour like the GitHub mark. */
export function GitLabMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d={siGitlab.path} />
    </svg>
  );
}

/** The mark of where a repository lives: GitLab's tanuki, else GitHub's (a GitHub Enterprise too). */
export function ProviderMark({ provider, className = '' }: { provider: RepoProvider; className?: string }) {
  return provider === 'gitlab' ? <GitLabMark className={className} /> : <GitHubMark className={className} />;
}

/** The provider's name, for titles: "Open … on GitLab". */
export function providerName(provider: RepoProvider): string {
  if (provider === 'gitlab') return 'GitLab';
  return provider === 'githubEnterprise' ? 'GitHub Enterprise' : 'GitHub';
}
