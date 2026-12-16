import { useMediaUrl } from '@/lib/design/media';
import type { ImageRef } from '@/lib/design/types';

/**
 * An image reference on the canvas (a screenshot, a mock someone dropped): the asset at its place and size; a press
 * anywhere on it selects it, unless it is locked (itself or by its section).
 */
export function ImageRefView({
  image,
  projectId,
  root,
  locked,
}: {
  image: ImageRef;
  projectId: string;
  root: string;
  locked: boolean;
}) {
  const url = useMediaUrl(projectId, root, image.file);
  return (
    <div
      data-image-id={image.id}
      data-select-id={locked ? undefined : image.id}
      className="absolute"
      style={{ left: image.x, top: image.y, width: image.width, height: image.height, zIndex: image.z }}
    >
      {url ? (
        <img src={url} alt={image.name} draggable={false} className="block size-full object-fill" />
      ) : (
        <div aria-label={image.name} className="size-full" style={{ background: 'rgb(128 128 128 / 0.15)' }} />
      )}
    </div>
  );
}
