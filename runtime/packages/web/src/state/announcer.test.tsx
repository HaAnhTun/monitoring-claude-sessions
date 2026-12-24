import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANNOUNCE_DELAY_MS } from '../lib/announce.ts';
import { AnnouncerProvider, useAnnounce } from './announcer.tsx';

function Say({ message }: { message: string }) {
  const announce = useAnnounce();
  return (
    <button
      type="button"
      onClick={() => {
        announce(message);
      }}
    >
      {message}
    </button>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function say(message: string): void {
  act(() => {
    screen.getByRole('button', { name: message }).click();
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
  });
}

describe('AnnouncerProvider', () => {
  it('keeps one live region when providers are nested, and every level speaks into it', () => {
    render(
      <AnnouncerProvider>
        <Say message="FIXTURE outer" />
        <AnnouncerProvider>
          <Say message="FIXTURE inner" />
        </AnnouncerProvider>
      </AnnouncerProvider>,
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    say('FIXTURE inner');
    expect(screen.getByRole('status')).toHaveTextContent('FIXTURE inner');
    say('FIXTURE outer');
    expect(screen.getByRole('status')).toHaveTextContent('FIXTURE outer');
  });
});
