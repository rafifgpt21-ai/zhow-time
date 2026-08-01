import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { tickAtClientX, useRulerScrub } from './useRulerScrub';

describe('tickAtClientX', () => {
  it('maps client positions into exact bounded ruler ticks', () => {
    const geometry = { left: 25, width: 200 };
    expect(tickAtClientX(-10, geometry, 1000n)).toBe(0n);
    expect(tickAtClientX(125, geometry, 1000n)).toBe(500n);
    expect(tickAtClientX(500, geometry, 1000n)).toBe(1000n);
  });
});

describe('useRulerScrub', () => {
  it('seeks on hold, continuously scrubs, and commits the release position', () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();

    function Harness() {
      const [tick, setTick] = useState(0n);
      const scrub = useRulerScrub({
        durationTick: 1000n,
        onScrub: setTick,
        onScrubStart: onStart,
        onScrubEnd: onEnd,
      });
      return (
        <button type="button" data-scrubbing={scrub.scrubbing} {...scrub.scrubProps}>
          {tick.toString()}
        </button>
      );
    }

    render(<Harness />);
    const ruler = screen.getByRole('button');
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({
      bottom: 30,
      height: 30,
      left: 25,
      right: 225,
      top: 0,
      width: 200,
      x: 25,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(ruler, { button: 0, clientX: 125, pointerId: 7 });
    expect(ruler).toHaveTextContent('500');
    expect(ruler).toHaveAttribute('data-scrubbing', 'true');
    expect(onStart).toHaveBeenCalledOnce();

    fireEvent.pointerMove(ruler, { buttons: 1, clientX: 175, pointerId: 7 });
    expect(ruler).toHaveTextContent('750');

    fireEvent.pointerUp(ruler, { button: 0, clientX: 225, pointerId: 7 });
    expect(ruler).toHaveTextContent('1000');
    expect(ruler).toHaveAttribute('data-scrubbing', 'false');
    expect(onEnd).toHaveBeenCalledWith(1000n, false);
  });
});
