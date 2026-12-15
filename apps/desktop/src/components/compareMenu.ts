import { ArrowsLeftRightIcon } from '@getnothing/icons';

import { baseName } from '@/lib/format';

import type { MenuItem } from './Overlay';

/** The file picked with "Select for compare", and the folder it is in: every explorer of that folder offers it. */
let chosen: { root: string; path: string } | null = null;

/**
 * The explorer's entries to compare files, as VS Code's: a file is selected, then another compared with it (the first on
 * the left); two files selected together compare at once.
 */
export function compareMenu(
  root: string,
  file: { path: string; dir: boolean },
  /** The files selected, the clicked one included, in the order they were picked. */
  selected: string[],
  compare: (left: string, right: string) => void,
): MenuItem[] {
  const [left, right] = selected;
  if (left !== undefined && right !== undefined) {
    if (selected.length > 2) return [];
    return [{ label: 'Compare the two files', icon: ArrowsLeftRightIcon, onSelect: () => compare(left, right) }];
  }
  if (file.dir) return [];
  const first = chosen?.root === root && chosen.path !== file.path ? chosen.path : null;
  return [
    ...(first === null
      ? []
      : [
          {
            label: `Compare with ${baseName(first)}`,
            icon: ArrowsLeftRightIcon,
            onSelect: () => compare(first, file.path),
          },
        ]),
    {
      label: 'Select for compare',
      icon: ArrowsLeftRightIcon,
      onSelect: () => {
        chosen = { root, path: file.path };
      },
    },
  ];
}
