// tests/lib/show-labels.test.ts
//
// Verifies which records a show's topic labels are emitted on (issue #1028) and
// how they are retracted (issue #1057): only records in the host's own repo are
// labelled, the host's own DID carries a rollup, and retraction only drops the
// host-DID rollup when no other show of the host still carries the topic.
//
// It also covers the retraction-tracking added in issue #1067: a retraction is
// only issued for a label that is actually outstanding, a retraction the
// labeler rejects or times out on is retried (and left pending for the next
// operation), and a repeated retraction never re-issues a negation for a label
// that is not currently outstanding.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  // In-memory stand-in for the LabelEmission table, keyed by subject\u0000value.
  // Each row carries an id (as in the database) and an updatedAt so a
  // retraction can tell a row it read apart from one that was re-marked
  // outstanding in the meantime.
  const store = new Map<
    string,
    {
      outstanding: boolean;
      pendingRetraction: boolean;
      updatedAt: Date;
      markGen?: number;
      id?: string;
    }
  >();
  const keyOf = (subject: string, value: string) => `${subject}\u0000${value}`;
  let rowSeq = 0;
  return {
    emitLabel: vi.fn(
      async (
        _src: string,
        _val: string,
        _neg = false
      ): Promise<'accepted' | 'rejected' | 'not_created' | 'unknown'> => 'accepted'
    ),
    isLabelerConfigured: vi.fn(() => true),
    spaceFindUnique: vi.fn(),
    spaceFindMany: vi.fn(),
    recordingFindMany: vi.fn(),
    queryRaw: vi.fn(),
    labelEmissionFindMany: vi.fn(),
    store,
    keyOf,
    nextRowId: () => `row-${++rowSeq}`,
  };
});

vi.mock('@/lib/labeler', () => ({
  emitLabel: m.emitLabel,
  isLabelerConfigured: m.isLabelerConfigured,
}));
type LabelEmissionState = {
  outstanding: boolean;
  pendingRetraction: boolean;
  markGen?: number;
  id?: string;
};
type SubjectValueWhere = { subject_value: { subject: string; value: string } };

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: m.queryRaw,
    space: { findUnique: m.spaceFindUnique, findMany: m.spaceFindMany },
    recording: { findMany: m.recordingFindMany },
    labelEmission: {
      findMany: m.labelEmissionFindMany,
      findUnique: vi.fn(
        async (args: { where: SubjectValueWhere }): Promise<LabelEmissionState | null> => {
          const k = m.keyOf(args.where.subject_value.subject, args.where.subject_value.value);
          const row = m.store.get(k);
          if (!row) return null;
          // Rows always have an id in the database; give directly-seeded rows
          // one on first read.
          if (row.id === undefined) row.id = m.nextRowId();
          return { ...row, markGen: row.markGen ?? 0 };
        }
      ),
      upsert: vi.fn(
        async (args: {
          where: SubjectValueWhere;
          update: LabelEmissionState;
          create: { subject: string; value: string } & LabelEmissionState;
        }) => {
          const k = m.keyOf(args.where.subject_value.subject, args.where.subject_value.value);
          const now = new Date();
          const existing = m.store.get(k);
          if (existing) {
            // @updatedAt: any write bumps the row's updatedAt.
            const { markGen, ...rest } = args.update as LabelEmissionState & {
              markGen?: { increment: number };
            };
            const updated = {
              ...existing,
              ...rest,
              ...(markGen ? { markGen: (existing.markGen ?? 0) + markGen.increment } : {}),
              updatedAt: now,
            };
            m.store.set(k, updated);
            return updated;
          }
          const created = {
            id: m.nextRowId(),
            outstanding: args.create.outstanding,
            pendingRetraction: args.create.pendingRetraction,
            updatedAt: now,
          };
          m.store.set(k, created);
          return created;
        }
      ),
      create: vi.fn(
        async (args: { data: { subject: string; value: string } & LabelEmissionState }) => {
          const k = m.keyOf(args.data.subject, args.data.value);
          if (m.store.has(k)) throw new Error('Unique constraint failed');
          const row = {
            id: m.nextRowId(),
            outstanding: args.data.outstanding,
            pendingRetraction: args.data.pendingRetraction,
            updatedAt: new Date(),
          };
          m.store.set(k, row);
          return row;
        }
      ),
      updateMany: vi.fn(
        async (args: {
          where:
            | { subject: string; value: string; updatedAt?: Date; markGen?: number }
            | { id: string; markGen?: number };
          data: Partial<LabelEmissionState> & { updatedAt?: Date };
        }) => {
          const { where, data } = args;
          if ('id' in where) {
            for (const [k, row] of m.store) {
              if (row.id !== where.id) continue;
              if (where.markGen !== undefined && (row.markGen ?? 0) !== where.markGen) {
                return { count: 0 };
              }
              m.store.set(k, { ...row, ...data, updatedAt: data.updatedAt ?? new Date() });
              return { count: 1 };
            }
            return { count: 0 };
          }
          const k = m.keyOf(where.subject, where.value);
          const row = m.store.get(k);
          if (
            !row ||
            (where.updatedAt !== undefined &&
              row.updatedAt.getTime() !== where.updatedAt.getTime()) ||
            (where.markGen !== undefined && (row.markGen ?? 0) !== where.markGen)
          ) {
            return { count: 0 };
          }
          m.store.set(k, { ...row, ...data, updatedAt: data.updatedAt ?? new Date() });
          return { count: 1 };
        }
      ),
      deleteMany: vi.fn(
        async (args: {
          where: { subject: string; value: string; updatedAt?: Date };
        }) => {
          const k = m.keyOf(args.where.subject, args.where.value);
          const row = m.store.get(k);
          if (!row) return { count: 0 };
          // Mirror the guarded delete: only remove a row the caller still owns.
          if (
            args.where.updatedAt !== undefined &&
            row.updatedAt.getTime() !== args.where.updatedAt.getTime()
          ) {
            return { count: 0 };
          }
          m.store.delete(k);
          return { count: 1 };
        }
      ),
    },
  },
}));

import {
  applyShowRetractions,
  emitShowTopicLabels,
  emitTopicLabelsFor,
  isHostRecordUri,
  retractLabel,
  retractShowTopicLabels,
  retractRecordingLabels,
  retractStaleTopicLabels,
  retryPendingRetractions,
  deleteShowRecordingsAndCollectRetractions,
  mergeShowRetractions,
} from '@/lib/show-labels';
import { prisma } from '@/lib/db';

const HOST = 'did:plc:owner';
const SPACE = 'space1';
const SHOW_URI = `at://${HOST}/radio.rabble.show/${SPACE}`;
const CALENDAR_URI = `at://${HOST}/community.lexicon.calendar.event/${SPACE}`;
const SIDECAR_URI = `at://${HOST}/radio.rabble.show.recording/TID1`;

// Seed a (subject, value) pair as an outstanding positive label, i.e. the state
// a successful positive emission leaves behind.
function seedOutstanding(subject: string, value: string): void {
  m.store.set(m.keyOf(subject, value), {
    outstanding: true,
    pendingRetraction: false,
    updatedAt: new Date(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.store.clear();
  // clearAllMocks does not drop a value a previous test set with
  // mockResolvedValue; reset these so a stray value cannot leak into the next
  // test and make the reclamation sweep see a space/recording that is not
  // really there.
  m.spaceFindMany.mockReset();
  m.recordingFindMany.mockReset();
  m.emitLabel.mockImplementation(async () => 'accepted');
  m.isLabelerConfigured.mockReturnValue(true);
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

  it('records each accepted label as outstanding', async () => {
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
    });

    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
  });

  it('still tracks the label as outstanding when the outcome is unknown (timeout)', async () => {
    // The labeler timed out: our 5s AbortSignal fired, so we do not know
    // whether it stored the label. The row must stay so the label remains
    // retractable — an untracked positive would be unretractable.
    m.emitLabel.mockImplementation(async () => 'unknown');

    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
    });

    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
  });

  it('keeps the tracking row when the labeler did not create the label', async () => {
    // A 'not_created' result on a *re*-emit can be a transient failure (e.g. the
    // labeler briefly unreachable) while the label is still live from an earlier
    // emit. Clearing the row here would make that live label unretractable, so
    // we keep it and err on the side of tracking. (The cost is a harmless
    // phantom row when a first-time emit genuinely created nothing.)
    m.emitLabel.mockImplementation(async () => 'not_created');

    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
    });

    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
  });

  it('skips the emit entirely when the tracking write fails, so no untracked label is minted', async () => {
    const upsertSpy = vi.spyOn(prisma.labelEmission, 'upsert');
    upsertSpy.mockRejectedValue(new Error('d1 down'));
    try {
      // Must not throw (never-throws contract) and must not mint a label we
      // cannot later retract.
      await expect(
        emitShowTopicLabels({
          hostDid: HOST,
          spaceId: SPACE,
          slugs: ['music'],
        })
      ).resolves.toBeUndefined();
      expect(m.emitLabel).not.toHaveBeenCalled();
    } finally {
      upsertSpy.mockRestore();
    }
  });

  it('re-establishes the tracking row if a concurrent retraction clears it during the emit', async () => {
    // A concurrent retraction (audience change, delete, …) can read the row,
    // issue its negation and delete the row while our emit is still in flight.
    // We must re-establish the row afterwards, or an accepted positive would be
    // left untracked and therefore unretractable.
    m.emitLabel.mockImplementation(async (src, val) => {
      // Simulate a concurrent retraction clearing the row mid-emit.
      m.store.delete(m.keyOf(src, val));
      return 'accepted';
    });

    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
    });

    // The row is back after the emit, so the accepted label stays retractable.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
  });

  it('does nothing when the labeler is not configured', async () => {
    m.isLabelerConfigured.mockReturnValue(false);

    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
    });

    // No labeler means no labels can exist, so nothing is emitted or tracked.
    expect(m.emitLabel).not.toHaveBeenCalled();
    expect(m.store.size).toBe(0);
  });

  it('also labels the calendar event and the recording sidecar when present', async () => {
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: ['music'],
      calendarEventUri: CALENDAR_URI,
      sidecarUri: SIDECAR_URI,
    });

    // Three records in the host's repo plus the host-DID rollup, one topic each.
    expect(m.emitLabel).toHaveBeenCalledTimes(4);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(CALENDAR_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music');
  });

  it('never tracks or emits a calendar event URI the labeler would refuse', async () => {
    const badUris = [
      `at://${HOST}/community.lexicon.calendar.event/x?y`,
      `at://${HOST}/community.lexicon.calendar.event/${'a'.repeat(256)}`,
    ];
    for (const calendarEventUri of badUris) {
      await emitShowTopicLabels({ hostDid: HOST, spaceId: SPACE, slugs: ['music'], calendarEventUri });
      expect(m.emitLabel).not.toHaveBeenCalledWith(calendarEventUri, 'music');
      expect(m.store.has(m.keyOf(calendarEventUri, 'music'))).toBe(false);
    }
  });

  it('emits nothing when the show has no topics', async () => {
    await emitShowTopicLabels({
      hostDid: HOST,
      spaceId: SPACE,
      slugs: [],
      calendarEventUri: CALENDAR_URI,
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
  it('retracts the given slugs from the show record, calendar event, sidecar and host DID', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: CALENDAR_URI });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: SIDECAR_URI, topics: '["music","gaming"]' },
    ]);
    // No other show carries the topic, so the host DID is retracted too.
    m.spaceFindMany.mockResolvedValue([]);

    // The labels must be outstanding before they can be retracted.
    for (const slug of ['music', 'gaming']) {
      seedOutstanding(SHOW_URI, slug);
      seedOutstanding(CALENDAR_URI, slug);
      seedOutstanding(SIDECAR_URI, slug);
      seedOutstanding(HOST, slug);
    }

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
      { id: 'other', excludedTopics: null, recordings: [{ topics: '["music"]' }] },
    ]);
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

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
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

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
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(SHOW_URI, 'gaming');
    seedOutstanding(HOST, 'music');
    seedOutstanding(HOST, 'gaming');

    await retractShowTopicLabels(HOST, SPACE);

    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'gaming', true);
  });

  it('is a no-op when the show has no outstanding labels to retract', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: null });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: null, topics: '["music"]' },
    ]);
    m.spaceFindMany.mockResolvedValue([]);
    // Nothing was ever emitted, so nothing is outstanding.

    await retractShowTopicLabels(HOST, SPACE, ['music']);

    expect(m.emitLabel).not.toHaveBeenCalled();
  });
});

describe('retractRecordingLabels', () => {
  it('retracts the sidecar, show record, calendar event and host DID when the recording was the only carrier', async () => {
    // No other recording in the space carries the topic.
    m.recordingFindMany.mockResolvedValue([]);
    // No other show of the host carries it either.
    m.spaceFindMany.mockResolvedValue([]);
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(CALENDAR_URI, 'music');
    seedOutstanding(HOST, 'music');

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
    seedOutstanding(SIDECAR_URI, 'music');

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
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');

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

  it('is a no-op when the recording has no outstanding labels', async () => {
    await retractRecordingLabels({
      id: 'rec1',
      spaceId: SPACE,
      hostDid: HOST,
      pdsRecordUri: SIDECAR_URI,
      topics: ['music'],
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
    // Retractions only fire for labels that are actually outstanding (#1067),
    // so mark every subject this retraction would touch as outstanding.
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(CALENDAR_URI, 'music');
    seedOutstanding(HOST, 'music');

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

describe('retractLabel (issue #1067)', () => {
  it('retracts an outstanding label', async () => {
    seedOutstanding(SHOW_URI, 'music');

    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(true);

    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    // Fully retracted: the state row is cleared.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('does nothing for a label that was never emitted', async () => {
    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(true);
    expect(m.emitLabel).not.toHaveBeenCalled();
  });

  it('retries a retraction the labeler rejected until it is accepted', async () => {
    seedOutstanding(SHOW_URI, 'music');
    let calls = 0;
    m.emitLabel.mockImplementation(async () => {
      calls += 1;
      return calls >= 2 ? 'accepted' : 'not_created'; // fail first, accept second
    });

    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(true);

    expect(m.emitLabel).toHaveBeenCalledTimes(2);
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('leaves the label pending when the labeler keeps rejecting it', async () => {
    seedOutstanding(SHOW_URI, 'music');
    m.emitLabel.mockImplementation(async () => 'not_created');

    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(false);

    // Retried a few times, then left pending for a later operation to retry.
    expect(m.emitLabel).toHaveBeenCalledTimes(2);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: true,
      })
    );
  });

  it('retries a pending retraction on the next call once the labeler accepts it', async () => {
    seedOutstanding(SHOW_URI, 'music');
    m.emitLabel.mockImplementation(async () => 'not_created');
    await retractLabel(SHOW_URI, 'music'); // fails, left pending
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: true,
      })
    );

    // The labeler recovers; the next operation retries and succeeds.
    m.emitLabel.mockImplementation(async () => 'accepted');
    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('does not re-issue a negation for a label that is no longer outstanding', async () => {
    seedOutstanding(SHOW_URI, 'music');
    await retractLabel(SHOW_URI, 'music'); // retracted, state cleared
    m.emitLabel.mockClear();

    await retractLabel(SHOW_URI, 'music'); // nothing outstanding now

    expect(m.emitLabel).not.toHaveBeenCalled();
  });

  it('issues at most one negation per outstanding label across toggles', async () => {
    // public -> restricted: one outstanding label, one negation.
    seedOutstanding(SHOW_URI, 'music');
    await retractLabel(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledTimes(1);

    // Repeated while nothing is outstanding: no further negations.
    await retractLabel(SHOW_URI, 'music');
    await retractLabel(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledTimes(1);

    // A new outstanding label (re-added) earns exactly one more negation.
    seedOutstanding(SHOW_URI, 'music');
    await retractLabel(SHOW_URI, 'music');
    expect(m.emitLabel).toHaveBeenCalledTimes(2);
  });

  it('keeps a row a concurrent positive re-marks outstanding during the retraction', async () => {
    // The row as retractLabel reads it: an outstanding positive.
    const readAt = new Date('2024-01-01T00:00:00.000Z');
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: false,
      updatedAt: readAt,
    });

    // While the negation is in flight, a concurrent positive re-marks the same
    // row outstanding, bumping its updatedAt past the value retractLabel read.
    let reMarked = false;
    m.emitLabel.mockImplementation(async (_src, _val, neg) => {
      if (neg && !reMarked) {
        reMarked = true;
        m.store.set(m.keyOf(SHOW_URI, 'music'), {
          outstanding: true,
          pendingRetraction: false,
          updatedAt: new Date('2024-01-01T00:00:01.000Z'),
        });
      }
      return 'accepted';
    });

    await retractLabel(SHOW_URI, 'music');

    // The row was re-marked after we read it, so the delete must have skipped
    // it: the (re-emitted) label stays tracked and retractable.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
        updatedAt: new Date('2024-01-01T00:00:01.000Z'),
      })
    );

    // A later retraction can still retract the re-emitted label.
    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });
});

describe('retractLabel when the negation fails', () => {
  it('leaves a row a concurrent positive re-marks outstanding and not pending', async () => {
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: false,
      updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    });
    const reMarkedAt = new Date('2024-01-01T00:00:01.000Z');
    let reMarked = false;
    m.emitLabel.mockImplementation(async (_src, _val, neg) => {
      if (neg && !reMarked) {
        reMarked = true;
        m.store.set(m.keyOf(SHOW_URI, 'music'), {
          outstanding: true,
          pendingRetraction: false,
          updatedAt: reMarkedAt,
          markGen: 1,
        });
      }
      return neg ? 'unknown' : 'accepted';
    });

    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(false);

    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
        updatedAt: reMarkedAt,
        markGen: 1,
      })
    );

    m.emitLabel.mockClear();
    m.emitLabel.mockImplementation(async () => 'accepted');
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: 'music' }]);
    await expect(retryPendingRetractions()).resolves.toBe(0);
    expect(m.emitLabel).not.toHaveBeenCalled();
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
  });

  it('keeps a retraction pending when an emit that started earlier finishes during it', async () => {
    let resolvePositive!: (r: 'accepted') => void;
    m.emitLabel.mockImplementation(async (_src, _val, neg) => {
      if (neg) return 'unknown';
      return new Promise((resolve) => {
        resolvePositive = resolve;
      });
    });

    const emit = emitTopicLabelsFor(SIDECAR_URI, ['music'], HOST);
    await vi.waitFor(() => expect(resolvePositive).toBeDefined());

    const retraction = retractLabel(SIDECAR_URI, 'music');
    await vi.waitFor(() =>
      expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true)
    );
    resolvePositive('accepted');
    await emit;
    await expect(retraction).resolves.toBe(false);

    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: true })
    );

    m.emitLabel.mockImplementation(async () => 'accepted');
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SIDECAR_URI, value: 'music' }]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
  });

  it('keeps tracking a positive the labeler stored after a crossing negation', async () => {
    let resolvePositive!: (r: 'accepted') => void;
    let resolveNegation!: (r: 'accepted') => void;
    m.emitLabel.mockImplementation(async (_src, _val, neg) =>
      new Promise((resolve) => {
        if (neg) resolveNegation = resolve;
        else resolvePositive = resolve;
      })
    );

    const emit = emitTopicLabelsFor(SIDECAR_URI, ['music'], HOST);
    await vi.waitFor(() => expect(resolvePositive).toBeDefined());
    const retraction = retractLabel(SIDECAR_URI, 'music');
    await vi.waitFor(() => expect(resolveNegation).toBeDefined());

    // The labeler stored the negation, then the positive; the positive's
    // answer arrives first.
    resolvePositive('accepted');
    await emit;
    resolveNegation('accepted');
    await retraction;

    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true })
    );
    m.emitLabel.mockReset();
    m.emitLabel.mockImplementation(async () => 'accepted');
    await expect(retractLabel(SIDECAR_URI, 'music')).resolves.toBe(true);
    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
  });

  it('does not recreate a row another retraction deleted meanwhile', async () => {
    seedOutstanding(SHOW_URI, 'music');
    m.emitLabel.mockImplementation(async (_src, _val, neg) => {
      if (neg) m.store.delete(m.keyOf(SHOW_URI, 'music'));
      return 'not_created';
    });

    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(false);

    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('does not mark a recreated row pending when the retraction read the old row', async () => {
    seedOutstanding(SHOW_URI, 'music');
    let negCalls = 0;
    let resolveFirstNegation!: (
      result: 'accepted' | 'rejected' | 'not_created' | 'unknown'
    ) => void;
    m.emitLabel.mockImplementation(async (_src, _val, neg) => {
      if (!neg) return 'accepted';
      negCalls += 1;
      if (negCalls === 1) {
        // The first retraction's negation hangs on the labeler.
        return new Promise<'accepted' | 'rejected' | 'not_created' | 'unknown'>(
          (resolve) => {
            resolveFirstNegation = resolve;
          }
        );
      }
      if (negCalls === 2) return 'accepted'; // the second retraction's negation
      return 'unknown'; // the first retraction's retry fails
    });

    const firstRetraction = retractLabel(SHOW_URI, 'music');
    await vi.waitFor(() =>
      expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true)
    );

    // A second retraction of the same label is accepted and deletes the row.
    await expect(retractLabel(SHOW_URI, 'music')).resolves.toBe(true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();

    // A new positive is emitted, recreating the row.
    await emitTopicLabelsFor(SHOW_URI, ['music'], HOST);

    // The first retraction's negation now fails.
    resolveFirstNegation('unknown');
    await expect(firstRetraction).resolves.toBe(false);

    // The recreated row is a different row from the one the retraction read:
    // it must not be marked pending.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );

    // And the sweep issues no negation for it.
    m.emitLabel.mockClear();
    m.labelEmissionFindMany.mockResolvedValue([]);
    await expect(retryPendingRetractions()).resolves.toBe(0);
    expect(m.emitLabel).not.toHaveBeenCalled();
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
  });
});

describe('retractShowTopicLabels dedup (issue #1067)', () => {
  it('issues at most one negation per outstanding label across repeated calls', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: SPACE, calendarEventUri: null });
    m.recordingFindMany.mockResolvedValue([
      { pdsRecordUri: null, topics: '["music"]' },
    ]);
    m.spaceFindMany.mockResolvedValue([]);
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

    // First restriction retracts the outstanding label.
    await retractShowTopicLabels(HOST, SPACE, ['music']);
    // A repeated restriction (e.g. toggling the audience) must not re-issue a
    // negation for a label that is no longer outstanding.
    await retractShowTopicLabels(HOST, SPACE, ['music']);
    await retractShowTopicLabels(HOST, SPACE, ['music']);

    const negCalls = m.emitLabel.mock.calls.filter((c) => c[2] === true);
    expect(negCalls).toHaveLength(2); // SHOW_URI + HOST, once each
    expect(negCalls).toEqual(
      expect.arrayContaining([
        [SHOW_URI, 'music', true],
        [HOST, 'music', true],
      ])
    );
  });
});

describe('retryPendingRetractions (issue #1077)', () => {
  it('re-drives a pending retraction and clears it once the labeler accepts it', async () => {
    // A retraction left pending by a show delete (issue #1077).
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: true,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: 'music' }]);
    m.emitLabel.mockImplementation(async () => 'accepted');

    await expect(retryPendingRetractions()).resolves.toBe(1);

    // The negation was re-issued and the row cleared once the labeler accepted.
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('leaves the row pending when the labeler is still down', async () => {
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: true,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: 'music' }]);
    m.emitLabel.mockImplementation(async () => 'not_created');

    await expect(retryPendingRetractions()).resolves.toBe(1);

    // A negation was attempted, but the row stays pending for the next tick.
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: true,
      })
    );
  });

  it('does not retract a row a newer positive has since superseded', async () => {
    // The row was pending when the sweep selected it, but a fresh positive was
    // emitted since (flipping pendingRetraction back to false). Retrying it now
    // would retract the new positive, so it must be left alone.
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: false,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: 'music' }]);
    m.emitLabel.mockImplementation(async () => 'accepted');

    await expect(retryPendingRetractions()).resolves.toBe(0);

    expect(m.emitLabel).not.toHaveBeenCalled();
    // The superseded row is left exactly as it is.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({
        outstanding: true,
        pendingRetraction: false,
      })
    );
  });

  it('keeps a pending retraction when the labeler 400s a valid subject/value', async () => {
    // SHOW_URI is a well-formed AT URI and 'music' is a real topic slug, so a
    // 400 here is not the labeler's own validation refusal — it came from
    // somewhere else (a proxy, a misconfigured LABELER_URL, a tightened
    // labeler) and the label may still be live. The row must stay pending.
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: true,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: 'music' }]);
    m.emitLabel.mockImplementation(async () => 'rejected');

    await expect(retryPendingRetractions()).resolves.toBe(1);

    expect(m.emitLabel).toHaveBeenCalledTimes(1);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: true })
    );
  });

  it('drops a pending retraction the labeler refuses when the subject is invalid', async () => {
    // A subject the labeler would itself refuse: a 400 here is provably its own
    // validation, so no label can exist and the row is dropped.
    const badSubject = 'not-a-valid-subject';
    m.store.set(m.keyOf(badSubject, 'music'), {
      outstanding: true,
      pendingRetraction: true,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: badSubject, value: 'music' }]);
    m.emitLabel.mockImplementation(async () => 'rejected');

    await expect(retryPendingRetractions()).resolves.toBe(1);

    expect(m.emitLabel).toHaveBeenCalledTimes(1);
    expect(m.store.get(m.keyOf(badSubject, 'music'))).toBeUndefined();
  });

  it('drops a pending retraction the labeler refuses when the value is not a label value', async () => {
    // A valid subject but a value the labeler would never issue: the 400 is its
    // own validation, so the row is dropped.
    const badValue = 'not-a-real-slug';
    m.store.set(m.keyOf(SHOW_URI, badValue), {
      outstanding: true,
      pendingRetraction: true,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: badValue }]);
    m.emitLabel.mockImplementation(async () => 'rejected');

    await expect(retryPendingRetractions()).resolves.toBe(1);

    expect(m.emitLabel).toHaveBeenCalledTimes(1);
    expect(m.store.get(m.keyOf(SHOW_URI, badValue))).toBeUndefined();
  });

  it('keeps retrying a pending retraction that timed out or hit a 5xx', async () => {
    m.store.set(m.keyOf(SHOW_URI, 'music'), {
      outstanding: true,
      pendingRetraction: true,
      updatedAt: new Date(),
    });
    m.labelEmissionFindMany.mockResolvedValue([{ subject: SHOW_URI, value: 'music' }]);
    m.emitLabel.mockImplementation(async () => 'unknown');

    await retryPendingRetractions();
    await retryPendingRetractions();

    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: true })
    );
  });

  it('is a no-op when there are no pending retractions', async () => {
    m.labelEmissionFindMany.mockResolvedValue([]);

    await expect(retryPendingRetractions()).resolves.toBe(0);

    expect(m.emitLabel).not.toHaveBeenCalled();
  });
});

describe('retractStaleTopicLabels (issue #1079)', () => {
  it('retracts every emitted label when the show was restricted mid-emit', async () => {
    // Public when the emit started, restricted by the time the post-emit
    // re-read runs: every label we just minted is now stale.
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      hostId: HOST,
      audience: 'followers',
      excludedTopics: null,
      calendarEventUri: null,
    });
    m.spaceFindMany.mockResolvedValue([]);
    for (const slug of ['music', 'gaming']) {
      seedOutstanding(SHOW_URI, slug);
      seedOutstanding(CALENDAR_URI, slug);
      seedOutstanding(SIDECAR_URI, slug);
      seedOutstanding(HOST, slug);
    }

    await retractStaleTopicLabels(HOST, SPACE, ['music', 'gaming'], [
      SHOW_URI,
      CALENDAR_URI,
      SIDECAR_URI,
    ]);

    // Every emitted subject is retracted, host-DID rollup included.
    for (const slug of ['music', 'gaming']) {
      expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, slug, true);
      expect(m.emitLabel).toHaveBeenCalledWith(CALENDAR_URI, slug, true);
      expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, slug, true);
      expect(m.emitLabel).toHaveBeenCalledWith(HOST, slug, true);
    }
  });

  it('retracts only the topic that became excluded, leaving the rest live', async () => {
    // Still public, but "music" was excluded while we were emitting.
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      hostId: HOST,
      audience: 'public',
      excludedTopics: JSON.stringify(['music']),
      calendarEventUri: null,
    });
    m.spaceFindMany.mockResolvedValue([]);
    for (const slug of ['music', 'gaming']) {
      seedOutstanding(SHOW_URI, slug);
      seedOutstanding(CALENDAR_URI, slug);
      seedOutstanding(SIDECAR_URI, slug);
      seedOutstanding(HOST, slug);
    }

    await retractStaleTopicLabels(HOST, SPACE, ['music', 'gaming'], [
      SHOW_URI,
      CALENDAR_URI,
      SIDECAR_URI,
    ]);

    // "music" is retracted on every subject; "gaming" is left untouched.
    for (const subject of [SHOW_URI, CALENDAR_URI, SIDECAR_URI, HOST]) {
      expect(m.emitLabel).toHaveBeenCalledWith(subject, 'music', true);
      expect(m.emitLabel).not.toHaveBeenCalledWith(subject, 'gaming', true);
    }
  });

  it('retracts every subject when the show was deleted mid-emit', async () => {
    // The space row is gone, so it cannot be re-read: the calendar and sidecar
    // URIs must come from the caller's captured subjects, not the (now deleted)
    // rows, or those two labels would be stranded live.
    m.spaceFindUnique.mockResolvedValue(null);
    m.spaceFindMany.mockResolvedValue([]);
    for (const subject of [SHOW_URI, CALENDAR_URI, SIDECAR_URI, HOST]) {
      seedOutstanding(subject, 'music');
    }

    await retractStaleTopicLabels(HOST, SPACE, ['music'], [
      SHOW_URI,
      CALENDAR_URI,
      SIDECAR_URI,
    ]);

    // Every emitted subject is retracted, including the calendar event and the
    // sidecar whose rows no longer exist to be re-read.
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(CALENDAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
  });

  it('does nothing when nothing went stale', async () => {
    // Still public, nothing excluded: the re-read finds nothing to retract.
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      hostId: HOST,
      audience: 'public',
      excludedTopics: null,
      calendarEventUri: null,
    });
    seedOutstanding(SHOW_URI, 'music');

    await retractStaleTopicLabels(HOST, SPACE, ['music'], [SHOW_URI]);

    expect(m.emitLabel).not.toHaveBeenCalled();
  });

  it('is a no-op when nothing was emitted', async () => {
    await retractStaleTopicLabels(HOST, SPACE, [], []);

    // No re-read is even needed when there is nothing that could be stale.
    expect(m.spaceFindUnique).not.toHaveBeenCalled();
    expect(m.emitLabel).not.toHaveBeenCalled();
  });
});

describe('deleteShowRecordingsAndCollectRetractions (issue #1095)', () => {
  it('deletes the rows and builds the retraction from the rows as they were at delete time', async () => {
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      calendarEventUri: CALENDAR_URI,
    });
    // The RETURNING rows carry the topics and sidecar URI the rows held at the
    // moment of deletion — including a classification that finished after any
    // earlier read.
    m.queryRaw.mockResolvedValueOnce([
      { topics: '["music","gaming"]', pdsRecordUri: SIDECAR_URI },
    ]);

    const retraction =
      await deleteShowRecordingsAndCollectRetractions(HOST, SPACE);

    // The rows are removed with a DELETE ... RETURNING, not a plain cascade.
    const [sql, ...bound] = m.queryRaw.mock
      .calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('')).toContain('DELETE FROM "Recording"');
    expect(sql.join('')).toContain('RETURNING');
    expect(bound).toEqual([SPACE]);

    // The retraction is built from what the rows held at delete time: the
    // topics become the values; the show record, calendar event and sidecar
    // URIs become the subjects.
    expect(retraction).toEqual({
      values: ['music', 'gaming'],
      subjects: [SHOW_URI, CALENDAR_URI, SIDECAR_URI],
    });
  });

  it('returns null when the deleted rows carried no topics', async () => {
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      calendarEventUri: CALENDAR_URI,
    });
    m.queryRaw.mockResolvedValueOnce([
      { topics: null, pdsRecordUri: SIDECAR_URI },
    ]);

    const retraction = await deleteShowRecordingsAndCollectRetractions(
      HOST,
      SPACE
    );
    expect(retraction).toBeNull();
  });

  it('returns null when the show has no recordings', async () => {
    m.spaceFindUnique.mockResolvedValue({
      id: SPACE,
      calendarEventUri: null,
    });
    m.queryRaw.mockResolvedValueOnce([]);

    const retraction = await deleteShowRecordingsAndCollectRetractions(
      HOST,
      SPACE
    );
    expect(retraction).toBeNull();
  });
});

describe('mergeShowRetractions', () => {
  it('unions values and subjects, de-duplicated', () => {
    const a = { values: ['music'], subjects: [SHOW_URI] };
    const b = { values: ['music', 'gaming'], subjects: [SIDECAR_URI] };
    expect(mergeShowRetractions(a, b)).toEqual({
      values: ['music', 'gaming'],
      subjects: [SHOW_URI, SIDECAR_URI],
    });
  });

  it('returns the non-null operand when the other is null', () => {
    const a = { values: ['music'], subjects: [SHOW_URI] };
    expect(mergeShowRetractions(a, null)).toBe(a);
    expect(mergeShowRetractions(null, a)).toBe(a);
  });

  it('returns null when both are null', () => {
    expect(mergeShowRetractions(null, null)).toBeNull();
  });
});

// The retraction marks each pair pending before it drives it, so the cron sweep
// finishes the job wherever a D1 failure lands.
describe('retraction survives a D1 failure', () => {
  function failRetractionRead() {
    vi.mocked(prisma.labelEmission.findUnique).mockRejectedValueOnce(
      new Error('D1 transient error')
    );
  }

  it('show delete: a D1 error mid-retraction is recovered by the sweep', async () => {
    // Two outstanding labels the show delete is about to retract.
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');
    // No other show of the host carries the topic, so the host-DID rollup is
    // retracted too.
    m.spaceFindMany.mockResolvedValue([]);

    failRetractionRead();
    await expect(
      applyShowRetractions(HOST, SPACE, {
        values: ['music'],
        subjects: [SHOW_URI],
      })
    ).rejects.toThrow('D1 transient error');

    // The pair that threw stays pending; the other is still driven.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ pendingRetraction: true })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();

    // The cron sweep re-drives the pending pair and clears it.
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SHOW_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  it('recording delete: a D1 error mid-retraction is recovered by the sweep', async () => {
    // No other recording or show carries the topic, so the sidecar, the show
    // record and the host-DID rollup are all retracted.
    m.recordingFindMany.mockResolvedValue([]);
    m.spaceFindMany.mockResolvedValue([]);
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

    failRetractionRead();
    await expect(
      retractRecordingLabels({
        id: 'rec1',
        spaceId: SPACE,
        hostDid: HOST,
        pdsRecordUri: SIDECAR_URI,
        topics: ['music'],
        calendarEventUri: null,
      })
    ).rejects.toThrow('D1 transient error');

    // The pair that threw stays pending; the others are still driven.
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ pendingRetraction: true })
    );
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();

    // The sweep re-drives the pending pair and clears it.
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  it('a failed space-row delete still leaves the retraction recoverable', async () => {
    // The space-row delete failing does not change the retraction: the route
    // still applies it, so the same pending-mark-then-recover path holds.
    seedOutstanding(SHOW_URI, 'music');
    m.spaceFindMany.mockResolvedValue([]);

    failRetractionRead();
    await expect(
      applyShowRetractions(HOST, SPACE, {
        values: ['music'],
        subjects: [SHOW_URI],
      })
    ).rejects.toThrow('D1 transient error');

    // The row is pending, so a later sweep (or a retried delete) retracts it.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ pendingRetraction: true })
    );
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SHOW_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('a failed "still carries" read (space.findMany) still retracts every pair', async () => {
    // The record subjects are marked before the rollup read fails, and the
    // rollup fails safe to retracting.
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');
    m.spaceFindMany.mockRejectedValueOnce(new Error('D1 transient error'));

    await applyShowRetractions(HOST, SPACE, {
      values: ['music'],
      subjects: [SHOW_URI],
    });

    // Both the show record and the host-DID rollup are retracted, not stranded.
    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  it('a failed "another recording carries" read (recording.findMany) still retracts', async () => {
    // The sidecar is marked before the read fails, and the show-level
    // subjects and rollup fail safe to retracting.
    m.recordingFindMany.mockRejectedValueOnce(new Error('D1 transient error'));
    m.spaceFindMany.mockResolvedValue([]);
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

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
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  it('still retracts when the pending-mark write (updateMany) fails', async () => {
    // The pending-mark write fails; the retraction itself must still run, since
    // the mark is only a backstop for the cron sweep.
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');
    m.spaceFindMany.mockResolvedValue([]);
    vi.mocked(prisma.labelEmission.updateMany).mockRejectedValueOnce(
      new Error('D1 transient error')
    );

    await applyShowRetractions(HOST, SPACE, {
      values: ['music'],
      subjects: [SHOW_URI],
    });

    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  // Fail the nth pending-mark write; earlier writes run normally.
  function failMarkWrite(n: number) {
    const um = vi.mocked(prisma.labelEmission.updateMany);
    const impl = um.getMockImplementation();
    for (let i = 1; i < n; i += 1) um.mockImplementationOnce(impl!);
    um.mockRejectedValueOnce(new Error('D1 transient error'));
  }

  it('show delete: a throw on one pair still drives a pair whose mark failed', async () => {
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');
    m.spaceFindMany.mockResolvedValue([]);
    failMarkWrite(2);
    failRetractionRead();

    await expect(
      applyShowRetractions(HOST, SPACE, {
        values: ['music'],
        subjects: [SHOW_URI],
      })
    ).rejects.toThrow('D1 transient error');

    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ pendingRetraction: true })
    );
  });

  it('recording delete: a throw on one pair still drives a pair whose mark failed', async () => {
    m.recordingFindMany.mockResolvedValue([]);
    m.spaceFindMany.mockResolvedValue([]);
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');
    failMarkWrite(3);
    failRetractionRead();

    await expect(
      retractRecordingLabels({
        id: 'rec1',
        spaceId: SPACE,
        hostDid: HOST,
        pdsRecordUri: SIDECAR_URI,
        topics: ['music'],
        calendarEventUri: null,
      })
    ).rejects.toThrow('D1 transient error');

    expect(m.emitLabel).toHaveBeenCalledWith(SHOW_URI, 'music', true);
    expect(m.emitLabel).toHaveBeenCalledWith(HOST, 'music', true);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ pendingRetraction: true })
    );
  });

  it('show delete: a pair whose mark and retraction read both fail is retracted by a later sweep', async () => {
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');
    m.spaceFindMany.mockResolvedValue([]);
    failMarkWrite(1);
    failRetractionRead();

    await expect(
      applyShowRetractions(HOST, SPACE, {
        values: ['music'],
        subjects: [SHOW_URI],
      })
    ).rejects.toThrow('D1 transient error');

    // The pair could be neither marked nor driven, so it is stranded:
    // outstanding but not pending, so the pending sweep never sees it.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );

    // A later sweep reclaims it: the show row is gone, so the label is stale.
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SHOW_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
  });

  it('show delete: when every D1 call fails, a later sweep reclaims the stranded pairs', async () => {
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

    // Every D1 call during the retraction fails (an outage in progress).
    vi.mocked(prisma.labelEmission.updateMany).mockRejectedValueOnce(
      new Error('D1 down')
    );
    m.spaceFindMany.mockRejectedValueOnce(new Error('D1 down'));
    vi.mocked(prisma.labelEmission.updateMany).mockRejectedValueOnce(
      new Error('D1 down')
    );
    vi.mocked(prisma.labelEmission.findUnique).mockRejectedValueOnce(
      new Error('D1 down')
    );
    vi.mocked(prisma.labelEmission.findUnique).mockRejectedValueOnce(
      new Error('D1 down')
    );

    await expect(
      applyShowRetractions(HOST, SPACE, {
        values: ['music'],
        subjects: [SHOW_URI],
      })
    ).rejects.toThrow('D1 down');

    // Both pairs are stranded: outstanding but not pending.
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );

    // The outage is over; a later sweep reclaims both stranded pairs.
    m.spaceFindMany.mockResolvedValue([]);
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SHOW_URI, value: 'music' },
      { subject: HOST, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(2);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  it('recording delete: a pair whose mark and retraction read both fail is retracted by a later sweep', async () => {
    // A recording delete leaves the show itself in place, so the space row is
    // still present (public, not excluding the topic) — only the recording is
    // gone. The sweep must reclaim the sidecar label on that basis.
    m.recordingFindMany.mockResolvedValue([]);
    m.spaceFindMany.mockResolvedValue([
      {
        id: SPACE,
        hostId: HOST,
        audience: 'public',
        excludedTopics: null,
        recordings: [],
      },
    ]);
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

    failMarkWrite(1);
    failRetractionRead();

    await expect(
      retractRecordingLabels({
        id: 'rec1',
        spaceId: SPACE,
        hostDid: HOST,
        pdsRecordUri: SIDECAR_URI,
        topics: ['music'],
        calendarEventUri: null,
      })
    ).rejects.toThrow('D1 transient error');

    // The sidecar pair could be neither marked nor driven, so it is stranded.
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );

    // A later sweep reclaims it: the recording row is gone, so the label is stale.
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
  });

  it('recording delete: when every D1 call fails, a later sweep reclaims the stranded pairs', async () => {
    seedOutstanding(SIDECAR_URI, 'music');
    seedOutstanding(SHOW_URI, 'music');
    seedOutstanding(HOST, 'music');

    // Every D1 call during the retraction fails (an outage in progress).
    vi.mocked(prisma.labelEmission.updateMany).mockRejectedValueOnce(
      new Error('D1 down')
    );
    m.recordingFindMany.mockRejectedValueOnce(new Error('D1 down'));
    vi.mocked(prisma.labelEmission.updateMany).mockRejectedValueOnce(
      new Error('D1 down')
    );
    m.spaceFindMany.mockRejectedValueOnce(new Error('D1 down'));
    vi.mocked(prisma.labelEmission.updateMany).mockRejectedValueOnce(
      new Error('D1 down')
    );
    vi.mocked(prisma.labelEmission.findUnique).mockRejectedValueOnce(
      new Error('D1 down')
    );
    vi.mocked(prisma.labelEmission.findUnique).mockRejectedValueOnce(
      new Error('D1 down')
    );
    vi.mocked(prisma.labelEmission.findUnique).mockRejectedValueOnce(
      new Error('D1 down')
    );

    await expect(
      retractRecordingLabels({
        id: 'rec1',
        spaceId: SPACE,
        hostDid: HOST,
        pdsRecordUri: SIDECAR_URI,
        topics: ['music'],
        calendarEventUri: null,
      })
    ).rejects.toThrow('D1 down');

    // All three pairs are stranded: outstanding but not pending.
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
    expect(m.store.get(m.keyOf(HOST, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );

    // The outage is over. The show itself still exists (deleting a recording
    // does not delete the show), but no recording of it carries the topic any
    // more, so the sidecar, the show-level label and the rollup are all stale.
    m.recordingFindMany.mockResolvedValue([]);
    m.spaceFindMany.mockResolvedValue([
      {
        id: SPACE,
        hostId: HOST,
        audience: 'public',
        excludedTopics: null,
        recordings: [],
      },
    ]);
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
      { subject: SHOW_URI, value: 'music' },
      { subject: HOST, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(3);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toBeUndefined();
    expect(m.store.get(m.keyOf(HOST, 'music'))).toBeUndefined();
  });

  it('leaves a live recording sidecar label alone (its recording still exists)', async () => {
    // The recording row still stores this sidecar URI, its show is still public
    // and not excluding the topic, and the recording is still classified with
    // it — so the label is live and must survive the sweep (no over-retraction).
    m.recordingFindMany.mockResolvedValue([
      {
        pdsRecordUri: SIDECAR_URI,
        topics: '["music"]',
        space: { audience: 'public', excludedTopics: null },
      },
    ]);
    m.spaceFindMany.mockResolvedValue([]);
    seedOutstanding(SIDECAR_URI, 'music');

    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(0);

    // The reclaim looked the recording up by its stored sidecar URI (not by a
    // TID or the Recording id), and found it live, so it left the label alone.
    expect(m.recordingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { pdsRecordUri: { in: [SIDECAR_URI] } },
      })
    );
    expect(m.emitLabel).not.toHaveBeenCalledWith(SIDECAR_URI, 'music', true);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
  });

  it('reclaims a sidecar label when its show is no longer public', async () => {
    // The recording still stores the sidecar URI and still carries the topic,
    // but its show is no longer public, so the label must be retracted.
    m.recordingFindMany.mockResolvedValue([
      {
        pdsRecordUri: SIDECAR_URI,
        topics: '["music"]',
        space: { audience: 'followers', excludedTopics: null },
      },
    ]);
    seedOutstanding(SIDECAR_URI, 'music');
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
  });

  it('reclaims a sidecar label when the recording no longer carries the topic', async () => {
    // The recording still exists and its show is public, but it was reclassified
    // away from the topic, so the label is stale and must be retracted.
    m.recordingFindMany.mockResolvedValue([
      {
        pdsRecordUri: SIDECAR_URI,
        topics: '["gaming"]',
        space: { audience: 'public', excludedTopics: null },
      },
    ]);
    seedOutstanding(SIDECAR_URI, 'music');
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
  });

  it('reclaims a sidecar label when its show now excludes the topic', async () => {
    // The recording still carries the topic and its show is public, but the
    // show has since excluded the topic, so the label is stale.
    m.recordingFindMany.mockResolvedValue([
      {
        pdsRecordUri: SIDECAR_URI,
        topics: '["music"]',
        space: { audience: 'public', excludedTopics: '["music"]' },
      },
    ]);
    seedOutstanding(SIDECAR_URI, 'music');
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SIDECAR_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(1);
    expect(m.store.get(m.keyOf(SIDECAR_URI, 'music'))).toBeUndefined();
  });

  it('keeps a show-record label alive while a recording still carries the topic', async () => {
    // The show is public and a recording of it still carries the topic, so the
    // show-level label is live and must survive the sweep (no over-retraction).
    m.spaceFindMany.mockResolvedValue([
      {
        id: SPACE,
        audience: 'public',
        excludedTopics: null,
        recordings: [{ topics: '["music"]' }],
      },
    ]);
    seedOutstanding(SHOW_URI, 'music');
    m.labelEmissionFindMany.mockResolvedValue([
      { subject: SHOW_URI, value: 'music' },
    ]);
    await expect(retryPendingRetractions()).resolves.toBe(0);
    expect(m.store.get(m.keyOf(SHOW_URI, 'music'))).toEqual(
      expect.objectContaining({ outstanding: true, pendingRetraction: false })
    );
  });
});
