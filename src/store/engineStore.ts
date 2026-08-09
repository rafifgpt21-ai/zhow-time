import { create } from 'zustand';

import type {
  AudioConfigurationResult,
  AudioControlPanelResult,
  AudioDeviceInventory,
  AudioTestToneResult,
  EngineConnection,
  EngineEvent,
  EngineSnapshot,
  PlaybackCommandResult,
} from '../protocol/engine';
import {
  setFadeIn as setClipFadeIn,
  setFadeOut as setClipFadeOut,
  splitClipAtPlayhead as splitTimelineClip,
  trimClip as trimTimelineClip,
  type TimelineSelection,
} from '../domain/timeline';
import type { ZhowProject } from '../domain/project';

interface EngineStore {
  connection: EngineConnection;
  connectionMessage: string;
  snapshot: EngineSnapshot | null;
  lastCommandResult: PlaybackCommandResult | null;
  audioInventory: AudioDeviceInventory | null;
  audioConfigurationResult: AudioConfigurationResult | null;
  audioTestToneResult: AudioTestToneResult | null;
  audioControlPanelResult: AudioControlPanelResult | null;
  trimClip: (
    project: ZhowProject,
    selection: TimelineSelection,
    edge: 'start' | 'end',
    playheadTick: bigint,
  ) => ZhowProject;
  splitClipAtPlayhead: (
    project: ZhowProject,
    selection: TimelineSelection,
    playheadTick: bigint,
  ) => ZhowProject;
  setFadeIn: (
    project: ZhowProject,
    selection: TimelineSelection,
    fadeInTick: bigint,
  ) => ZhowProject;
  setFadeOut: (
    project: ZhowProject,
    selection: TimelineSelection,
    fadeOutTick: bigint,
  ) => ZhowProject;
  applyEvent: (event: EngineEvent) => void;
  reset: () => void;
}

const initialState = {
  connection: 'connecting' as const,
  connectionMessage: 'Starting engine connection',
  snapshot: null,
  lastCommandResult: null,
  audioInventory: null,
  audioConfigurationResult: null,
  audioTestToneResult: null,
  audioControlPanelResult: null,
  trimClip: trimTimelineClip,
  splitClipAtPlayhead: splitTimelineClip,
  setFadeIn: setClipFadeIn,
  setFadeOut: setClipFadeOut,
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
    if (event.type === 'audioInventory') {
      set({ audioInventory: event.inventory });
      return;
    }
    if (event.type === 'audioConfigurationResult') {
      set({ audioConfigurationResult: event.result });
      return;
    }
    if (event.type === 'audioTestToneResult') {
      set({ audioTestToneResult: event.result });
      return;
    }
    if (event.type === 'audioControlPanelResult') {
      set({ audioControlPanelResult: event.result });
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
