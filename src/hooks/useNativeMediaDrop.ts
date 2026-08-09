import { useEffect, useRef, useState } from 'react';

export interface NativeMediaDrop {
  paths: string[];
  clientX: number;
  clientY: number;
}

export interface NativeMediaDragState {
  active: boolean;
  clientX: number;
  clientY: number;
  label: string;
}

const EMPTY_DRAG: NativeMediaDragState = {
  active: false,
  clientX: 0,
  clientY: 0,
  label: 'Import to Media Pool',
};

export function useNativeMediaDrop(onDrop: (drop: NativeMediaDrop) => void): NativeMediaDragState {
  const [drag, setDrag] = useState<NativeMediaDragState>(EMPTY_DRAG);
  const onDropRef = useRef(onDrop);

  useEffect(() => {
    onDropRef.current = onDrop;
  }, [onDrop]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;
    let unlisten: (() => void) | undefined;

    void Promise.all([import('@tauri-apps/api/webview'), import('@tauri-apps/api/window')]).then(
      async ([{ getCurrentWebview }, { getCurrentWindow }]) => {
        const scaleFactor = await getCurrentWindow().scaleFactor();
        unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          if (!active) return;
          if (event.payload.type === 'leave') {
            setDrag(EMPTY_DRAG);
            return;
          }
          const logical = event.payload.position.toLogical(scaleFactor);
          const target = document
            .elementFromPoint(logical.x, logical.y)
            ?.closest<HTMLElement>('[data-media-drop-zone]');
          const label = target?.dataset.mediaDropLabel ?? 'Import to Media Pool';
          if (event.payload.type === 'drop') {
            setDrag(EMPTY_DRAG);
            onDropRef.current({
              paths: event.payload.paths,
              clientX: logical.x,
              clientY: logical.y,
            });
            return;
          }
          setDrag({ active: true, clientX: logical.x, clientY: logical.y, label });
        });
      },
    );

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return drag;
}
