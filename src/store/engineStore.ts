import { create } from 'zustand';

import type { EngineConnection, EngineEvent, EngineSnapshot } from '../protocol/engine';

interface EngineStore {
  connection: EngineConnection;
  connectionMessage: string;
  snapshot: EngineSnapshot | null;
  applyEvent: (event: EngineEvent) => void;
  reset: () => void;
}

const initialState = {
  connection: 'connecting' as const,
  connectionMessage: 'Starting engine connection',
  snapshot: null,
};

export const useEngineStore = create<EngineStore>((set) => ({
  ...initialState,
  applyEvent: (event) => {
    if (event.type === 'connection') {
      set({
        connection: event.status,
        connectionMessage: event.message,
      });
      return;
    }

    set({
      connection: 'connected',
      connectionMessage: 'Native engine telemetry is live',
      snapshot: event.snapshot,
    });
  },
  reset: () => {
    set(initialState);
  },
}));
