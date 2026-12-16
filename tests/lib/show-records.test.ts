// tests/lib/show-records.test.ts
//
// Verifies the `radio.rabble.show` / `.subscription` record helpers (issue
// #978): the pure builders, the deterministic AT-URIs and rkeys, and the
// best-effort PDS write/delete wrappers (which must never throw).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const agent = {
    com: {
      atproto: {
        repo: {
          putRecord: vi.fn(),
          deleteRecord: vi.fn(),
          createRecord: vi.fn(),
          uploadBlob: vi.fn(),
        },
      },
    },
  };
  return {
    putRecord: agent.com.atproto.repo.putRecord,
    deleteRecord: agent.com.atproto.repo.deleteRecord,
    createRecord: agent.com.atproto.repo.createRecord,
    uploadBlob: agent.com.atproto.repo.uploadBlob,
    agent,
    agentForDid: vi.fn(async () => agent),
    getStorageClient: vi.fn(),
    getStorageConfig: vi.fn(() => ({ bucket: 'bucket' })),
  };
});

vi.mock('@/lib/atproto', () => ({ agentForDid: m.agentForDid }));
vi.mock('@/lib/storage', () => ({
  getStorageClient: m.getStorageClient,
  getStorageConfig: m.getStorageConfig,
}));

import {
  SHOW_RECORD_NSID,
  SHOW_SUBSCRIPTION_NSID,
  showRecordAtUri,
  buildShowRecord,
  publishShowRecord,
  deleteShowRecord,
  subscriptionRkeyFor,
  buildShowSubscription,
  writeShowSubscription,
  deleteShowSubscription,
} from '@/lib/show-records';

beforeEach(() => {
  vi.clearAllMocks();
  m.agentForDid.mockResolvedValue(m.agent);
});

describe('showRecordAtUri', () => {
  it('builds a deterministic AT-URI from the host DID and space id', () => {
    expect(showRecordAtUri('did:plc:host', 'space123')).toBe(
      'at://did:plc:host/radio.rabble.show/space123'
    );
  });
});

describe('buildShowRecord', () => {
  it('builds the minimal record with the required fields', () => {
    const record = buildShowRecord({
      name: 'My Show',
      url: 'https://rabble.rodeo/show/space1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(record).toEqual({
      $type: 'radio.rabble.show',
      name: 'My Show',
      url: 'https://rabble.rodeo/show/space1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('includes description and icon when present', () => {
    const record = buildShowRecord({
      name: 'My Show',
      description: 'A show about things',
      url: 'https://rabble.rodeo/show/space1',
      iconCid: 'bafyICON',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(record).toEqual({
      $type: 'radio.rabble.show',
      name: 'My Show',
      description: 'A show about things',
      url: 'https://rabble.rodeo/show/space1',
      icon: { $link: 'bafyICON' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('omits description and icon when absent', () => {
    const record = buildShowRecord({
      name: 'My Show',
      url: 'https://rabble.rodeo/show/space1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(record).not.toHaveProperty('description');
    expect(record).not.toHaveProperty('icon');
  });
});

describe('publishShowRecord', () => {
  it('writes the record through the host session and returns the URI', async () => {
    m.putRecord.mockResolvedValue({ data: { uri: 'at://did:plc:h/radio.rabble.show/sp1' } });

    const result = await publishShowRecord({
      hostDid: 'did:plc:h',
      spaceId: 'sp1',
      name: 'My Show',
      url: 'https://rabble.rodeo/show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result).toEqual({ ok: true, uri: 'at://did:plc:h/radio.rabble.show/sp1' });
    expect(m.putRecord).toHaveBeenCalledWith({
      repo: 'did:plc:h',
      collection: SHOW_RECORD_NSID,
      rkey: 'sp1',
      record: expect.objectContaining({
        $type: 'radio.rabble.show',
        name: 'My Show',
        url: 'https://rabble.rodeo/show/sp1',
      }),
    });
  });

  it('uploads the show art as a blob and links it when an art key is present', async () => {
    m.getStorageClient.mockReturnValue({
      send: vi.fn(async () => ({ Body: makeStream() })),
    });
    m.uploadBlob.mockResolvedValue({ data: { blob: { ref: { toString: () => 'bafyART' } } } });
    m.putRecord.mockResolvedValue({ data: { uri: 'at://x' } });

    await publishShowRecord({
      hostDid: 'did:plc:h',
      spaceId: 'sp1',
      name: 'My Show',
      url: 'https://rabble.rodeo/show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
      artKey: 'artwork/sp1/abc.png',
    });

    expect(m.uploadBlob).toHaveBeenCalledTimes(1);
    const [stream, opts] = m.uploadBlob.mock.calls[0];
    expect(stream).toBeInstanceOf(ReadableStream);
    expect(opts).toEqual({ encoding: 'image/png' });
    const putCall = m.putRecord.mock.calls[0][0];
    expect(putCall.record.icon).toEqual({ $link: 'bafyART' });
  });

  it('still writes the record when the icon upload fails', async () => {
    m.getStorageClient.mockReturnValue({
      send: vi.fn(async () => {
        throw new Error('storage down');
      }),
    });
    m.putRecord.mockResolvedValue({ data: { uri: 'at://x' } });

    const result = await publishShowRecord({
      hostDid: 'did:plc:h',
      spaceId: 'sp1',
      name: 'My Show',
      url: 'https://rabble.rodeo/show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
      artKey: 'artwork/sp1/abc.png',
    });

    expect(result.ok).toBe(true);
    const putCall = m.putRecord.mock.calls[0][0];
    expect(putCall.record).not.toHaveProperty('icon');
  });

  it('reports failure without throwing when the PDS rejects the write', async () => {
    m.putRecord.mockRejectedValue(new Error('nope'));
    const result = await publishShowRecord({
      hostDid: 'did:plc:h',
      spaceId: 'sp1',
      name: 'My Show',
      url: 'https://rabble.rodeo/show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('nope');
  });
});

describe('deleteShowRecord', () => {
  it('deletes the record from the host repo', async () => {
    m.deleteRecord.mockResolvedValue({});
    const result = await deleteShowRecord('did:plc:h', 'sp1');
    expect(result).toEqual({ ok: true });
    expect(m.deleteRecord).toHaveBeenCalledWith({
      repo: 'did:plc:h',
      collection: SHOW_RECORD_NSID,
      rkey: 'sp1',
    });
  });

  it('reports failure without throwing', async () => {
    m.deleteRecord.mockRejectedValue(new Error('gone'));
    const result = await deleteShowRecord('did:plc:h', 'sp1');
    expect(result).toEqual({ ok: false, error: 'gone' });
  });
});

describe('subscriptionRkeyFor', () => {
  it('sanitises the AT-URI into a stable rkey when it fits', () => {
    const rkey = subscriptionRkeyFor('at://did:plc:h/radio.rabble.show/sp1');
    // Every character outside [A-Za-z0-9_-] is mapped to `_` (so `://` -> `___`).
    expect(rkey).toBe('at___did_plc_h_radio_rabble_show_sp1');
    // Deterministic and short enough to use directly.
    expect(subscriptionRkeyFor('at://did:plc:h/radio.rabble.show/sp1')).toBe(rkey);
  });

  it('falls back to a hash when the sanitised form exceeds 50 chars', () => {
    const longUri = `at://did:plc:${'x'.repeat(60)}/radio.rabble.show/space`;
    const rkey = subscriptionRkeyFor(longUri);
    expect(rkey.length).toBeLessThanOrEqual(50);
    // Deterministic.
    expect(subscriptionRkeyFor(longUri)).toBe(rkey);
  });
});

describe('buildShowSubscription', () => {
  it('builds the subscription record', () => {
    expect(
      buildShowSubscription('at://did:plc:h/radio.rabble.show/sp1', '2026-01-01T00:00:00.000Z')
    ).toEqual({
      $type: 'radio.rabble.show.subscription',
      show: 'at://did:plc:h/radio.rabble.show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('writeShowSubscription', () => {
  it('creates the subscription record in the follower repo', async () => {
    m.createRecord.mockResolvedValue({ data: { uri: 'at://did:plc:f/radio.rabble.show.subscription/rk' } });
    const result = await writeShowSubscription(
      'did:plc:f',
      'at://did:plc:h/radio.rabble.show/sp1',
      '2026-01-01T00:00:00.000Z'
    );
    expect(result.ok).toBe(true);
    expect(m.createRecord).toHaveBeenCalledWith({
      repo: 'did:plc:f',
      collection: SHOW_SUBSCRIPTION_NSID,
      rkey: subscriptionRkeyFor('at://did:plc:h/radio.rabble.show/sp1'),
      record: {
        $type: 'radio.rabble.show.subscription',
        show: 'at://did:plc:h/radio.rabble.show/sp1',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    });
  });

  it('reports failure without throwing', async () => {
    m.createRecord.mockRejectedValue(new Error('nope'));
    const result = await writeShowSubscription('did:plc:f', 'at://x');
    expect(result.ok).toBe(false);
  });
});

describe('deleteShowSubscription', () => {
  it('deletes the subscription record from the follower repo', async () => {
    m.deleteRecord.mockResolvedValue({});
    const result = await deleteShowSubscription(
      'did:plc:f',
      'at://did:plc:h/radio.rabble.show/sp1'
    );
    expect(result).toEqual({ ok: true });
    expect(m.deleteRecord).toHaveBeenCalledWith({
      repo: 'did:plc:f',
      collection: SHOW_SUBSCRIPTION_NSID,
      rkey: subscriptionRkeyFor('at://did:plc:h/radio.rabble.show/sp1'),
    });
  });

  it('reports failure without throwing', async () => {
    m.deleteRecord.mockRejectedValue(new Error('gone'));
    const result = await deleteShowSubscription('did:plc:f', 'at://x');
    expect(result).toEqual({ ok: false, error: 'gone' });
  });
});

function makeStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.close();
    },
  });
}
