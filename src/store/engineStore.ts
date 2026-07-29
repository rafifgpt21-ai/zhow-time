import { create } from 'zustand';

import type {
  EngineConnection,
  EngineEvent,
  EngineSnapshot,
  PlaybackCommandResult,
} from '../protocol/engine';

interface EngineStore {
  connection: EngineConnection;
  connectionMessage: string;
  snapshot: EngineSnapshot | null;
  lastCommandResult: PlaybackCommandResult | null;
  applyEvent: (event: EngineEvent) => void;
  reset: () => void;
}

const initialState = {
  connection: 'connecting' as const,
  connectionMessage: 'Starting engine connection',
  snapshot: null,
  lastCommandResult: null,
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

    if (event.type === 'commandResult') {
      set({ lastCommandResult: event.result });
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
