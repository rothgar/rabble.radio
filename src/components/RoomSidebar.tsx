'use client';

import type { ReactElement } from 'react';
import { RecordingDownload } from '@/components/RecordingDownload';

export interface PublicRecording {
  id: string;
  spaceId: string;
  status: 'starting' | 'available' | 'failed' | 'expired';
  startedAt: string;
  endedAt: string | null;
  expiresAt: string;
  sizeBytes: number | null;
  downloadUrl: string | null;
  contentType: string;
  published?: boolean;
  publishedAt?: string | null;
}

export interface RoomSidebarProps {
  spaceId: string;
  isHost: boolean;
  recording: PublicRecording | null;
}

export function RoomSidebar({ spaceId, isHost, recording }: RoomSidebarProps): ReactElement {
  return (
    <div className="flex flex-col gap-4" data-testid="room-sidebar">
      {/* Title, topics and who-can-join are fixed at creation (CreateSpaceForm)
          and never editable here, on air or not (issue #676). */}

      {/* No "Close station" here: the bottom bar's Leave already ends a
          show that never aired (and says so), the same thing it did. */}

      {isHost && recording ? (
        <RecordingDownload spaceId={spaceId} initial={recording} compact />
      ) : null}
    </div>
  );
}

export default RoomSidebar;
