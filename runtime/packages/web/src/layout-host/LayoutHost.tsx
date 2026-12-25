// The layout host of the Workspace page (ADR 0126). It takes a layout document, checks it, decides what is shown (the narrow
// rule, the project list drawer, the visibility policy), draws it through the lazy renderer and gives each instance its host.
// A layout only places panels: nothing here starts, stops or writes to a process. When the drawn layout fails, the last one
// that worked is drawn, else the built-in default, and at last the panels side by side without the splitter library. It also
// holds the layout bar, the preview of a proposal and the undo notice after an apply (ADR 0127). A size the person gives a
// split of the server layout is written back, and the server is told what was drawn (ADR 0122).
import {
  catalogueFromDefinitions,
  localize,
  placedIds,
  validateLayout,
  type LayoutDocument,
  type LayoutNode,
  type SplitNode,
} from '@mcs/shared/layout';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
  type RefObject,
} from 'react';

import { Skeleton } from '../components/Skeleton.tsx';
import { useInstance } from '../data/hooks/useInstance.ts';
import { useI18n, useT } from '../i18n/context.ts';
import { WorkspaceSessionContext, useWorkspaceSessionContext } from '../pages/workspace/WorkspaceSessionContext.tsx';
import { registry } from '../panels-registry/registry.ts';
import { useAnnounce } from '../state/announcer.tsx';
import { MQ_LIST_OVERLAY, useMediaQuery } from '../state/use-media-query.ts';
import { LIST_COLUMN_COMPACT_PX, LIST_COMPACT_QUERY, NARROW_QUERY } from './constants.ts';
import { createCrashLedger, type CrashLedger } from './crash-ledger.ts';
import { ListDrawerContext } from './drawer-context.ts';
import { flattenForNarrow } from './flatten.ts';
import { HostChrome, LayoutBar } from './HostChrome.tsx';
import { HostedPanel } from './HostedPanel.tsx';
import { messages } from './i18n.ts';
import { toRenderTree, type RenderNode } from './layout-adapter.ts';
import { EMBEDDED_LAYOUT, useActiveLayout, type LayoutCandidate } from './layout-source.ts';
import { createPanelStateStore, type PanelStateStore } from './panel-state.ts';
import { createRenderFacts, RenderFactsContext } from './render-facts.ts';
import { panelReportsOf, type InstanceRender } from './report.ts';
import type { ChildSize } from './resize-ops.ts';
import { resolveInstances, type InstanceState } from './resolve-instances.ts';
import { RootBoundary } from './RootBoundary.tsx';
import { useScopedT } from './scoped-i18n.ts';
import { UndoNotice } from './UndoNotice.tsx';
import { useLayoutOps } from './useLayoutOps.ts';
import { usePreviewParam } from './usePreviewParam.ts';
import { useReportPoster, type ReportContent } from './useReportPoster.ts';
import { shownPanels, visibilityOf, type PanelFacts, type Verdict } from './visibility.ts';

/** The renderer brings the splitter library, so it is a chunk of its own (ADR 0125). */
const LayoutRenderer = lazy(async () => {
  const { LayoutRenderer: component } = await import('./LayoutRenderer.tsx');
  return { default: component };
});

/** Both outlive a route change and are gone on reload: a panel that keeps crashing stays off until then. */
const PAGE_LEDGER = createCrashLedger();
const PAGE_STATE = createPanelStateStore();

const PROJECTS_TYPE = 'caw.projects';
const NO_PICKS: ReadonlyMap<string, string> = new Map();
const NO_PANELS: ReadonlySet<string> = new Set();

const identityOf = (candidate: LayoutCandidate): string => JSON.stringify(candidate.document);

/** The tree without the amounts of its sizes: a resize changes no panel, so nothing is mounted anew for it (ADR 0126). */
function shapeOf(node: LayoutNode): unknown {
  if (node.type !== 'split') return node;
  return {
    ...node,
    children: node.children.map((child) => ({
      ...child,
      size: 'px' in child.size ? 'px' : 'weight',
      node: shapeOf(child.node),
    })),
  };
}

/** The split at a path of the render tree: `root`, `root.1`. */
function splitAt(root: LayoutNode, path: string): SplitNode | undefined {
  let node: LayoutNode | undefined = root;
  for (const index of path.split('.').slice(1)) {
    node = node?.type === 'split' ? node.children[Number(index)]?.node : undefined;
  }
  return node?.type === 'split' ? node : undefined;
}

/**
 * The measured sizes without what the page itself did to them: a folded column, and the narrower column of a compact window,
 * keep the pixels of the document. `undefined` when the sizes say nothing that could be written.
 */
function personSizes(
  split: SplitNode,
  sizes: readonly ChildSize[],
  folded: ReadonlySet<string>,
  compactList: string | undefined,
): ChildSize[] | undefined {
  const own = split.children.flatMap((child, index): ChildSize[] => {
    const measured = sizes[index];
    if (measured === undefined) return [];
    const id = child.node.type === 'panel' ? child.node.id : undefined;
    const px = 'px' in child.size ? child.size.px : undefined;
    if (id !== undefined && folded.has(id)) return px === undefined ? [] : [{ ...measured, inPixels: px }];
    const narrowed =
      id !== undefined &&
      id === compactList &&
      px !== undefined &&
      px > LIST_COLUMN_COMPACT_PX &&
      Math.abs(measured.inPixels - LIST_COLUMN_COMPACT_PX) < 2;
    return [narrowed ? { ...measured, inPixels: px } : measured];
  });
  return own.length === split.children.length ? own : undefined;
}

/** Announces a layout before the sibling after it draws it: the effects of siblings run in their order. */
function BeforeDraw({ content, announce }: { content: ReportContent; announce: (content: ReportContent) => void }) {
  const tell = useEffectEvent(() => {
    announce(content);
  });
  useLayoutEffect(() => {
    tell();
  }, []);
  return null;
}

/** The tree without the placements of one panel; `null` when nothing is left. A split of one child is that child. */
function withoutPanel(node: LayoutNode, panelId: string): LayoutNode | null {
  switch (node.type) {
    case 'panel':
      return node.id === panelId ? null : node;
    case 'tabs': {
      const items = node.items.filter((item) => item !== panelId);
      const [first] = items;
      if (first === undefined) return null;
      return { type: 'tabs', active: items.includes(node.active) ? node.active : first, items };
    }
    case 'split': {
      const children = node.children.flatMap((child) => {
        const kept = withoutPanel(child.node, panelId);
        return kept === null ? [] : [{ ...child, node: kept }];
      });
      const [first, second] = children;
      if (first === undefined) return null;
      return second === undefined ? first.node : { ...node, children };
    }
  }
}

/** Whether the panel has a slot of its own in a split: only such a slot can be folded. */
function hasSlot(tree: RenderNode, panelId: string): boolean {
  return (
    tree.kind === 'group' &&
    tree.children.some(({ node }) => (node.kind === 'panel' && node.id === panelId) || hasSlot(node, panelId))
  );
}

/** Between 1024 and 1279 px the column of the project list is narrower, as the design of the Workspace has it. */
function withCompactList(tree: RenderNode, listId: string): RenderNode {
  if (tree.kind !== 'group') return tree;
  return {
    ...tree,
    children: tree.children.map((child) => {
      const size = Number.parseFloat(child.defaultSize ?? '');
      const list =
        child.node.kind === 'panel' && child.node.id === listId && child.resizeBehavior === 'preserve-pixel-size';
      return list && size > LIST_COLUMN_COMPACT_PX
        ? { ...child, defaultSize: `${String(LIST_COLUMN_COMPACT_PX)}px` }
        : { ...child, node: withCompactList(child.node, listId) };
    }),
  };
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') void ref(value);
  else if (ref !== null && ref !== undefined) ref.current = value;
}

/**
 * The one `h1` of the page while its panel is not there yet: the chunks of the renderer and of the panels load after the page,
 * so a hidden heading takes the ref of the page first, and gives the focus it was given to the heading that replaces it.
 */
function useHeadingHandover(pageRef: Ref<HTMLHeadingElement>) {
  const placeholder = useRef<HTMLHeadingElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const [attached, setAttached] = useState(false);
  // an object ref, not a callback: the pane also reads it, to give the focus back to its heading
  const headingRef = useMemo<RefObject<HTMLHeadingElement | null>>(
    () => ({
      get current() {
        return heading.current;
      },
      set current(node) {
        const focused = placeholder.current !== null && document.activeElement === placeholder.current;
        heading.current = node;
        assignRef(pageRef, node);
        setAttached(node !== null);
        if (focused) node?.focus();
      },
    }),
    [pageRef],
  );
  const placeholderRef = useCallback(
    (node: HTMLHeadingElement | null) => {
      placeholder.current = node;
      if (node !== null) assignRef(pageRef, node);
    },
    [pageRef],
  );
  return { attached, headingRef, placeholderRef };
}

/** Tells the host that the drawn layout committed: it is the one to go back to. */
function Committed({ onCommit }: { onCommit: () => void }) {
  useEffect(() => {
    onCommit();
  });
  return null;
}

export interface LayoutHostProps {
  readonly context: { readonly session: string | null; readonly folder: string | null };
  /** The layout to draw; that of the server or the built-in default when left out. */
  readonly source?: LayoutCandidate | undefined;
  /** A preview of a proposed layout: the panels that may act are frames. `?preview=` of the page does the same. */
  readonly preview?: boolean;
  readonly ledger?: CrashLedger;
  readonly state?: PanelStateStore;
}

export function LayoutHost({
  context,
  source,
  preview = false,
  ledger = PAGE_LEDGER,
  state = PAGE_STATE,
}: LayoutHostProps) {
  const t = useScopedT(messages);
  const tShared = useT();
  const { locale } = useI18n();
  const session = useWorkspaceSessionContext();
  const instance = useInstance().data;
  const kind = instance?.kind ?? 'user';
  const hooks = instance?.features.hooks ?? false;
  const overlay = useMediaQuery(MQ_LIST_OVERLAY);
  const narrow = useMediaQuery(NARROW_QUERY);
  const compact = useMediaQuery(LIST_COMPACT_QUERY);
  const param = usePreviewParam();
  const active = useActiveLayout(param.pid);
  const candidate = source ?? active.candidate;
  const inert = preview || active.preview !== null;
  const [applied, setApplied] = useState<string | null>(null);

  // ---- which document: the candidate, else the last one that worked, else the built-in default ----------------------------
  const catalogue = useMemo(() => catalogueFromDefinitions(registry.list().map((entry) => entry.definition)), []);
  const sound = useMemo(
    () =>
      candidate.origin === 'embedded' ||
      // `base`: a type this version does not know keeps its placeholder instead of refusing the whole document
      validateLayout(candidate.document, catalogue, { base: candidate.document }).every(
        (finding) => finding.severity !== 'error',
      ),
    [candidate, catalogue],
  );
  const [crashed, setCrashed] = useState<ReadonlySet<string>>(NO_PANELS);
  const [lastGood, setLastGood] = useState<LayoutCandidate | null>(null);
  const usable = (layout: LayoutCandidate): boolean => !crashed.has(identityOf(layout));
  const fallback = lastGood !== null && usable(lastGood) ? lastGood : EMBEDDED_LAYOUT;
  const shown = sound && usable(candidate) ? candidate : fallback;
  const identity = identityOf(shown);
  const plain = !usable(shown);
  const onCommit = useCallback(() => {
    // a preview is not applied: it is never the layout to go back to
    if (shown.origin === 'preview') return;
    setLastGood((last) => (last !== null && identityOf(last) === identity ? last : shown));
  }, [identity, shown]);

  // ---- the instances -----------------------------------------------------------------------------------------------------
  const doc: LayoutDocument = shown.document;
  const shape = JSON.stringify({ ...doc, root: shapeOf(doc.root) });
  const states = useMemo(
    () =>
      resolveInstances(
        doc,
        registry,
        { kind, hooks, terminalAvailable: session.pane.state.kind !== 'unavailable', locale },
        shown.availability,
      ),
    [doc, kind, hooks, session.pane.state.kind, locale, shown.availability],
  );
  const factsOf = (id: string): PanelFacts => {
    const instance = states.get(id);
    if (instance?.kind !== 'ready') return { terminal: false, binding: null, inert: false };
    const { registration, config } = instance;
    return {
      terminal: registration.definition.sessionClass,
      binding: catalogue.get(registration.type)?.bindingOf(config) ?? null,
      inert: inert && registration.web.preview === 'inert',
    };
  };

  // ---- the tree: the project list may be a drawer beside the terminal, and a narrow window is one tab group -----------------
  const [picks, setPicks] = useState(NO_PICKS);
  const onPick = useCallback((groupId: string, panelId: string) => {
    setPicks((last) => new Map(last).set(groupId, panelId));
  }, []);
  const adapter = {
    documentKey: JSON.stringify(shapeOf(doc.root)),
    minOf: (id: string, axis: 'w' | 'h'): number => {
      const instance = states.get(id);
      return instance?.kind === 'ready' ? (instance.registration.definition.size?.min[axis] ?? 0) : 0;
    },
    titleOf: (id: string): string => states.get(id)?.title ?? id,
  };
  const listId = placedIds(doc.root).find((id) => {
    const instance = states.get(id);
    return instance?.kind === 'ready' && instance.registration.type === PROJECTS_TYPE;
  });
  const followsSelection = (id: string): boolean => {
    const facts = factsOf(id);
    return facts.terminal && facts.binding?.kind === 'selected';
  };
  // What a person can bring on screen: a narrow window gives each placed panel its own tab, whatever the document's groups
  // show, so no pick there decides the drawer; a wide one shows what its tree and the picks show.
  const reachable = narrow ? placedIds(doc.root) : shownPanels(toRenderTree(doc.root, adapter), picks);
  // the drawer opens from a terminal header: not one that the breaker switched off or the cap refuses (no cap among tabs)
  const hasHeader = (id: string): boolean => {
    const verdict = visibilityOf(narrow ? [id] : reachable, factsOf, ledger.isOff).get(id);
    return followsSelection(id) && (verdict === 'mounted' || verdict === 'inert');
  };
  const drawer = overlay && listId !== undefined && reachable.includes(listId) && reachable.some(hasHeader);
  // the drawer of a narrow window is no tab: it is drawn beside the layout
  const beside = drawer && narrow ? listId : undefined;
  const root = beside === undefined ? doc.root : (withoutPanel(doc.root, beside) ?? doc.root);
  const drawn = toRenderTree(flattenForNarrow(root, narrow), adapter);
  const tree = compact && listId !== undefined ? withCompactList(drawn, listId) : drawn;

  // ---- what is shown -----------------------------------------------------------------------------------------------------
  // the breaker changes a verdict when it switches a panel off, so the host draws again then
  useSyncExternalStore(ledger.subscribe, () => placedIds(doc.root).filter(ledger.isOff).join());
  const visible = [...shownPanels(tree, picks), ...(beside === undefined ? [] : [beside])];
  const verdicts = visibilityOf(visible, factsOf, ledger.isOff);
  const owner = visible.find((id) => verdicts.get(id) === 'mounted' && followsSelection(id));
  const [facts] = useState(createRenderFacts);
  useSyncExternalStore(facts.subscribe, facts.version);
  // A crash card stands in place of the whole panel, the header and its list button included. The drawer stays a drawer:
  // made a column or a tab it would mount the terminal anew.
  const header = owner !== undefined && facts.get(owner)?.crashed !== true;
  // the list can be used while it is mounted; the drawer only while there is a terminal header to open it
  const listShown = listId !== undefined && verdicts.get(listId) === 'mounted' && (!drawer || header);

  // ---- the session, as this layout can use it ------------------------------------------------------------------------------
  const columnPresent = session.pane.list !== null;
  // the list draws nothing only then; while the page does not know yet, it shows its skeleton in its column
  const noColumn = session.pane.state.kind === 'locked' || session.pane.state.kind === 'unavailable';
  // The button to open or fold the list stands in the header of the terminal that owns the page. A list that is neither a
  // drawer nor a column beside that terminal has no such button, so it is never folded away.
  const column = !overlay && header && !plain && listId !== undefined && hasSlot(tree, listId);
  const hasList = listShown && (drawer || column);
  // A list that shows its crash card holds no strip and starts no session. It keeps its place and its drawer, so Retry
  // stays in reach.
  const listUsable = listShown && facts.get(listId)?.crashed !== true;
  const { attached, headingRef, placeholderRef } = useHeadingHandover(session.pane.headingRef);
  const provided = {
    ...session,
    pane: {
      ...session.pane,
      headingRef,
      list: hasList ? session.pane.list : null,
      onOpenList: hasList ? session.pane.onOpenList : undefined,
      onOtherFolder: hasList ? session.pane.onOtherFolder : session.projects.onOtherFolder,
    },
  };
  const folded = new Set(
    listId !== undefined && (drawer || noColumn || (hasList && session.listState === 'collapsed')) ? [listId] : [],
  );

  // ---- resizes and the render report: only of the server layout, and only while it is what is drawn -------------------------
  const layout = active.snapshot;
  const applies =
    !inert &&
    layout?.enabled === true &&
    shown === candidate &&
    shown.origin === 'server' &&
    shown.document === layout.document
      ? layout
      : undefined;

  const ops = useLayoutOps();
  const announce = useAnnounce();
  const note = ops.note === null ? null : t(ops.note);
  useEffect(() => {
    if (note !== null) announce(note);
  }, [note, announce]);
  const onResize = (path: string, sizes: readonly ChildSize[], meta: { readonly isUserInteraction: boolean }): void => {
    const split = splitAt(root, path);
    const own = split && personSizes(split, sizes, folded, compact ? listId : undefined);
    if (split !== undefined && own !== undefined) ops.resize(split, own, meta);
  };

  const renderOf = (id: string): InstanceRender | undefined => {
    // behind a tab
    if (!visible.includes(id)) return undefined;
    const verdict: Verdict = verdicts.get(id) ?? 'mounted';
    if (verdict === 'inert') return { phase: 'inert' };
    if (verdict === 'terminal_cap' || verdict === 'duplicate_session') return { phase: 'suspended' };
    const fact = facts.get(id);
    const crashes = ledger.count(id);
    if (verdict === 'off' || (fact?.crashed === true && ledger.isOff(id))) return { phase: 'crash-off', crashes };
    if (fact?.crashed === true) return { phase: 'crashed', crashes };
    if (fact?.view !== undefined) {
      const { state: view, attached } = fact.view;
      return { phase: view === 'shown' ? 'mounted' : view === 'empty' ? 'suspended' : 'loading', attached };
    }
    // a terminal panel is mounted once it has said what it shows
    const instance = states.get(id);
    const awaited = instance?.kind === 'ready' && instance.registration.definition.sessionClass;
    return { phase: fact?.loaded === true && !awaited ? 'mounted' : 'loading' };
  };
  const content: ReportContent | null =
    applies === undefined ? null : { layoutHash: applies.hash, panels: panelReportsOf(doc, states, renderOf) };
  const poster = useReportPoster({ content, preview: inert, enabled: layout?.enabled === true });
  const { reportFallback } = poster;
  const appliedHash = applies?.hash;
  const onCrash = useCallback(() => {
    setCrashed((last) => new Set(last).add(identity));
    if (appliedHash !== undefined) reportFallback(appliedHash);
  }, [identity, appliedHash, reportFallback]);

  const renderPanel = (id: string) => {
    const instance: InstanceState | undefined = states.get(id);
    if (instance === undefined) return null;
    const verdict: Verdict = verdicts.get(id) ?? 'mounted';
    const owns = id === owner;
    return (
      <HostedPanel
        key={`${id}:${instance.kind === 'ready' ? instance.registration.type : instance.use}`}
        state={instance}
        verdict={verdict}
        headingLevel={owns ? 1 : 2}
        domId={owns ? 'terminal' : `lhost-${id}`}
        context={context}
        ledger={ledger}
        store={state}
      />
    );
  };

  const shownPreview =
    active.preview?.status === 'ready' && shown !== candidate
      ? { ...active.preview, status: 'unavailable' as const }
      : active.preview;
  const bar =
    active.snapshot === undefined && shownPreview === null ? undefined : (
      <LayoutBar
        snapshot={active.snapshot}
        preview={shownPreview}
        onPreview={param.enter}
        onExitPreview={param.exit}
        onApplied={setApplied}
      />
    );

  return (
    <WorkspaceSessionContext value={provided}>
      <RenderFactsContext value={facts}>
        <ListDrawerContext value={drawer}>
          <HostChrome
            bar={bar}
            strip={!listUsable}
            onNewSession={!listUsable && columnPresent && !inert ? session.projects.onOtherFolder : undefined}
          />
          {note === null ? null : <p className="lhost-note">{note}</p>}
          {owner !== undefined && attached ? null : (
            <h1 ref={placeholderRef} tabIndex={-1} className="sr-only">
              {owner === undefined ? localize(doc.title, locale) : tShared('route.workspace.title')}
            </h1>
          )}
          {beside === undefined ? null : <div className="lhost-drawer">{renderPanel(beside)}</div>}
          {plain ? (
            <div className="lhost lhost--plain">{visible.filter((id) => id !== beside).map(renderPanel)}</div>
          ) : (
            <>
              {content === null ? null : (
                <BeforeDraw key={content.layoutHash} content={content} announce={poster.announce} />
              )}
              <RootBoundary key={`${String(crashed.size)}:${shape}`} onCrash={onCrash}>
                <Suspense fallback={<Skeleton rows={6} variant="list" label={t('loading')} />}>
                  <LayoutRenderer
                    tree={tree}
                    renderPanel={renderPanel}
                    picks={picks}
                    onPick={onPick}
                    folded={folded}
                    revision={identity}
                    onResize={applies === undefined ? undefined : onResize}
                  />
                  <Committed onCommit={onCommit} />
                </Suspense>
              </RootBoundary>
            </>
          )}
          {applied === null ? null : (
            <UndoNotice
              key={applied}
              hash={applied}
              onDone={() => {
                setApplied(null);
              }}
            />
          )}
        </ListDrawerContext>
      </RenderFactsContext>
    </WorkspaceSessionContext>
  );
}
