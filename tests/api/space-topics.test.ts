// tests/api/space-topics.test.ts — DELETE /api/spaces/[id]/topics/[slug]

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  resolveSpaceForUser: vi.fn(),
  spaceUpdate: vi.fn(),
  retractShowTopicLabels: vi.fn(async () => undefined),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/spaces', () => ({
  resolveSpaceForUser: m.resolveSpaceForUser,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    space: { update: m.spaceUpdate },
  },
}));
vi.mock('@/lib/show-labels', () => ({
  retractShowTopicLabels: m.retractShowTopicLabels,
}));

import { DELETE } from '@/app/api/spaces/[id]/topics/[slug]/route';

const HOST = { did: 'did:plc:host', handle: 'host.test' };

const ctx = (id = 'sp1', slug = 'gaming') => ({
  params: Promise.resolve({ id, slug }),
});

const req = () => new NextRequest('https://rabble.rodeo/api/spaces/sp1/topics/gaming');

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(HOST);
  m.resolveSpaceForUser.mockResolvedValue({
    space: { id: 'sp1', hostId: HOST.did, excludedTopics: null },
    isHost: true,
  });
  m.spaceUpdate.mockResolvedValue({});
});

describe('DELETE /api/spaces/[id]/topics/[slug]', () => {
  it('requires a signed-in user', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(401);
    expect(m.spaceUpdate).not.toHaveBeenCalled();
  });

  it('404s when the caller is not the host', async () => {
    m.resolveSpaceForUser.mockResolvedValue({
      space: { id: 'sp1', hostId: 'did:plc:other', excludedTopics: null },
      isHost: false,
    });
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(404);
    expect(m.spaceUpdate).not.toHaveBeenCalled();
  });

  it('404s for an unknown space', async () => {
    m.resolveSpaceForUser.mockResolvedValue(null);
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(404);
  });

  it('rejects a slug that is not a known topic slug', async () => {
    const res = await DELETE(req(), ctx('sp1', 'not-a-slug'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(m.spaceUpdate).not.toHaveBeenCalled();
  });

  it('adds the slug to the show exclusion list for the host', async () => {
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.excludedTopics).toEqual(['gaming']);
    expect(m.spaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: { excludedTopics: JSON.stringify(['gaming']) },
    });
  });

  it('retracts the excluded topic label for the host (issue #1057)', async () => {
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(200);
    expect(m.retractShowTopicLabels).toHaveBeenCalledWith(HOST.did, 'sp1', ['gaming']);
  });

  it('still retracts when the slug is already excluded, so a failed retraction is retried (issue #1067)', async () => {
    m.resolveSpaceForUser.mockResolvedValue({
      space: {
        id: 'sp1',
        hostId: HOST.did,
        excludedTopics: JSON.stringify(['gaming']),
      },
      isHost: true,
    });
    await DELETE(req(), ctx());
    // The slug is already excluded, so it is not re-added...
    expect(m.spaceUpdate).not.toHaveBeenCalled();
    // ...but the retraction is still attempted, so a retraction the labeler
    // previously rejected or timed out on is retried.
    expect(m.retractShowTopicLabels).toHaveBeenCalledWith(HOST.did, 'sp1', ['gaming']);
  });

  it('keeps previously excluded slugs when adding another', async () => {
    m.resolveSpaceForUser.mockResolvedValue({
      space: {
        id: 'sp1',
        hostId: HOST.did,
        excludedTopics: JSON.stringify(['music']),
      },
      isHost: true,
    });
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.excludedTopics).toEqual(['music', 'gaming']);
  });

  it('is idempotent when the slug is already excluded', async () => {
    m.resolveSpaceForUser.mockResolvedValue({
      space: {
        id: 'sp1',
        hostId: HOST.did,
        excludedTopics: JSON.stringify(['gaming']),
      },
      isHost: true,
    });
    const res = await DELETE(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.excludedTopics).toEqual(['gaming']);
    expect(m.spaceUpdate).not.toHaveBeenCalled();
  });
});
