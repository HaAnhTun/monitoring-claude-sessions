// Draws a render tree of the adapter (ADR 0125). The only file that imports the splitter library, so a replacement of the
// library changes this file alone. Sizes are defaults of a group, set again only when the document changes them; a size the
// person gave is told to the host, and nothing here reads or writes the document. A panel is drawn where its node stands and is
// mounted while it is visible; content is keyed by instance id, so no instance ever takes over the state of another.
import { Fragment, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Group, Panel, Separator, useGroupRef, type Layout } from 'react-resizable-panels';

import { LIBRARY_ID_PREFIX } from './constants.ts';
import { messages } from './i18n.ts';
import { activeItem, resolveSizes, type RenderChild, type RenderGroupNode, type RenderNode } from './layout-adapter.ts';
import type { ChildSize } from './resize-ops.ts';
import { useScopedT } from './scoped-i18n.ts';
import { TabGroup } from './TabGroup.tsx';

export interface LayoutRendererProps {
  readonly tree: RenderNode;
  readonly renderPanel: (panelId: string) => ReactNode;
  /** The tabs the person picked, by the id of the group: state of the page, never written to the document. */
  readonly picks: ReadonlyMap<string, string>;
  readonly onPick: (groupId: string, panelId: string) => void;
  /** Panels that keep their place and take no room: their slot and the separators beside it are not drawn (ADR 0126). */
  readonly folded?: ReadonlySet<string> | undefined;
  /** Names the document drawn. When it changes, a group whose sizes changed takes them; its panels stay mounted. */
  readonly revision?: string | undefined;
  /** Sizes the person gave the children of the split at `path` (`root`, `root.1`), in the order of the document. */
  readonly onResize?:
    ((path: string, sizes: readonly ChildSize[], meta: { readonly isUserInteraction: boolean }) => void) | undefined;
}

type Host = Omit<LayoutRendererProps, 'tree'>;

const SEPARATOR_FOLDED = 'lhost-separator lhost-separator--folded';

/** The library puts its ids into the page, so they carry the path of their group: unique, and never an id of the app. */
const libraryId = (group: RenderGroupNode, child: RenderChild): string =>
  `${LIBRARY_ID_PREFIX}${group.path}.${child.id}`;

function panelLengths(element: HTMLElement | null, horizontal: boolean): number[] {
  const panels = element?.querySelectorAll<HTMLElement>(':scope > [data-panel]') ?? [];
  return [...panels].map((panel) => (horizontal ? panel.offsetWidth : panel.offsetHeight));
}

/** The length the panels of a group share, which is the group without its separators. */
const measuredLength = (element: HTMLElement | null, horizontal: boolean): number =>
  panelLengths(element, horizontal).reduce((sum, length) => sum + length, 0);

function SplitGroup({ node, host }: { node: RenderGroupNode; host: Host }) {
  const t = useScopedT(messages);
  const groupRef = useGroupRef();
  const element = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Layout>();
  const frame = useRef(0);
  const changeFrame = useRef(0);
  const resizeFrame = useRef(0);
  const horizontal = node.orientation === 'horizontal';

  const isFolded = (child: RenderChild | undefined): boolean =>
    child?.node.kind === 'panel' && host.folded?.has(child.node.id) === true;
  const anyFolded = node.children.some(isFolded);
  // a group that mounted with a folded panel was measured without it, so its sizes are set once every panel is drawn
  const [mountedFolded] = useState(anyFolded);

  const librarySizes = (shares: Readonly<Record<string, number>>): Layout =>
    Object.fromEntries(node.children.map((child) => [libraryId(node, child), shares[child.id] ?? 0]));

  // the sizes a group was last given by the document; a folded panel takes no room, so a change waits until it is back
  const signature = node.children.map((child) => `${child.defaultSize ?? ''}/${String(child.weight ?? '')}`).join();
  const given = useRef({ revision: host.revision, signature });
  const applyNextFrame = (): void => {
    if (given.current.revision === host.revision || anyFolded) return;
    if (given.current.signature === signature) {
      given.current = { revision: host.revision, signature };
      return;
    }
    cancelAnimationFrame(changeFrame.current);
    changeFrame.current = requestAnimationFrame(() => {
      const shares = resolveSizes(node.children, measuredLength(element.current, horizontal));
      if (shares === undefined) return;
      given.current = { revision: host.revision, signature };
      groupRef.current?.setLayout(librarySizes(shares));
    });
  };
  const applyWhenChanged = useEffectEvent(applyNextFrame);
  useLayoutEffect(() => {
    applyWhenChanged();
    return () => {
      cancelAnimationFrame(changeFrame.current);
    };
  }, [host.revision, anyFolded]);
  useLayoutEffect(
    () => () => {
      cancelAnimationFrame(resizeFrame.current);
    },
    [],
  );

  // read a frame later, when the panels have the lengths the person left them with
  const tellResize = (layout: Layout, meta: { readonly isUserInteraction: boolean }): void => {
    cancelAnimationFrame(resizeFrame.current);
    resizeFrame.current = requestAnimationFrame(() => {
      const lengths = panelLengths(element.current, horizontal);
      if (lengths.every((length) => length === 0)) return;
      const sizes = node.children.map((child, index) => ({
        asPercentage: layout[libraryId(node, child)] ?? 0,
        inPixels: lengths[index] ?? 0,
      }));
      host.onResize?.(node.path, sizes, meta);
    });
  };

  // once, and only when the group has a size: from then on the sizes are the person's. Measured a frame later: the effects
  // of a group run before those of the groups around it, and its length is not final until they have laid out too
  const resolveNextFrame = (): void => {
    if (!(node.weighted || mountedFolded) || anyFolded || sizes !== undefined) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const shares = resolveSizes(node.children, measuredLength(element.current, horizontal));
      if (shares === undefined) return;
      setSizes(librarySizes(shares));
    });
  };
  const resolveWhenDrawn = useEffectEvent(resolveNextFrame);
  useLayoutEffect(() => {
    resolveWhenDrawn();
    return () => {
      cancelAnimationFrame(frame.current);
    };
  }, [anyFolded]);
  // applied a render later: the library registers a group again once its panels are known, and would lose an earlier layout
  useLayoutEffect(() => {
    if (sizes !== undefined) groupRef.current?.setLayout(sizes);
  }, [sizes, groupRef]);

  return (
    <Group
      className="lhost-group"
      orientation={node.orientation}
      resizePreviewMode="separator"
      groupRef={groupRef}
      elementRef={element}
      // a group that had no size when it mounted is measured by the library later
      onLayoutChanged={(layout, meta) => {
        if (meta.isUserInteraction) {
          tellResize(layout, meta);
          return;
        }
        resolveNextFrame();
        applyNextFrame();
      }}
    >
      {node.children.map((child, index) => (
        <Fragment key={child.id}>
          {index === 0 ? null : (
            <Separator
              className={isFolded(child) || isFolded(node.children[index - 1]) ? SEPARATOR_FOLDED : 'lhost-separator'}
              aria-label={t('separator.label', { first: node.children[index - 1]?.title ?? '', second: child.title })}
            />
          )}
          <Panel
            id={libraryId(node, child)}
            className={isFolded(child) ? 'lhost-slot lhost-slot--folded' : 'lhost-slot'}
            groupResizeBehavior={child.resizeBehavior}
            {...(child.defaultSize === undefined ? {} : { defaultSize: child.defaultSize })}
            {...(child.minSize === undefined ? {} : { minSize: child.minSize })}
          >
            <LayoutNodeView node={child.node} host={host} />
          </Panel>
        </Fragment>
      ))}
    </Group>
  );
}

function LayoutNodeView({ node, host }: { node: RenderNode; host: Host }) {
  const t = useScopedT(messages);
  switch (node.kind) {
    case 'panel':
      return <Fragment key={node.id}>{host.renderPanel(node.id)}</Fragment>;
    case 'tabs':
      return (
        <TabGroup
          key={node.id}
          label={t('tabs.label')}
          items={node.items}
          active={activeItem(node, host.picks)}
          onSelect={(id) => {
            host.onPick(node.id, id);
          }}
          renderPanel={host.renderPanel}
        />
      );
    case 'group':
      return <SplitGroup key={node.key} node={node} host={host} />;
  }
}

export function LayoutRenderer({ tree, ...host }: LayoutRendererProps) {
  return (
    <div className="lhost">
      <LayoutNodeView node={tree} host={host} />
    </div>
  );
}
