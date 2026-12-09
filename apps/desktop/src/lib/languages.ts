const LANGUAGES: [RegExp, string][] = [
  [/\.tsx?$|\.mts$|\.cts$/, 'TypeScript'],
  [/\.jsx?$|\.mjs$|\.cjs$/, 'JavaScript'],
  [/\.rs$/, 'Rust'],
  [/\.py$/, 'Python'],
  [/\.go$/, 'Go'],
  [/\.swift$/, 'Swift'],
  [/\.kts?$/, 'Kotlin'],
  [/\.java$/, 'Java'],
  [/\.rb$/, 'Ruby'],
  [/\.php$/, 'PHP'],
  [/\.(c|h)$/, 'C'],
  [/\.(cpp|cc|hpp)$/, 'C++'],
  [/\.cs$/, 'C#'],
  [/\.vue$/, 'Vue'],
  [/\.svelte$/, 'Svelte'],
  [/\.json$|\.jsonc$/, 'JSON'],
  [/\.mdx?$/, 'Markdown'],
  [/\.s?css$/, 'CSS'],
  [/\.html?$/, 'HTML'],
  [/\.ya?ml$/, 'YAML'],
  [/\.toml$/, 'TOML'],
  [/\.(sh|bash|zsh)$/, 'Shell'],
  [/\.sql$/, 'SQL'],
];

/** A file's language, from its name, as the editor's footer and the time card name it. */
export function languageName(path: string): string {
  return LANGUAGES.find(([pattern]) => pattern.test(path))?.[1] ?? 'Plain text';
}
