// tests/components/room-sidebar.test.tsx
//
// The host's pre-air sidebar: show details and "Who can join". There is no
// "Close station" button any more: the bottom bar's Leave already ends a
// show that never aired, and says so.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RoomSidebar } from '@/components/RoomSidebar';

const baseProps = {
  spaceId: 'space-1',
  title: 'Show',
  recording: null,
};

describe('<RoomSidebar />', () => {
  it('has no close-station button, for a host or anyone else', () => {
    const { rerender } = render(<RoomSidebar {...baseProps} isHost isLive={false} />);
    expect(screen.queryByTestId('delete-space')).not.toBeInTheDocument();
    expect(screen.queryByText('Close station')).not.toBeInTheDocument();
    rerender(<RoomSidebar {...baseProps} isHost={false} isLive={false} />);
    expect(screen.queryByTestId('delete-space')).not.toBeInTheDocument();
  });

  it('shows the host the details and who-can-join cards before going on air', () => {
    render(<RoomSidebar {...baseProps} isHost isLive={false} />);
    expect(screen.getByTestId('show-details-form')).toBeInTheDocument();
    expect(screen.getByTestId('show-audience-form')).toBeInTheDocument();
  });

  it('locks the restricted audiences without a paid plan', () => {
    const { rerender } = render(<RoomSidebar {...baseProps} isHost isLive={false} />);
    expect(screen.getByTestId('audience-option-followers')).toHaveAttribute('aria-disabled', 'true');
    rerender(<RoomSidebar {...baseProps} isHost isLive={false} hostPaidFeatures />);
    expect(screen.getByTestId('audience-option-followers')).not.toHaveAttribute('aria-disabled');
  });
});
