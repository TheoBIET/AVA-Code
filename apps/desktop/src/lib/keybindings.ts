import { api } from './api';
import { applyKeybindings } from './commands';

let modified = -1;
let problems: string[] = [];

/** What keybindings.json says that AVA could not use, for Settings. */
export function keybindingProblems(): string[] {
  return problems;
}

/** Reads keybindings.json again when it changed, and applies it over the default shortcuts. */
export async function loadKeybindings() {
  try {
    const file = await api.keybindingsFile();
    if (file.modified === modified) return;
    modified = file.modified;
    problems = [...(file.error ? [file.error] : []), ...applyKeybindings(file.entries)];
    for (const problem of problems) console.warn(`keybindings.json: ${problem}`);
  } catch {
    // Keeps the shortcuts in use.
  }
}
