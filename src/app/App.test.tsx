import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { formatTick, PROJECT_TICKS_PER_SECOND } from '../protocol/engine';
import { useEngineStore } from '../store/engineStore';
import { App } from './App';

describe('App', () => {
  beforeEach(() => {
    localStorage.clear();
    useEngineStore.getState().reset();
    delete window.__TAURI_INTERNALS__;
  });

  it('shows the dense launcher and opens a new browser project', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByText('Project Launcher')).toBeVisible();
    expect(screen.getByRole('table', { name: 'Recent projects' })).toBeVisible();
    expect(await screen.findByText('4 devices ready')).toBeVisible();

    await user.click(screen.getByRole('button', { name: /New Project/ }));
    expect(screen.getByText('Project settings')).toBeVisible();

    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Opening Night');
    await user.click(screen.getByRole('button', { name: 'Create Project' }));

    expect(await screen.findByText('No events in this project')).toBeVisible();
    expect(screen.getAllByText('Opening Night').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: 'Create Demo Show' }));
    expect((await screen.findAllByText('House Open')).length).toBeGreaterThan(0);
    expect(screen.queryByText('DMX safety boundary')).not.toBeInTheDocument();

    await user.keyboard('{Control>}2{/Control}');
    expect(await screen.findByText('CLIP INSPECTOR')).toBeVisible();
    const audioRoute = screen.getByLabelText('House Open audio output bus');
    await user.selectOptions(audioRoute, '3,4');
    expect(audioRoute).toHaveValue('3,4');
    expect(screen.queryByLabelText('Timeline follow mode')).not.toBeInTheDocument();
    expect(localStorage.getItem('zhowtime.workspace.v1')).toBe('timeline');

    await user.click(screen.getByRole('button', { name: /ASSETS/ }));
    const mediaPool = await screen.findByRole('region', { name: 'Media Pool' });
    expect(within(mediaPool).getByText('House Ambience.wav')).toBeVisible();
    expect(within(mediaPool).getByText('Stage Look.mov')).toBeVisible();

    await user.click(screen.getByRole('button', { name: /PLAYBACK/ }));
    expect(await screen.findByLabelText('House Open audio mixer output')).toHaveValue('3,4');

    const go = screen.getByRole('button', { name: 'GO' });
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    expect(await screen.findByRole('img', { name: 'Live event' })).toBeVisible();
  });
});

describe('formatTick', () => {
  it('formats exact project ticks without floating point drift', () => {
    const tick = PROJECT_TICKS_PER_SECOND * 3661n + PROJECT_TICKS_PER_SECOND / 2n;
    expect(formatTick(tick.toString())).toBe('01:01:01.500');
  });
});
