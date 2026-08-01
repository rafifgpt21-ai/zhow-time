import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ContextMenu } from './ContextMenu';

describe('ContextMenu', () => {
  it('renders nothing when the target has no executable action', () => {
    const { container } = render(
      <ContextMenu
        menu={{
          x: 10,
          y: 10,
          label: 'Empty area',
          items: [{ id: 'none', label: 'Unavailable', disabled: true, onSelect: vi.fn() }],
        }}
        onClose={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('focuses executable actions, supports arrow navigation, and closes after selection', async () => {
    const user = userEvent.setup();
    const first = vi.fn();
    const second = vi.fn();
    const close = vi.fn();
    render(
      <ContextMenu
        menu={{
          x: 10,
          y: 10,
          label: 'Clip actions',
          items: [
            { id: 'first', label: 'Set cursor', onSelect: first },
            { id: 'disabled', label: 'Split', disabled: true, onSelect: vi.fn() },
            { id: 'second', label: 'Delete', onSelect: second },
          ],
        }}
        onClose={close}
      />,
    );

    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Set cursor' })).toHaveFocus());
    await user.keyboard('{ArrowDown}{Enter}');
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
});
