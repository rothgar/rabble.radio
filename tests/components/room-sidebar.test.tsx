// tests/components/room-sidebar.test.tsx
//
// The host's room sidebar. Show details and "Who can join" are fixed at
// creation and never shown here, on air or not (issue #676). There is no
// "Close station" button either: the bottom bar's Leave already ends a
// show that never aired, and says so.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RoomSidebar } from '@/components/RoomSidebar';

const baseProps = {
  spaceId: 'space-1',
  recording: null,
};

describe('<RoomSidebar />', () => {
  it('has no close-station button, for a host or anyone else', () => {
    const { rerender } = render(<RoomSidebar {...baseProps} isHost />);
    expect(screen.queryByTestId('delete-space')).not.toBeInTheDocument();
    expect(screen.queryByText('Close station')).not.toBeInTheDocument();
    rerender(<RoomSidebar {...baseProps} isHost={false} />);
    expect(screen.queryByTestId('delete-space')).not.toBeInTheDocument();
  });

  it('never shows the host the details or who-can-join cards', () => {
    render(<RoomSidebar {...baseProps} isHost />);
    expect(screen.queryByTestId('show-details-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('show-audience-form')).not.toBeInTheDocument();
  });
});
