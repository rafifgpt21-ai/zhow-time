import { useEffect, useRef } from 'react';

export interface TransportKeyboardOptions {
  enabled?: boolean;
  onTogglePlay: () => void;
  onShuttle: (direction: -1 | 1, speed: 1 | 2 | 4 | 8) => void;
  onPause: () => void;
  onSetCueIn: () => void;
  onSetCueOut: () => void;
  onStepFrame: (direction: -1 | 1) => void;
  onJumpCut: (direction: -1 | 1) => void;
  onSplit: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
}

export function useTransportKeyboard({ enabled = true, ...options }: TransportKeyboardOptions) {
  const shuttle = useRef<{ direction: -1 | 1; speed: 1 | 2 | 4 | 8 }>({
    direction: 1,
    speed: 1,
  });

  useEffect(() => {
    if (!enabled) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) options.onRedo?.();
        else options.onUndo?.();
      } else if ((event.metaKey || event.ctrlKey) && key === 'y') {
        event.preventDefault();
        options.onRedo?.();
      } else if (key === ' ' || event.code === 'Space') {
        event.preventDefault();
        options.onTogglePlay();
      } else if (key === 'j') {
        event.preventDefault();
        const speed =
          shuttle.current.direction === -1 ? nextShuttleSpeed(shuttle.current.speed) : 1;
        shuttle.current = { direction: -1, speed };
        options.onShuttle(-1, speed);
      } else if (key === 'k') {
        event.preventDefault();
        shuttle.current = { direction: 1, speed: 1 };
        options.onPause();
      } else if (key === 'l') {
        event.preventDefault();
        const speed = shuttle.current.direction === 1 ? nextShuttleSpeed(shuttle.current.speed) : 1;
        shuttle.current = { direction: 1, speed };
        options.onShuttle(1, speed);
      } else if (key === 'i') {
        event.preventDefault();
        options.onSetCueIn();
      } else if (key === 'o') {
        event.preventDefault();
        options.onSetCueOut();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        options[event.shiftKey ? 'onJumpCut' : 'onStepFrame'](-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        options[event.shiftKey ? 'onJumpCut' : 'onStepFrame'](1);
      } else if ((event.metaKey || event.ctrlKey) && key === 'b') {
        event.preventDefault();
        options.onSplit();
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey && key === 's') {
        event.preventDefault();
        options.onSplit();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, options]);
}

function nextShuttleSpeed(speed: 1 | 2 | 4 | 8): 1 | 2 | 4 | 8 {
  return speed === 8 ? 8 : ((speed * 2) as 1 | 2 | 4 | 8);
}
