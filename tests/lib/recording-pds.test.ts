// tests/lib/recording-pds.test.ts
//
// Verifies the PDS-copy orchestration (issue #924): the blob-size gate, the
// success path (both records written under one TID, URIs + CID stored on the
// row), the audience re-check, and the record builders.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const agent = {
    com: {
      atproto: {
        server: { describeServer: vi.fn() },
        repo: {
          uploadBlob: vi.fn(),
          createRecord: vi.fn(),
          getRecord: vi.fn(),
          putRecord: vi.fn(),
        },
      },
    },
  };
  return {
    describeServer: agent.com.atproto.server.describeServer,
    uploadBlob: agent.com.atproto.repo.uploadBlob,
    createRecord: agent.com.atproto.repo.createRecord,
    getRecord: agent.com.atproto.repo.getRecord,
    putRecord: agent.com.atproto.repo.putRecord,
    agent,
    agentForDid: vi.fn(async () => agent),
    getStorageClient: vi.fn(),
    getSpaceById: vi.fn(),
    showSavesToPds: vi.fn(),
    listAcceptedCoHosts: vi.fn(async () => []),
    recordingUpdate: vi.fn(async () => ({ count: 1 })),
    emitTopicLabelsFor: vi.fn(async () => undefined),
    retractStaleTopicLabels: vi.fn(async () => undefined),
    retractRecordingLabels: vi.fn(async () => undefined),
    getRecordingById: vi.fn(),
  };
});

vi.mock('@/lib/atproto', () => ({ agentForDid: m.agentForDid }));
vi.mock('@/lib/storage', () => ({ getStorageClient: m.getStorageClient }));
vi.mock('@/lib/spaces', () => ({
  getSpaceById: m.getSpaceById,
  defaultPublicOrigin: () => 'https://rabble.rodeo',
  showSavesToPds: m.showSavesToPds,
}));
vi.mock('@/lib/cohosts', () => ({ listAcceptedCoHosts: m.listAcceptedCoHosts }));
vi.mock('@/lib/show-labels', () => ({
  emitTopicLabelsFor: m.emitTopicLabelsFor,
  retractStaleTopicLabels: m.retractStaleTopicLabels,
  retractRecordingLabels: m.retractRecordingLabels,
}));
vi.mock('@/lib/recording', () => ({
  getRecordingById: m.getRecordingById,
}));
vi.mock('@/lib/db', () => ({
  prisma: { recording: { update: m.recordingUpdate } },
}));

import {
  copyRecordingToPds,
  syncSharedRecordAudioUrl,
  syncSharedRecordTranscripts,
  buildSharedAudioRecord,
  buildRecordingSidecar,
  nextTid,
  recordingAudioUrl,
  SHARED_AUDIO_RECORD_NSID,
  RECORDING_SIDECAR_NSID,
} from '@/lib/recording-pds';
import type { RecordingRow } from '@/lib/recording';

function makeStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.close();
    },
  });
}

function makeRecording(overrides: Partial<RecordingRow> = {}): RecordingRow {
  return {
    id: 'rec1',
    spaceId: 'space1',
    egressId: 'egress1',
    status: 'available',
    startedAt: new Date('2026-01-01T18:00:00.000Z'),
    endedAt: new Date('2026-01-01T19:00:00.000Z'),
    expiresAt: new Date('2026-02-01T00:00:00.000Z'),
    s3Key: 'recordings/test.mp4',
    s3Bucket: 'bucket',
    contentType: 'audio/mp4',
    sizeBytes: 1000,
    downloadUrl: null,
    hostDid: 'did:plc:cohost',
    published: false,
    publishedAt: null,
    pdsUploadStatus: null,
    pdsBlobCid: null,
    pdsSharedRecordUri: null,
    pdsRecordUri: null,
    pdsUploadError: null,
    transcripts: [],
    transcriptError: null,
    transcriptAttempts: 0,
    topics: [],
    createdAt: new Date('2026-01-01T18:00:00.000Z'),
    updatedAt: new Date('2026-01-01T19:00:00.000Z'),
    ...overrides,
  };
}

function makeSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'space1',
    hostId: 'did:plc:owner',
    audience: 'public',
    title: 'My Show',
    host: { did: 'did:plc:owner', handle: 'owner', displayName: 'Owner Name' },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.agentForDid.mockResolvedValue(m.agent);
  m.getStorageClient.mockReturnValue({
    send: vi.fn(async () => ({ Body: makeStream() })),
  });
  m.listAcceptedCoHosts.mockResolvedValue([]);
  m.recordingUpdate.mockResolvedValue({ count: 1 });
  // The sync functions re-validate the stored URI against the show's host, so
  // they need a resolvable space whose hostId matches the URI's repo segment.
  m.getSpaceById.mockResolvedValue(makeSpace());
});

describe('copyRecordingToPds', () => {
  it('uploads, writes both records under one TID, and stores the URIs + CID', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord
      .mockResolvedValueOnce({
        data: { uri: 'at://did:plc:owner/community.lexicon.media.audio.recording/TID1' },
      })
      .mockResolvedValueOnce({
        data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
      });

    await copyRecordingToPds(makeRecording());

    // The blob was streamed to the PDS as audio/mp4.
    expect(m.uploadBlob).toHaveBeenCalledTimes(1);
    const [streamArg, opts] = m.uploadBlob.mock.calls[0];
    expect(streamArg).toBeInstanceOf(ReadableStream);
    expect(opts).toEqual({ encoding: 'audio/mp4' });

    // Both records were written under the same record key.
    expect(m.createRecord).toHaveBeenCalledTimes(2);
    const [sharedCall, sidecarCall] = m.createRecord.mock.calls;
    expect(sharedCall[0].collection).toBe(SHARED_AUDIO_RECORD_NSID);
    expect(sidecarCall[0].collection).toBe(RECORDING_SIDECAR_NSID);
    expect(sidecarCall[0].rkey).toBe(sharedCall[0].rkey);
    expect(sharedCall[0].repo).toBe('did:plc:owner');

    // The sidecar strong-references the shared record; both are built from the
    // record key we chose, not the PDS's reply.
    expect(sidecarCall[0].record.recording).toBe(
      `at://did:plc:owner/community.lexicon.media.audio.recording/${sidecarCall[0].rkey}`
    );

    // The row stores both URIs and the blob CID. Both are built from the
    // record key we chose (not the PDS's reply), so they carry the real TID.
    const tid = sidecarCall[0].rkey;
    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rec1' },
        data: expect.objectContaining({
          pdsUploadStatus: 'success',
          pdsBlobCid: 'bafyCID',
          pdsSharedRecordUri:
            `at://did:plc:owner/community.lexicon.media.audio.recording/${tid}`,
          pdsRecordUri: `at://did:plc:owner/radio.rabble.show.recording/${tid}`,
        }),
      })
    );
  });

  it('emits the sidecar topic labels when the recording has topics', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });
    // The emission labels the row's current topics, read fresh at emit time.
    m.getRecordingById.mockResolvedValue(
      makeRecording({ topics: ['music', 'gaming'] })
    );

    await copyRecordingToPds(makeRecording({ topics: ['music', 'gaming'] }));

    const tid = m.createRecord.mock.calls[1][0].rkey;
    expect(m.emitTopicLabelsFor).toHaveBeenCalledTimes(1);
    expect(m.emitTopicLabelsFor).toHaveBeenCalledWith(
      `at://did:plc:owner/radio.rabble.show.recording/${tid}`,
      ['music', 'gaming'],
      'did:plc:owner'
    );
  });

  it('re-checks the show after emitting and retracts anything that went stale', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });
    m.getRecordingById.mockResolvedValue(
      makeRecording({ topics: ['music', 'gaming'] })
    );

    await copyRecordingToPds(makeRecording({ topics: ['music', 'gaming'] }));

    // After emitting, the just-emitted slugs are re-checked against the show's
    // current state so a restriction/exclusion that landed mid-emit is caught.
    // Only this recording's sidecar was labelled, so it is the only subject.
    const tid = m.createRecord.mock.calls[1][0].rkey;
    expect(m.retractStaleTopicLabels).toHaveBeenCalledTimes(1);
    expect(m.retractStaleTopicLabels).toHaveBeenCalledWith(
      'did:plc:owner',
      'space1',
      ['music', 'gaming'],
      [`at://did:plc:owner/radio.rabble.show.recording/${tid}`]
    );
  });

  it('retracts through the recording-aware path when the recording is deleted mid-emit', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });
    // The row exists when the copy reads it before emitting, but is deleted
    // before the post-emit re-read: the just-emitted sidecar label must be
    // retracted through the recording-aware path.
    m.getRecordingById
      .mockResolvedValueOnce(makeRecording({ topics: ['music', 'gaming'] }))
      .mockResolvedValueOnce(null);

    await copyRecordingToPds(makeRecording({ topics: ['music', 'gaming'] }));

    const tid = m.createRecord.mock.calls[1][0].rkey;
    expect(m.retractRecordingLabels).toHaveBeenCalledTimes(1);
    expect(m.retractRecordingLabels).toHaveBeenCalledWith({
      id: 'rec1',
      spaceId: 'space1',
      hostDid: 'did:plc:owner',
      pdsRecordUri: `at://did:plc:owner/radio.rabble.show.recording/${tid}`,
      topics: ['music', 'gaming'],
      calendarEventUri: null,
    });
  });

  it('ignores a forged sidecar URI returned by the PDS', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    // The PDS lies about where the sidecar lives.
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:victim/radio.rabble.show.recording/EVIL' },
    });
    m.getRecordingById.mockResolvedValue(makeRecording({ topics: ['music'] }));

    await copyRecordingToPds(makeRecording({ topics: ['music'] }));

    const tid = m.createRecord.mock.calls[1][0].rkey;
    const expected = `at://did:plc:owner/radio.rabble.show.recording/${tid}`;

    // The label is minted on the URI we built, never the PDS's reply.
    expect(m.emitTopicLabelsFor).toHaveBeenCalledWith(
      expected,
      ['music'],
      'did:plc:owner'
    );
    // And the stored record URI is ours, not the forged one.
    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pdsRecordUri: expected }),
      })
    );
  });

  it('emits no sidecar labels when the recording has no topics yet', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });
    // The fresh re-read finds the row but with no topics classified yet.
    m.getRecordingById.mockResolvedValue(makeRecording());

    await copyRecordingToPds(makeRecording());

    expect(m.emitTopicLabelsFor).not.toHaveBeenCalled();
  });

  it('does not emit labels for topics the host excluded', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(
      makeSpace({ excludedTopics: JSON.stringify(['music']) })
    );
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });
    m.getRecordingById.mockResolvedValue(
      makeRecording({ topics: ['music', 'gaming'] })
    );

    await copyRecordingToPds(makeRecording({ topics: ['music', 'gaming'] }));

    const tid = m.createRecord.mock.calls[1][0].rkey;
    expect(m.emitTopicLabelsFor).toHaveBeenCalledTimes(1);
    expect(m.emitTopicLabelsFor).toHaveBeenCalledWith(
      `at://did:plc:owner/radio.rabble.show.recording/${tid}`,
      ['gaming'],
      'did:plc:owner'
    );
  });

  it('emits no labels when the show is restricted while the copy runs', async () => {
    // Public when first read, restricted by the re-read after the copy: the
    // re-check must stop the labels from being minted.
    m.getSpaceById
      .mockResolvedValueOnce(makeSpace())
      .mockResolvedValueOnce(makeSpace({ audience: 'followers' }));
    m.showSavesToPds.mockReturnValueOnce(true).mockReturnValueOnce(false);
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });

    await copyRecordingToPds(makeRecording({ topics: ['music', 'gaming'] }));

    expect(m.emitTopicLabelsFor).not.toHaveBeenCalled();
  });

  it('emits no labels when the recording is deleted while the copy runs', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({
      data: { uri: 'at://did:plc:owner/radio.rabble.show.recording/TID1' },
    });
    // The host deleted the recording while the copy ran, so the fresh re-read
    // finds no row even though the snapshot we started from had topics.
    m.getRecordingById.mockResolvedValue(null);

    await copyRecordingToPds(makeRecording({ topics: ['music', 'gaming'] }));

    expect(m.emitTopicLabelsFor).not.toHaveBeenCalled();
  });

  it('skips (not fails) when the recording exceeds the PDS blob limit', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1000 } });

    await copyRecordingToPds(makeRecording({ sizeBytes: 2000 }));

    expect(m.uploadBlob).not.toHaveBeenCalled();
    expect(m.createRecord).not.toHaveBeenCalled();
    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pdsUploadStatus: 'skipped' }),
      })
    );
  });

  it('uploads when the recording is within the blob limit', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1000 } });
    m.uploadBlob.mockResolvedValue({
      data: { blob: { ref: { toString: () => 'bafyCID' } } },
    });
    m.createRecord.mockResolvedValue({ data: { uri: 'at://x' } });

    await copyRecordingToPds(makeRecording({ sizeBytes: 500 }));

    expect(m.uploadBlob).toHaveBeenCalledTimes(1);
  });

  it('skips and records the skip when the show audience is restricted', async () => {
    m.showSavesToPds.mockReturnValue(false);
    m.getSpaceById.mockResolvedValue(makeSpace({ audience: 'followers' }));

    await copyRecordingToPds(makeRecording());

    expect(m.uploadBlob).not.toHaveBeenCalled();
    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pdsUploadStatus: 'skipped' }),
      })
    );
  });

  it('does nothing for a recording that already has a successful copy', async () => {
    await copyRecordingToPds(makeRecording({ pdsUploadStatus: 'success' }));

    expect(m.getSpaceById).not.toHaveBeenCalled();
    expect(m.uploadBlob).not.toHaveBeenCalled();
    expect(m.recordingUpdate).not.toHaveBeenCalled();
  });

  it('records a failure when the upload fails', async () => {
    m.showSavesToPds.mockReturnValue(true);
    m.getSpaceById.mockResolvedValue(makeSpace());
    m.describeServer.mockResolvedValue({ data: { blobUploadLimit: 1_000_000_000 } });
    m.uploadBlob.mockRejectedValue(new Error('boom'));

    await copyRecordingToPds(makeRecording());

    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pdsUploadStatus: 'failed' }),
      })
    );
  });
});

describe('syncSharedRecordAudioUrl', () => {
  it('adds audioUrl on publish', async () => {
    m.agentForDid.mockResolvedValue(m.agent);
    m.getRecord.mockResolvedValue({
      data: { value: { $type: SHARED_AUDIO_RECORD_NSID, title: 'My Show' } },
    });

    await syncSharedRecordAudioUrl(
      makeRecording({
        pdsSharedRecordUri:
          'at://did:plc:owner/community.lexicon.media.audio.recording/TID1',
      }),
      true
    );

    expect(m.agentForDid).toHaveBeenCalledWith('did:plc:owner');
    expect(m.putRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: 'did:plc:owner',
        record: expect.objectContaining({
          audioUrl: 'https://rabble.rodeo/api/recordings/rec1/audio?src=pds',
        }),
      })
    );
  });

  it('removes audioUrl on unpublish', async () => {
    m.agentForDid.mockResolvedValue(m.agent);
    m.getRecord.mockResolvedValue({
      data: {
        value: {
          $type: SHARED_AUDIO_RECORD_NSID,
          title: 'My Show',
          audioUrl: 'https://rabble.rodeo/api/recordings/rec1/audio?src=pds',
        },
      },
    });

    await syncSharedRecordAudioUrl(
      makeRecording({
        pdsSharedRecordUri:
          'at://did:plc:owner/community.lexicon.media.audio.recording/TID1',
      }),
      false
    );

    const putCall = m.putRecord.mock.calls[0][0];
    expect(putCall.record).not.toHaveProperty('audioUrl');
  });

  it('is a no-op when there is no shared record yet', async () => {
    await syncSharedRecordAudioUrl(makeRecording({ pdsSharedRecordUri: null }), true);
    expect(m.agentForDid).not.toHaveBeenCalled();
  });

  it('is a no-op when the stored URI names a repo other than the host', async () => {
    await syncSharedRecordAudioUrl(
      makeRecording({
        pdsSharedRecordUri:
          'at://did:plc:attacker/community.lexicon.media.audio.recording/TID1',
      }),
      true
    );

    expect(m.agentForDid).not.toHaveBeenCalled();
    expect(m.putRecord).not.toHaveBeenCalled();
  });

  it('is a no-op when the stored URI names a foreign collection', async () => {
    await syncSharedRecordAudioUrl(
      makeRecording({
        pdsSharedRecordUri: 'at://did:plc:owner/some.other.collection/TID1',
      }),
      true
    );

    expect(m.agentForDid).not.toHaveBeenCalled();
    expect(m.putRecord).not.toHaveBeenCalled();
  });
});

describe('syncSharedRecordTranscripts', () => {
  const TID = 'at://did:plc:owner/community.lexicon.media.audio.recording/TID1';
  const jsonEntry = {
    lang: 'en',
    uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
    mimeType: 'application/json',
  };
  const vttEntry = {
    lang: 'en',
    uri: 'https://rabble.rodeo/api/recordings/rec1/transcript?format=vtt',
    mimeType: 'text/vtt',
  };

  it('adds the entries to a record that has none yet', async () => {
    m.agentForDid.mockResolvedValue(m.agent);
    m.getRecord.mockResolvedValue({
      data: { value: { $type: SHARED_AUDIO_RECORD_NSID, title: 'My Show' } },
    });

    await syncSharedRecordTranscripts(
      makeRecording({ pdsSharedRecordUri: TID }),
      [jsonEntry, vttEntry]
    );

    expect(m.putRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: 'did:plc:owner',
        record: expect.objectContaining({ transcripts: [jsonEntry, vttEntry] }),
      })
    );
  });

  it('appends a new entry without duplicating an existing one', async () => {
    m.agentForDid.mockResolvedValue(m.agent);
    m.getRecord.mockResolvedValue({
      data: {
        value: {
          $type: SHARED_AUDIO_RECORD_NSID,
          title: 'My Show',
          transcripts: [jsonEntry],
        },
      },
    });

    await syncSharedRecordTranscripts(
      makeRecording({ pdsSharedRecordUri: TID }),
      [jsonEntry, vttEntry]
    );

    const putCall = m.putRecord.mock.calls[0][0];
    expect(putCall.record.transcripts).toHaveLength(2);
    expect(putCall.record.transcripts[1]).toEqual(vttEntry);
  });

  it('is a no-op when there is no shared record yet', async () => {
    await syncSharedRecordTranscripts(
      makeRecording({ pdsSharedRecordUri: null }),
      [jsonEntry]
    );
    expect(m.agentForDid).not.toHaveBeenCalled();
  });

  it('is a no-op when the stored URI names a repo other than the host', async () => {
    await syncSharedRecordTranscripts(
      makeRecording({
        pdsSharedRecordUri:
          'at://did:plc:attacker/community.lexicon.media.audio.recording/TID1',
      }),
      [jsonEntry]
    );

    expect(m.agentForDid).not.toHaveBeenCalled();
    expect(m.putRecord).not.toHaveBeenCalled();
  });

  it('is a no-op when the stored URI names a foreign collection', async () => {
    await syncSharedRecordTranscripts(
      makeRecording({
        pdsSharedRecordUri: 'at://did:plc:owner/some.other.collection/TID1',
      }),
      [jsonEntry]
    );

    expect(m.agentForDid).not.toHaveBeenCalled();
    expect(m.putRecord).not.toHaveBeenCalled();
  });
});

describe('record builders', () => {
  it('buildSharedAudioRecord builds the shared record', () => {
    const record = buildSharedAudioRecord({
      title: 'My Show',
      audioCid: 'CID123',
      durationSeconds: 3600,
      contributors: [{ displayName: 'Host', did: 'did:plc:h', role: 'host' }],
      recordedAt: '2026-01-01T18:00:00.000Z',
      createdAt: '2026-01-01T19:00:00.000Z',
    });
    expect(record).toEqual({
      $type: 'community.lexicon.media.audio.recording',
      title: 'My Show',
      audio: { $link: 'CID123' },
      recordedAt: '2026-01-01T18:00:00.000Z',
      createdAt: '2026-01-01T19:00:00.000Z',
      durationSeconds: 3600,
      contributors: [{ displayName: 'Host', did: 'did:plc:h', role: 'host' }],
    });
  });

  it('buildSharedAudioRecord omits optional fields when absent', () => {
    const record = buildSharedAudioRecord({
      title: 'My Show',
      audioCid: 'CID123',
      contributors: [],
      recordedAt: '2026-01-01T18:00:00.000Z',
      createdAt: '2026-01-01T19:00:00.000Z',
    });
    expect(record).not.toHaveProperty('audioUrl');
    expect(record).not.toHaveProperty('durationSeconds');
    expect(record).not.toHaveProperty('publishedAt');
    expect(record).not.toHaveProperty('contributors');
    expect(record).not.toHaveProperty('transcripts');
  });

  it('buildSharedAudioRecord includes transcripts when present', () => {
    const record = buildSharedAudioRecord({
      title: 'My Show',
      audioCid: 'CID123',
      transcripts: [
        {
          lang: 'en',
          uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
          mimeType: 'application/json',
        },
      ],
      contributors: [],
      recordedAt: '2026-01-01T18:00:00.000Z',
      createdAt: '2026-01-01T19:00:00.000Z',
    });
    expect(record.transcripts).toEqual([
      {
        lang: 'en',
        uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
        mimeType: 'application/json',
      },
    ]);
  });

  it('buildRecordingSidecar builds the sidecar', () => {
    const record = buildRecordingSidecar({
      recordingUri: 'at://did:plc:o/community.lexicon.media.audio.recording/TID',
      spaceId: 'space1',
      createdAt: '2026-01-01T19:00:00.000Z',
    });
    expect(record).toEqual({
      $type: 'radio.rabble.show.recording',
      recording: 'at://did:plc:o/community.lexicon.media.audio.recording/TID',
      spaceId: 'space1',
      createdAt: '2026-01-01T19:00:00.000Z',
    });
  });
});

describe('nextTid', () => {
  it('produces a 13-character TID from the s32 alphabet', () => {
    const tid = nextTid();
    expect(tid).toHaveLength(13);
    expect(tid).toMatch(/^[2-9a-z]+$/);
  });

  it('produces unique TIDs across many calls', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(nextTid());
    expect(seen.size).toBe(1000);
  });
});

describe('recordingAudioUrl', () => {
  it('builds the stable stream URL', () => {
    expect(recordingAudioUrl('abc123')).toBe(
      'https://rabble.rodeo/api/recordings/abc123/audio?src=pds'
    );
  });
});
