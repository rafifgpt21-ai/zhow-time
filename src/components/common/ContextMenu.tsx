import { useEffect, useRef } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
  detail?: string;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  label: string;
  items: ContextMenuItem[];
}

export function ContextMenu({
  menu,
  onClose,
}: {
  menu: ContextMenuState | null;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return undefined;
    const close = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
      );
      if (buttons.length === 0) return;
      event.preventDefault();
      const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const nextIndex =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? buttons.length - 1
            : event.key === 'ArrowUp'
              ? (activeIndex - 1 + buttons.length) % buttons.length
              : (activeIndex + 1) % buttons.length;
      buttons[nextIndex]?.focus();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKeyDown);
    window.requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      first?.focus();
    });
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu, onClose]);

  if (!menu || !menu.items.some((item) => !item.disabled)) return null;
  return (
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      aria-label={menu.label}
      style={{
        left: Math.max(8, Math.min(menu.x, window.innerWidth - 238)),
        top: Math.max(8, Math.min(menu.y, window.innerHeight - 320)),
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <header>{menu.label}</header>
      {menu.items.map((item) => (
        <button
          type="button"
          role="menuitem"
          className={`${item.danger ? 'danger' : ''}${item.separatorBefore ? ' separated' : ''}`}
          disabled={item.disabled}
          key={item.id}
          title={item.detail}
          onClick={() => {
            item.onSelect();
            onClose();
          }}
        >
          <span>{item.label}</span>
          {item.detail && <small>{item.detail}</small>}
        </button>
      ))}
    </div>
  );
}
