/** AVA runs on macOS, Linux and Windows (its tools in WSL): the few places that differ ask this. */
export const isMac = navigator.platform.toLowerCase().includes('mac');

export const isWindows = navigator.platform.toLowerCase().startsWith('win');

/** ⌘ on a Mac, Ctrl elsewhere: the key a click or a shortcut is modified with. */
export function modKey(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? event.metaKey : event.ctrlKey;
}

/** Keys as the Mac writes them (⇧⌘K, ⌘ click) as Linux writes them (Ctrl+Shift+K, Ctrl+click); a Mac's unchanged. */
export function keyLabel(text: string): string {
  if (isMac) return text;
  return text.replace(/([⌃⌥⇧⌘]+) ?/g, (_, glyphs: string) => {
    const names: string[] = [];
    if (/[⌃⌘]/.test(glyphs)) names.push('Ctrl');
    if (glyphs.includes('⌥')) names.push('Alt');
    if (glyphs.includes('⇧')) names.push('Shift');
    return names.map((name) => `${name}+`).join('');
  });
}

/** The machine as its owner calls it, for "this Mac" and "your Mac": a computer on Linux. */
export const MACHINE = isMac ? 'Mac' : 'computer';

/** The operating system by name, for "When macOS is dark": the system on Linux. */
export const SYSTEM = isMac ? 'macOS' : 'the system';

/** The system's file manager, for "Show in …". */
function fileManager(): string {
  if (isMac) return 'Finder';
  return isWindows ? 'Explorer' : 'Files';
}

export const FILE_MANAGER = fileManager();
