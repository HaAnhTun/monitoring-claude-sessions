// The board of the work items: the filters above, the columns, and the evidence behind each placement (04 4.4.5). The page
// `/tasks` keeps the filters in the address, the panel `caw.tasks` in the state of its instance (ADR 0124).
import { BOARD_STATES, type BoardState, type WorkItem, type WorkItemBoard } from '@mcs/shared';
import { useCallback, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';

import { Button } from '../../components/Button.tsx';
import { Disclosure } from '../../components/Disclosure.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { ErrorState } from '../../components/ErrorState.tsx';
import { FilterBar, type FilterField } from '../../components/FilterBar.tsx';
import { ApiError } from '../../data/api-errors.ts';
import { useWorkItems } from '../../data/hooks/useWorkItems.ts';
import { useT } from '../../i18n/context.ts';
import { ServerText } from '../../i18n/ServerText.tsx';
import { boardDisplay } from '../../lib/lifecycle-display.ts';
import type { TasksUrlState } from '../../lib/url-state.ts';
import { WorkItemColumn } from './WorkItemColumn.tsx';

/** What an author writes in runtime.json to declare a work item (BoardItemSchema); the example title is in the language shown. */
function declareExample(title: string): string {
  const text = (value: string): string => JSON.stringify(value);
  return [
    '{',
    '  "board": {',
    '    "items": [',
    '      {',
    '        "key": ' + text('release') + ',',
    '        "title": ' + text(title) + ',',
    '        "match": { "labels": [' + text('release') + '] }',
    '      }',
    '    ]',
    '  }',
    '}',
  ].join(String.fromCharCode(10));
}

/** Columns that hold items are wide; an empty one shrinks, so six columns fit more often (the board scrolls inside itself). */
const FULL_COLUMN = 'minmax(12rem, 1fr)';
const EMPTY_COLUMN = 'minmax(6rem, 0.3fr)';

function kindOf(error: Error | null): 'load' | 'contract' {
  return error instanceof ApiError && error.info.kind === 'contract' ? 'contract' : 'load';
}

function matches(item: WorkItem, state: TasksUrlState): boolean {
  if (state.state.length > 0 && !state.state.includes(item.state)) return false;
  const q = state.q.toLowerCase();
  return q === '' || [item.title, item.key, item.rule, item.source].some((field) => field.toLowerCase().includes(q));
}

function countActive(state: TasksUrlState): number {
  return (state.q === '' ? 0 : 1) + (state.state.length === 0 ? 0 : 1);
}

function BoardSkeleton({ columns }: { columns: readonly BoardState[] }) {
  const t = useT();
  return (
    <div className="board board--loading" aria-busy="true">
      <span className="sr-only" role="status">
        {t('tasks.loading')}
      </span>
      {columns.map((state) => (
        <div key={state} className="board__col" aria-hidden="true">
          <div className="skeleton__cell board__skeleton-head" />
          <div className="skeleton__row board__skeleton-card" />
          <div className="skeleton__row board__skeleton-card" />
        </div>
      ))}
    </div>
  );
}

function Derivation({ text }: { text: string }) {
  const t = useT();
  const id = useId();
  if (text === '') return null;
  return (
    <Disclosure id={id} label={t('tasks.derivation.toggle')}>
      <p className="board__derivation">
        <ServerText>{text}</ServerText>
      </p>
    </Disclosure>
  );
}

function DeclareHelp({ derivation }: { derivation: string }) {
  const t = useT();
  return (
    <EmptyState title={t('tasks.empty.title')} icon="tasks">
      <div className="board__help">
        <p>{t('tasks.empty.body')}</p>
        <p>{t('tasks.empty.declare', { key: 'board.items' })}</p>
        <pre className="board__example">
          <code>{declareExample(t('tasks.empty.exampleTitle'))}</code>
        </pre>
        <Derivation text={derivation} />
      </div>
    </EmptyState>
  );
}

interface BoardProps {
  board: WorkItemBoard;
  columns: readonly BoardState[];
  filtered: readonly WorkItem[];
  headingLevel: 2 | 3;
}

function Board({ board, columns, filtered, headingLevel }: BoardProps) {
  const t = useT();
  const grouped = useMemo(
    () => columns.map((state) => ({ state, items: filtered.filter((item) => item.state === state) })),
    [columns, filtered],
  );
  const widths = grouped.map((group) => (group.items.length === 0 ? EMPTY_COLUMN : FULL_COLUMN)).join(' ');
  const style: CSSProperties & { '--board-cols': string } = { '--board-cols': widths };
  return (
    <div
      className="board"
      role="group"
      aria-label={t('tasks.board')}
      style={style}
      data-truncated={board.truncated ? 'true' : undefined}
    >
      {grouped.map((group) => (
        <WorkItemColumn key={group.state} state={group.state} items={group.items} headingLevel={headingLevel} />
      ))}
    </div>
  );
}

export interface BoardViewProps {
  state: TasksUrlState;
  onState: (patch: Partial<TasksUrlState>) => void;
  /** The columns shown, in the order of the board. Default: all six. */
  columns?: readonly BoardState[] | undefined;
  /** Keys of the address that were ignored. */
  ignoredKeys?: string[] | undefined;
  /** Starts the ids of the two filters, so two boards on one page keep their labels apart. */
  idPrefix?: string | undefined;
  /** `/` focuses the search box. Only the page takes it: a panel registers no single-character key. */
  searchShortcut?: boolean | undefined;
  /** The level of the column headings: 2 under the page heading, 3 under the title of a panel. */
  headingLevel?: 2 | 3 | undefined;
}

const NO_KEYS: string[] = [];

export function BoardView({
  state,
  onState,
  columns = BOARD_STATES,
  ignoredKeys = NO_KEYS,
  idPrefix = 'tasks',
  searchShortcut = false,
  headingLevel = 2,
}: BoardViewProps) {
  const t = useT();
  const board = useWorkItems();
  const [dismissed, setDismissed] = useState<string[] | null>(null);

  const stateOptions = columns.map((value) => ({
    value,
    label: value === 'stale' ? t('tasks.column.stale') : t(boardDisplay(value).labelKey),
  }));
  const fields: FilterField[] = [
    {
      kind: 'text',
      id: `${idPrefix}-q`,
      label: t('tasks.filter.search'),
      value: state.q,
      placeholder: t('tasks.filter.searchPlaceholder'),
      shortcutSlash: searchShortcut,
      onChange: (q) => {
        onState({ q });
      },
    },
    {
      kind: 'multi',
      id: `${idPrefix}-state`,
      label: t('tasks.filter.state'),
      value: state.state,
      options: stateOptions,
      onChange: (selected) => {
        onState({ state: BOARD_STATES.filter((value): value is BoardState => selected.includes(value)) });
      },
    },
  ];
  const clearAll = useCallback(() => {
    onState({ q: '', state: [] });
  }, [onState]);

  const data = board.data;
  const filtered = useMemo(
    () => (data === undefined ? [] : data.items.filter((item) => columns.includes(item.state) && matches(item, state))),
    [data, columns, state],
  );
  const activeCount = countActive(state);

  let body: ReactNode;
  if (data === undefined) {
    body = board.isError ? (
      <ErrorState
        kind={kindOf(board.error)}
        subjectKey="error.subject.tasks"
        error={board.error}
        onRetry={() => {
          void board.refetch();
        }}
      />
    ) : (
      <BoardSkeleton columns={columns} />
    );
  } else if (data.items.length === 0) {
    body = <DeclareHelp derivation={data.derivation} />;
  } else if (filtered.length === 0 && activeCount > 0) {
    body = (
      <EmptyState title={t('tasks.filtered.title')}>
        <p>{t('tasks.filtered.hint')}</p>
        <Button onClick={clearAll}>{t('tasks.filtered.clear')}</Button>
      </EmptyState>
    );
  } else {
    body = <Board board={data} columns={columns} filtered={filtered} headingLevel={headingLevel} />;
  }

  const refreshFailing = board.isError && data !== undefined;
  return (
    <>
      {data?.items.length === 0 ? null : (
        <FilterBar
          label={t('tasks.filter.label')}
          fields={fields}
          primary={fields}
          ignoredKeys={ignoredKeys.length > 0 && dismissed !== ignoredKeys ? ignoredKeys : []}
          onDismissIgnored={() => {
            setDismissed(ignoredKeys);
          }}
          activeCount={activeCount}
          onClearAll={clearAll}
        />
      )}
      {refreshFailing ? (
        <ErrorState
          kind="refresh"
          size="inline"
          subjectKey="error.subject.tasks"
          error={board.error}
          lastGoodAt={board.dataUpdatedAt}
          onRetry={() => {
            void board.refetch();
          }}
        />
      ) : null}
      {data === undefined || data.items.length === 0 ? null : <Derivation text={data.derivation} />}
      {data?.truncated === true ? <p className="muted">{t('tasks.truncated', { count: data.items.length })}</p> : null}
      {body}
    </>
  );
}
