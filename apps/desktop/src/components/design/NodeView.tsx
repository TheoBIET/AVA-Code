import { memo, useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { iconVariant } from '@/lib/design/iconNames';
import { nodeStyle } from '@/lib/design/style';
import type { TokenSet } from '@/lib/design/tokens';
import type { Doc, Mode, Node } from '@/lib/design/types';

import { NamedIcon } from '../NamedIcon';

type Props = {
  doc: Doc;
  id: string;
  tokens: TokenSet;
  mode: Mode;
  projectId: string;
  /** The design file, for image URLs. */
  file: string;
  /** How deep this node is; a corrupt design that loops stops here. */
  depth?: number;
};

/** The deepest nesting drawn. */
const MAX_DEPTH = 64;

/** Image URLs by `src`, kept for the session: the backend answers with the whole file as a data URL. */
const assetUrls = new Map<string, Promise<string>>();

function assetUrl(projectId: string, file: string, src: string): Promise<string> {
  const key = `${projectId}\n${file}\n${src}`;
  let url = assetUrls.get(key);
  if (!url) {
    url = api.designAssetUrl(projectId, file, src);
    url.catch(() => assetUrls.delete(key));
    assetUrls.set(key, url);
  }
  return url;
}

/** Whether `id` and everything below it is the very same objects in both documents. */
function sameSubtree(a: Doc, b: Doc, id: string, depth = 0): boolean {
  const x = a.nodes[id];
  if (x !== b.nodes[id]) return false;
  return !x || depth >= MAX_DEPTH || (x.children ?? []).every((child) => sameSubtree(a, b, child, depth + 1));
}

/** Whether the node's parent (what its sizing depends on) is the same object in both documents. */
function sameParent(a: Doc, b: Doc, id: string): boolean {
  const pa = a.nodes[id]?.parent;
  const pb = b.nodes[id]?.parent;
  return pa === pb && (!pa || a.nodes[pa] === b.nodes[pa]);
}

function Image({
  node,
  style,
  projectId,
  file,
}: {
  node: Node;
  style: React.CSSProperties;
  projectId: string;
  file: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const src = node.src;
  useEffect(() => {
    if (!src) return;
    let live = true;
    setUrl(null);
    assetUrl(projectId, file, src).then(
      (u) => live && setUrl(u),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, file, src]);
  if (!url) {
    return <div data-node-id={node.id} style={{ ...style, background: 'rgba(128,128,128,0.15)' }} />;
  }
  return <img data-node-id={node.id} src={url} alt={node.name ?? ''} style={style} draggable={false} />;
}

/** One node of a design as a real element with the CSS the exported code would have, and its children below it. */
export const NodeView = memo(
  function NodeView({ doc, id, tokens, mode, projectId, file, depth = 0 }: Props) {
    const node = doc.nodes[id];
    if (!node || node.visible === false || depth > MAX_DEPTH) return null;
    const parent = node.parent ? (doc.nodes[node.parent] ?? null) : null;
    const children = (node.children ?? []).filter((c) => doc.nodes[c]?.visible !== false && doc.nodes[c]);
    const hasAbsolute = children.some((c) => doc.nodes[c]?.absolute);
    const style = nodeStyle(node, parent, tokens, mode, hasAbsolute);

    switch (node.type) {
      case 'text':
        return (
          <div data-node-id={id} style={style}>
            {node.text ?? ''}
          </div>
        );
      case 'image':
        return <Image node={node} style={style} projectId={projectId} file={file} />;
      case 'icon': {
        // getnothing's icon, or Lucide's for a name stored before getnothing that it lacks; a dashed box for neither.
        return (
          <NamedIcon
            name={node.icon ?? 'circle'}
            data-node-id={id}
            style={style}
            variant={iconVariant(node.iconStroke)}
            strokeWidth={node.iconStroke ?? 2}
            width="100%"
            height="100%"
            missing={<div data-node-id={id} style={{ ...style, border: '1px dashed currentColor', opacity: 0.4 }} />}
          />
        );
      }
      default:
        return (
          <div data-node-id={id} style={style}>
            {children.map((c) => (
              <NodeView
                key={c}
                doc={doc}
                id={c}
                tokens={tokens}
                mode={mode}
                projectId={projectId}
                file={file}
                depth={depth + 1}
              />
            ))}
          </div>
        );
    }
  },
  (a, b) =>
    a.id === b.id &&
    a.tokens === b.tokens &&
    a.mode === b.mode &&
    a.projectId === b.projectId &&
    a.file === b.file &&
    (a.doc === b.doc || (sameSubtree(a.doc, b.doc, a.id) && sameParent(a.doc, b.doc, a.id))),
);
