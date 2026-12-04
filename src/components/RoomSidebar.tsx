'use client';

import type { ReactElement } from 'react';
import { ShowDetailsForm, type ShowDetails } from '@/components/ShowDetailsForm';
import { ShowAudienceForm } from '@/components/ShowAudienceForm';
import type { ShowInviteEntry } from '@/types';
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
  isLive: boolean;
  title: string;
  tags?: string[];
  onSpaceUpdated?: (details: ShowDetails) => void;
  recording: PublicRecording | null;
  /** Who may join (issue #331) and, for an "invited" show, the allowlist. */
  audience?: string;
  inviteDids?: ShowInviteEntry[];
  /** Restricting who can join is unlocked (a paid plan). */
  hostPaidFeatures?: boolean;
  scheduled?: boolean;
}

export function RoomSidebar({
  spaceId,
  isHost,
  isLive,
  title,
  tags,
  onSpaceUpdated,
  recording,
  audience,
  inviteDids,
  hostPaidFeatures = false,
  scheduled = false,
}: RoomSidebarProps): ReactElement {
  return (
    <div className="flex flex-col gap-4" data-testid="room-sidebar">
      {isHost && !isLive ? (
        <ShowDetailsForm
          key={`${title}|${(tags ?? []).join(',')}`}
          spaceId={spaceId}
          title={title}
          tags={tags}
          onSaved={onSpaceUpdated}
        />
      ) : null}

      {isHost && !isLive ? (
        <ShowAudienceForm
          spaceId={spaceId}
          audience={audience}
          inviteDids={inviteDids}
          locked={!hostPaidFeatures}
          scheduled={scheduled}
        />
      ) : null}

      {/* No "Close station" here: the bottom bar's Leave already ends a
          show that never aired (and says so), the same thing it did. */}

      {isHost && recording ? (
        <RecordingDownload spaceId={spaceId} initial={recording} compact />
      ) : null}
    </div>
  );
}

export default RoomSidebar;
