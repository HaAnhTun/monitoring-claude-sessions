// One instance of a layout as the host draws it: the box with its id and size, then by its state and verdict the panel under
// its host object (frame, crash boundary, lazy chunk), a placeholder card, the card of a refused terminal or a preview frame.
import {
  createElement,
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type RefObject,
} from 'react';
import { useNavigate } from 'react-router';

import { ROUTES } from '../app/routes.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { Skeleton } from '../components/Skeleton.tsx';
import type { PanelComponent, PanelProps, PanelRegistration } from '../panels-registry/types.ts';
import { useAnnounce } from '../state/announcer.tsx';
import { HOST_ATTR, MAX_VISIBLE_TERMINALS } from './constants.ts';
import type { CrashLedger } from './crash-ledger.ts';
import { createPanelHost, PanelHostContext } from './host-context.ts';
import { messages } from './i18n.ts';
import { InertFrame } from './InertFrame.tsx';
import { InstanceBoundary } from './InstanceBoundary.tsx';
import { InstanceFrame } from './InstanceFrame.tsx';
import type { PanelStateStore } from './panel-state.ts';
import { PlaceholderCard } from './PlaceholderCard.tsx';
import { useRenderMark } from './render-facts.ts';
import type { InstanceState } from './resolve-instances.ts';
import { useScopedT } from './scoped-i18n.ts';
import { useInstanceStatus } from './usePanelHost.ts';
import type { Verdict } from './visibility.ts';

export interface HostedPanelProps {
  readonly state: InstanceState;
  readonly verdict: Verdict;
  /** 1 only for the panel that owns the heading of the page. */
  readonly headingLevel: 1 | 2;
  readonly domId: string;
  readonly context: { readonly session: string | null; readonly folder: string | null };
  readonly ledger: CrashLedger;
  readonly store: PanelStateStore;
}

/** A registry types the config of a panel as `never`, so any panel fits it; the config was checked against its definition. */
function takesAnyConfig(component: PanelComponent): component is PanelComponent & ComponentType<PanelProps> {
  return Boolean(component);
}

const chunks = new Map<string, LazyExoticComponent<ComponentType<PanelProps>>>();

/** The component of a type, lazy and made once, so a rendering never loads it twice. */
function chunkOf({ type, load }: PanelRegistration): LazyExoticComponent<ComponentType<PanelProps>> {
  const made =
    chunks.get(type) ??
    lazy(async () => {
      const { default: component } = await load();
      if (!takesAnyConfig(component)) throw new Error(`panel without a component: ${type}`);
      return { default: component };
    });
  chunks.set(type, made);
  return made;
}

const pathOf = (page: string): string => ROUTES.find((route) => route.key === page)?.path ?? '/';

function useBoxSize(box: RefObject<HTMLDivElement | null>): { readonly width: number; readonly height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    const measure = (): void => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((last) => (last.width === width && last.height === height ? last : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [box]);
  return size;
}

type ReadyState = Extract<InstanceState, { kind: 'ready' }>;

/** Stands beside the lazy component, so it is mounted only once the module of the panel is there. */
function Loaded({ id }: { id: string }) {
  useRenderMark(id, 'loaded');
  return null;
}

function LivePanel({
  state,
  size,
  ...props
}: HostedPanelProps & { state: ReadyState; size: { width: number; height: number } }) {
  const { headingLevel, domId, context, ledger, store } = props;
  const t = useScopedT(messages);
  const announce = useAnnounce();
  const navigate = useNavigate();
  const [status, setStatus] = useInstanceStatus();
  const [handles] = useState(() => new Set<{ focus: () => void; scrollToLatest?: () => void }>());
  const registerHandle = useCallback(
    (handle: { focus: () => void; scrollToLatest?: () => void }) => {
      handles.add(handle);
      return () => {
        handles.delete(handle);
      };
    },
    [handles],
  );
  const { id, registration, config, title } = state;
  const { definition, web } = registration;
  const host = useMemo(
    () =>
      createPanelHost({
        instanceId: id,
        size: { ...size, compact: size.width < (definition.size?.compactBelow ?? 0) },
        visible: true,
        inert: false,
        headingLevel,
        domId,
        context: { session: { selected: context.session }, folder: context.folder },
        state: store,
        setStatus,
        navigate: {
          toSession: (sessionId) => {
            void navigate(`/sessions/${encodeURIComponent(sessionId)}`);
          },
          toPage: (page) => {
            void navigate(pathOf(page));
          },
        },
        registerHandle,
        announce: (text) => {
          announce(text);
        },
        log: (code) => {
          // eslint-disable-next-line no-console -- the host's log takes a code only, never content; the console is where it goes
          console.warn(`panel ${id}: ${code}`);
        },
      }),
    [
      id,
      size,
      definition,
      headingLevel,
      domId,
      context.session,
      context.folder,
      store,
      setStatus,
      navigate,
      registerHandle,
      announce,
    ],
  );
  return (
    <PanelHostContext value={host}>
      <InstanceFrame chrome={web.chrome} title={title} headingLevel={headingLevel} status={status}>
        <InstanceBoundary instanceId={id} ledger={ledger}>
          <Suspense fallback={<Skeleton rows={3} variant="list" label={t('loading')} />}>
            {createElement(chunkOf(registration), { instanceId: id, config, host })}
            <Loaded id={id} />
          </Suspense>
        </InstanceBoundary>
      </InstanceFrame>
    </PanelHostContext>
  );
}

function RefusedCard({ verdict }: { verdict: 'terminal_cap' | 'duplicate_session' }) {
  const t = useScopedT(messages);
  return (
    <EmptyState headingLevel={2} icon="terminal" title={t('refused.title')} announce={false}>
      <p>{verdict === 'terminal_cap' ? t('refused.cap', { max: MAX_VISIBLE_TERMINALS }) : t('refused.duplicate')}</p>
    </EmptyState>
  );
}

export function HostedPanel(props: HostedPanelProps) {
  const { state, verdict } = props;
  const box = useRef<HTMLDivElement>(null);
  const size = useBoxSize(box);
  let content;
  if (state.kind !== 'ready') content = <PlaceholderCard state={state} />;
  else if (verdict === 'inert') content = <InertFrame title={state.title} />;
  else if (verdict === 'terminal_cap' || verdict === 'duplicate_session') content = <RefusedCard verdict={verdict} />;
  else content = <LivePanel {...props} state={state} size={size} />;
  const type = state.kind === 'ready' ? state.registration.type : state.use;
  return (
    <div ref={box} className="lhost-host" data-panel-type={type} {...{ [HOST_ATTR]: state.id }}>
      {content}
    </div>
  );
}
