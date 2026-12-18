// tests/lib/show-labels.test.ts
//
// Verifies which records a show's topic labels are emitted on (issue #1028) and
// how they are retracted (issue #1057): only records in the host's own repo are
// labelled, the host's own DID carries a rollup, and retraction only drops the
// host-DID rollup when no other show of the host still carries the topic.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  emitLabel: vi.fn(async () => true),
  spaceFindUnique: vi.fn(),
  spaceFindMany: vi.fn(),
  recordingFindMany: vi.fn(),
}));

vi.mock('@/lib/labeler', () => ({ emitLabel: m.emitLabel }));
vi.mock('@/lib/db', () => ({
  prisma: {
    space: { findUnique: m.spaceFindUnique, findMany: m.spaceFindMany },
    recording: { findMany: m.recordingFindMany },
  },
}));

import {
  emitShowTopicLabels,
  emitTopicLabelsFor,
  isHostRecordUri,
  retractShowTopicLabels,
  retractRecordingLabels,
} from '@/lib/show-labels';

const HOST = 'did:plc:owner';
const SPACE = 'space1';
const SHOW_URI = `at://${HOST}/radio.rabble.show/${SPACE}`;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('emitShowTopicLabels', () => {
  it('labels the show record and the host DID once per topic, using the slug', async () => {
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music', 'gaming'],
    });

    // Two topics, each on the show record and the host-DID rollup.
    expect(m.emitLabel).toHaveBeenCalledTimes(4);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'gaming');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'gaming');
  });

  it('also labels the calendar event and the recording sidecar when present', async () => {
    const calendarUri = `at://${HOST}/community.lexicon.calendar.event/${SPACE}`;
    const sidecarUri = `at://${HOST}/radio.rabble.show.recording/TID123`;

    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
      calendarEventUri: calendarUri,
      sidecarUri: sidecarUri,
    });

    // Three records in the host's repo plus the host-DID rollup, one topic each.
    expect(m.emitLabel).toHaveBeenCalledTimes(4);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(calendarUri, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(sidecarUri, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music');
  });

  it('emits nothing when the show has no topics', async () => {
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: [],
      calendarEventUri: `at://${HOST}/community.lexicon.calendar.event/${SPACE}`,
    });

    expect(m.emitLabel).not.toHaveBeenCalled();
  });

  it('skips a subject outside the host repo but still labels its own records', async () => {
    const foreign = 'at://did:plc:victim/community.lexicon.calendar.event/other';
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
      calendarEventUri: foreign,
    });

    // Show record + host DID; the foreign subject is skipped.
    expect(m.emitLabel).toHaveBeenCalledTimes(2);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music');
    expect(m.emitLabel).not.toHaveBeenCalledWith(foreign, 'music');
  });

  it('skips a foreign sidecar URI but still labels the show record', async () => {
    const foreignSidecar =
      'at://did:plc:victim/radio.rabble.show.recording/TID123';
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
      sidecarUri: foreignSidecar,
    });

    expect(m.emitLabel).toHaveBeenCalledTimes(2);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music');
    expect(m.emitLabel).not.toHaveBeenCalledWith(foreignSidecar, 'music');
  });

  it('drops slugs that are not real topic slugs and emits nothing when none are valid', async () => {
    // A slug that is not a real topic slug is dropped entirely.
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['not-a-real-topic'],
    });
    expect(m.emitLabel).not.toHaveBeenCalled();

    // A valid slug alongside an invalid one emits only the valid one.
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music', 'not-a-real-topic'],
    });
    expect(m.emitLabel).toHaveBeenCalledTimes(2);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music');
  });
});

describe('emitTopicLabelsFor', () => {
  it('emits one label per topic on a record in the host repo', async () => {
    const src = `at://${HOST}/radio.rabble.show.recording/TID123`;

    await emitTopicLabelsFor(src, ['music', 'gaming'], HOST);

    expect(m.emitLabel).toHaveBeenCalledTimes(2);
    expect(m.emitLabel).toHaveBeenCalledWith(src, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(src, 'gaming');
  });

  it('refuses a subject outside the host repo', async () => {
    const foreign = 'at://did:plc:victim/radio.rabble.show.recording/TID123';

    await emitTopicLabelsFor(foreign, ['music', 'gaming'], HOST);

    expect(m.emitLabel).not.toHaveBeenCalled();
  });

  it('is a no-op for an empty slug list', async () => {
    await emitTopicLabelsFor(`at://${HOST}/radio.rabble.show/${SPACE}`, [], HOST);
    expect(m.emitLabel).not.toHaveBeenCalled();
  });
});

describe('isHostRecordUri', () => {
  it('accepts records in the host repo and rejects everything else', () => {
    expect(isHostRecordUri(`at://${HOST}/radio.rabble.show/x`, HOST)).toBe(true);
    expect(isHostRecordUri('at://did:plc:victim/whatever', HOST)).toBe(false);
    // A DID that merely shares a prefix is a different repo.
    expect(
      isHostRecordUri('at://did:plc:owner2/radio.rabble.show/x', HOST)
    ).toBe(false);
    // A bare DID is never a valid record subject.
    expect(isHostRecordUri(HOST, HOST)).toBe(false);
  });
});

describe('retractShowTopicLabels', () => {
  const CALENDAR_URI = `at://${HOST}/community.lexicon.calendar.event/${SPACE}`;
  const SIDECAR_URI = `at://${HOST}/radio.rabble.show.recording/TID1`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retracts the given slugs from the show record, calendar event, sidecar and host DID', async () => {
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      calendarEventUri: CALENDAR_URI,
    });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: SIDECAR_URI, topics: '["music","gaming"]' },
    ]);
    // No other show carries the topic, so the host DID is retracted too.
    m.spaceFindMany.mockResolvedValue([]);

    await retractShowTopicLabels(HOST, SPACE, ['music', 'gaming']);

    for (const slug of ['music', 'gaming']) {
      expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, slug, true);
      expect(m.emitLabel).toHaveBeenCalledWith(CALENDAR_URI, slug, true);
      expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, slug, true);
      expect(m.emitLabel).toHaveBeenCalledWith(HOST, slug, true);
    }
  });

  it('does not retract the host DID while another show still carries the topic', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: null });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: null, topics: '["music"]' },
    ]);
    // A different public show of the same host still carries "music".
    m.spaceFindMany.mockResolvedValue([
      {
        id: 'other',
        excludedTopics: null,
        recordings: [{ topics: '["music"]' }],
      },
    ]);

    await retractShowTopicLabels(HOST, SPACE, ['music']);

    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).not.toHaveBeenCalledWith(HOST, 'music', true);
  });

  it('retracts the host DID when no other show carries the topic', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: null });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: null, topics: '["music"]' },
    ]);
    // The only other show has excluded "music", so it does not carry it.
    m.spaceFindMany.mockResolvedValue([
      {
        id: 'other',
        excludedTopics: '["music"]',
        recordings: [{ topics: '["music"]' }],
      },
    ]);

    await retractShowTopicLabels(HOST, SPACE, ['music']);

    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
  });

  it('defaults to retracting every topic the show was classified with', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: null });
    // getShowTopicSlugs reads recording.topics through the same mock.
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: null, topics: '["music"]', spaceId: SPACE },
      { pdsRecordUri: null, topics: '["gaming"]', spaceId: SPACE },
    ]);
    m.spaceFindMany.mockResolvedValue([]);

    await retractShowTopicLabels(HOST, SPACE);

    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'gaming', true);
  });

  it('is a no-op when the show has no topics to retract', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: null });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: null, topics: null },
    ]);
    m.spaceFindMany.mockResolvedValue([]);

    await retractShowTopicLabels(HOST, SPACE);

    expect(m.emitLabel).not.toHaveBeenCalled();
  });
});

describe('retractRecordingLabels', () => {
  const CALENDAR_URI = `at://${HOST}/community.lexicon.calendar.event/${SPACE}`;
  const SIDECAR_URI = `at://${HOST}/radio.rabble.show.recording/TID1`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retracts the sidecar, show record, calendar event and host DID when the recording was the only carrier', async () => {
    // No other recording in the space carries the topic.
    m.recordingFindMany.mockResolvedValue([]);
    // No other show of the host carries it either.
    m.spaceFindMany.mockResolvedValue([]);

    await retractRecordingLabels({
      id: 'rec1',
      spaceId: SPACE,
      hostDid: HOST,
      pdsRecordUri: SIDECAR_URI,
      topics: ['music'],
      calendarEventUri: CALENDAR_URI,
    });

    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(CALENDAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
  });

  it('retracts only the sidecar when another recording in the same space still carries the topic', async () => {
    // A sibling recording in the same space still carries "music".
    m.recordingFindMany.mockResolvedValue([{ topics: '["music"]' }]);

    await retractRecordingLabels({
      id: 'rec1',
      spaceId: SPACE,
      hostDid: HOST,
      pdsRecordUri: SIDECAR_URI,
      topics: ['music'],
      calendarEventUri: null,
    });

    // The recording's own sidecar is always retracted...
    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
    // ...but the show record and the host-DID rollup stay up.
    expect(m.emitLabel).not.toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).not.toHaveBeenCalledWith(HOST, 'music', true);
  });

  it('retracts the show record but keeps the host DID when another show of the host carries the topic', async () => {
    // No other recording in this space carries the topic...
    m.recordingFindMany.mockResolvedValue([]);
    // ...but another show of the same host does.
    m.spaceFindMany.mockResolvedValue([
      { id: 'other', excludedTopics: null, recordings: [{ topics: '["music"]' }] },
    ]);

    await retractRecordingLabels({
      id: 'rec1',
      spaceId: SPACE,
      hostDid: HOST,
      pdsRecordUri: SIDECAR_URI,
      topics: ['music'],
      calendarEventUri: null,
    });

    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    // The host DID keeps the topic: another show of the host still has it.
    expect(m.emitLabel).not.toHaveBeenCalledWith(HOST, 'music', true);
  });

  it('is a no-op when the recording has no topics', async () => {
    await retractRecordingLabels({
      id: 'rec1',
      spaceId: SPACE,
      hostDid: HOST,
      pdsRecordUri: SIDECAR_URI,
      topics: [],
      calendarEventUri: null,
    });

    expect(m.emitLabel).not.toHaveBeenCalled();
  });

  it('still retracts the calendar event when the show delete won the race and the space row is already gone (issue #1068)', async () => {
    // The show delete removed the space row before this retraction ran, so
    // the calendar-event URI can only come from the caller's pre-delete
    // capture; nothing may be read back from the space row.
    m.spaceFindUnique.mockResolvedValue(null);
    m.recordingFindMany.mockResolvedValue([]);
    m.spaceFindMany.mockResolvedValue([]);

    await retractRecordingLabels({
      id: 'rec1',
      spaceId: SPACE,
      hostDid: HOST,
      pdsRecordUri: SIDECAR_URI,
      topics: ['music'],
      calendarEventUri: CALENDAR_URI,
    });

    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(CALENDAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
    expect(m.spaceFindUnique).not.toHaveBeenCalled();
  });
});
