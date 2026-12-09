import { petName, useInstalledPets, usePetFor } from '@/lib/pets';

import { PetSprite } from './PetSprite';

/** The pet of an agent or a session, small, at rest: next to the name it belongs to. */
export function PetAvatar({
  projectId,
  petKey,
  owner,
  size = 24,
}: {
  projectId: string;
  /** `member:<id>` or `session:<path>`. */
  petKey: string;
  /** Whose pet it is, for the tooltip: "Developer", "this session". */
  owner: string;
  size?: number;
}) {
  const slug = usePetFor(projectId, petKey);
  const { pets } = useInstalledPets();
  if (!slug) return null;
  const name = petName(pets, slug);
  return (
    <span title={`${name}, ${owner}'s pet`} className="inline-flex shrink-0" style={{ width: Math.round(size * 0.92) }}>
      <PetSprite slug={slug} name={name} size={size} paused />
    </span>
  );
}
