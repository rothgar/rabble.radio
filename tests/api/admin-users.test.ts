// tests/api/admin-users.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetCurrentUser,
  mockIsAdmin,
  mockCanModerate,
  mockIsProtectedTarget,
  mockBanUser,
  mockUnbanUser,
  mockKickFromPlatform,
  mockSetShowLimits,
  mockClearShowLimits,
  mockSetGiftPlan,
  mockClearGiftPlan,
  mockListUsersForAdmin,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockCanModerate: vi.fn(),
  mockIsProtectedTarget: vi.fn(),
  mockBanUser: vi.fn(),
  mockUnbanUser: vi.fn(),
  mockKickFromPlatform: vi.fn(),
  mockSetShowLimits: vi.fn(),
  mockClearShowLimits: vi.fn(),
  mockSetGiftPlan: vi.fn(),
  mockClearGiftPlan: vi.fn(),
  mockListUsersForAdmin: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/admin', async () => {
  const actual = await vi.importActual<typeof import('@/lib/admin')>('@/lib/admin');
  return {
    ...actual,
    isAdmin: mockIsAdmin,
    canModerate: mockCanModerate,
    isProtectedTarget: mockIsProtectedTarget,
    banUser: mockBanUser,
    unbanUser: mockUnbanUser,
    kickFromPlatform: mockKickFromPlatform,
    setShowLimits: mockSetShowLimits,
    clearShowLimits: mockClearShowLimits,
    setGiftPlan: mockSetGiftPlan,
    clearGiftPlan: mockClearGiftPlan,
    listUsersForAdmin: mockListUsersForAdmin,
  };
});

import { GET, POST } from '@/app/api/admin/users/route';

function post(body: unknown): Promise<Response> {
  return POST(
    new NextRequest('http://localhost/api/admin/users', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    })
  );
}

// A fixed future date would turn into a past one once it elapses, and
// parseExpiry now rejects past dates: compute "a year from now" instead.
const aYearFromNow = (): string => new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

const ADMIN_USER = { did: 'did:plc:admin', handle: 'admin.test' };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(ADMIN_USER);
  mockIsAdmin.mockReturnValue(true);
  mockCanModerate.mockReturnValue(true);
  mockIsProtectedTarget.mockReturnValue(false);
  mockListUsersForAdmin.mockResolvedValue([
    {
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: 'Alice',
      createdAt: new Date('2026-11-01T00:00:00Z'),
      bannedAt: null,
      banReason: null,
    },
    {
      did: 'did:plc:b',
      handle: 'bob.test',
      displayName: null,
      createdAt: new Date('2026-11-02T00:00:00Z'),
      bannedAt: new Date('2026-11-19T00:00:00Z'),
      banReason: 'spam',
    },
  ]);
});

describe('GET /api/admin/users', () => {
  it('404s for non-admins/moderators', async () => {
    mockIsAdmin.mockReturnValue(false);
    mockCanModerate.mockReturnValue(false);
    const res = await GET();
    expect(res.status).toBe(404);
    expect(mockListUsersForAdmin).not.toHaveBeenCalled();
  });

  it('404s when signed out', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    mockIsAdmin.mockReturnValue(false);
    mockCanModerate.mockReturnValue(false);
    const res = await GET();
    expect(res.status).toBe(404);
  });

  it('returns the user list for an admin, with no commerce fields and canAct true', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.users).toHaveLength(2);
    expect(body.users[0]).toEqual({
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: 'Alice',
      createdAt: '2026-11-01T00:00:00.000Z',
      bannedAt: null,
      banReason: null,
      canAct: true,
    });
    expect(body.users[1]).toMatchObject({ did: 'did:plc:b', bannedAt: '2026-11-19T00:00:00.000Z', banReason: 'spam' });
  });

  it('returns the user list for a moderator, hiding canAct for a protected target', async () => {
    mockIsAdmin.mockReturnValue(false);
    mockCanModerate.mockReturnValue(true);
    mockIsProtectedTarget.mockImplementation((did: string) => did === 'did:plc:a');
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.users[0]).toMatchObject({ did: 'did:plc:a', canAct: false });
    expect(body.users[1]).toMatchObject({ did: 'did:plc:b', canAct: true });
  });
});

describe('POST /api/admin/users', () => {
  it('403s for non-admins/moderators', async () => {
    mockIsAdmin.mockReturnValue(false);
    mockCanModerate.mockReturnValue(false);
    const res = await post({ did: 'did:plc:a', action: 'ban' });
    expect(res.status).toBe(403);
    expect(mockBanUser).not.toHaveBeenCalled();
  });

  it('403s when signed out', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    const res = await post({ did: 'did:plc:a', action: 'ban' });
    expect(res.status).toBe(403);
  });

  it('bans a user', async () => {
    mockBanUser.mockResolvedValueOnce({
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      bannedAt: new Date('2026-11-19T00:00:00Z'),
      banReason: 'spam',
    });
    const res = await post({ did: 'did:plc:a', action: 'ban', reason: 'spam' });
    expect(res.status).toBe(200);
    expect(mockBanUser).toHaveBeenCalledWith('did:plc:a', 'spam', ADMIN_USER);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.user.did).toBe('did:plc:a');
  });

  it('rejects banning yourself', async () => {
    const res = await post({ did: 'did:plc:admin', action: 'ban' });
    expect(res.status).toBe(400);
    expect(mockBanUser).not.toHaveBeenCalled();
  });

  it('unbans a user', async () => {
    mockUnbanUser.mockResolvedValueOnce({
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      bannedAt: null,
      banReason: null,
    });
    const res = await post({ did: 'did:plc:a', action: 'unban' });
    expect(res.status).toBe(200);
    expect(mockUnbanUser).toHaveBeenCalledWith('did:plc:a', ADMIN_USER);
  });

  it('kicks a user without banning them', async () => {
    mockKickFromPlatform.mockResolvedValueOnce(2);
    const res = await post({ did: 'did:plc:a', action: 'kick' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, kicked: 2 });
    expect(mockBanUser).not.toHaveBeenCalled();
    expect(mockKickFromPlatform).toHaveBeenCalledWith('did:plc:a', ADMIN_USER);
  });

  describe('moderator (issue #459)', () => {
    beforeEach(() => {
      mockIsAdmin.mockReturnValue(false);
      mockCanModerate.mockReturnValue(true);
      mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:mod', handle: 'mod.test' });
    });

    it('may ban, unban and kick', async () => {
      mockKickFromPlatform.mockResolvedValueOnce(1);
      const res = await post({ did: 'did:plc:a', action: 'kick' });
      expect(res.status).toBe(200);
      expect(mockKickFromPlatform).toHaveBeenCalledWith('did:plc:a', { did: 'did:plc:mod', handle: 'mod.test' });
    });

    it("withholds a target's gift plan and show-limit overrides from a ban/unban response", async () => {
      const row = {
        did: 'did:plc:a',
        handle: 'alice.test',
        displayName: null,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        bannedAt: new Date('2026-11-19T00:00:00Z'),
        banReason: null,
        maxListeners: 777,
        maxShowMinutes: 555,
        limitsUntil: new Date('2027-01-01T00:00:00Z'),
        giftPlan: 'pro',
        giftPlanUntil: new Date('2027-03-01T00:00:00Z'),
      };
      mockBanUser.mockResolvedValueOnce(row);
      mockUnbanUser.mockResolvedValueOnce(row);
      for (const action of ['ban', 'unban'] as const) {
        const res = await post({ did: 'did:plc:a', action });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.user.maxListeners).toBeNull();
        expect(body.user.maxShowMinutes).toBeNull();
        expect(body.user.limitsUntil).toBeNull();
        expect(body.user.giftPlan).toBeNull();
        expect(body.user.giftPlanUntil).toBeNull();
      }
    });

    it('403s on the four commerce actions', async () => {
      for (const action of ['set-limits', 'clear-limits', 'gift-plan', 'clear-plan']) {
        const res = await post({ did: 'did:plc:a', action });
        expect(res.status).toBe(403);
      }
      expect(mockSetShowLimits).not.toHaveBeenCalled();
      expect(mockSetGiftPlan).not.toHaveBeenCalled();
    });

    it('403s banning, unbanning or kicking a protected target (an admin or another moderator)', async () => {
      mockIsProtectedTarget.mockReturnValue(true);
      for (const action of ['ban', 'unban', 'kick']) {
        const res = await post({ did: 'did:plc:other-admin', action });
        expect(res.status).toBe(403);
      }
      expect(mockBanUser).not.toHaveBeenCalled();
      expect(mockUnbanUser).not.toHaveBeenCalled();
      expect(mockKickFromPlatform).not.toHaveBeenCalled();
    });

    it('does not 403 a protected target for an admin', async () => {
      mockIsAdmin.mockReturnValue(true);
      mockIsProtectedTarget.mockReturnValue(true);
      mockKickFromPlatform.mockResolvedValueOnce(0);
      const res = await post({ did: 'did:plc:other-admin', action: 'kick' });
      expect(res.status).toBe(200);
    });
  });

  it('validates did and action', async () => {
    const res = await post({ did: 'did:plc:a', action: 'nope' });
    expect(res.status).toBe(400);
  });

  it('returns 404 when the user does not exist', async () => {
    const { AdminActionError } = await import('@/lib/admin');
    mockBanUser.mockRejectedValueOnce(new AdminActionError('user_not_found'));
    const res = await post({ did: 'did:plc:ghost', action: 'ban' });
    expect(res.status).toBe(404);
  });

  it('returns 404 kicking a made-up target, writing no row (issue #591)', async () => {
    const { AdminActionError } = await import('@/lib/admin');
    mockKickFromPlatform.mockRejectedValueOnce(new AdminActionError('user_not_found'));
    const res = await post({ did: 'not-a-did', action: 'kick' });
    expect(res.status).toBe(404);
  });

  it('rejects a non-JSON body', async () => {
    const res = await post('not json');
    expect(res.status).toBe(400);
  });

  it('gifts a host show limits', async () => {
    const limitsUntil = aYearFromNow();
    mockSetShowLimits.mockResolvedValueOnce({
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      bannedAt: null,
      banReason: null,
      maxListeners: 1000,
      maxShowMinutes: 180,
      limitsUntil: new Date(limitsUntil),
    });
    const res = await post({
      did: 'did:plc:a',
      action: 'set-limits',
      maxListeners: 1000,
      maxShowMinutes: 180,
      limitsUntil,
    });
    expect(res.status).toBe(200);
    expect(mockSetShowLimits).toHaveBeenCalledWith('did:plc:a', {
      maxListeners: 1000,
      maxShowMinutes: 180,
      limitsUntil: new Date(limitsUntil),
    });
    const body = await res.json();
    expect(body.user.maxListeners).toBe(1000);
    expect(body.user.limitsUntil).toBe(limitsUntil);
  });

  it('gifting with no expiry sends a null limitsUntil', async () => {
    mockSetShowLimits.mockResolvedValueOnce({
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      bannedAt: null,
      banReason: null,
      maxListeners: 1000,
      maxShowMinutes: null,
      limitsUntil: null,
    });
    await post({ did: 'did:plc:a', action: 'set-limits', maxListeners: 1000 });
    expect(mockSetShowLimits).toHaveBeenCalledWith('did:plc:a', {
      maxListeners: 1000,
      maxShowMinutes: undefined,
      limitsUntil: null,
    });
  });

  it('clears a host gift', async () => {
    mockClearShowLimits.mockResolvedValueOnce({
      did: 'did:plc:a',
      handle: 'alice.test',
      displayName: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      bannedAt: null,
      banReason: null,
      maxListeners: null,
      maxShowMinutes: null,
      limitsUntil: null,
    });
    const res = await post({ did: 'did:plc:a', action: 'clear-limits' });
    expect(res.status).toBe(200);
    expect(mockClearShowLimits).toHaveBeenCalledWith('did:plc:a');
    expect(mockSetShowLimits).not.toHaveBeenCalled();
  });

  it('turns a validation error from setShowLimits into a 400', async () => {
    const { AdminActionError } = await import('@/lib/admin');
    mockSetShowLimits.mockRejectedValueOnce(new AdminActionError('maxListeners must be an integer between 1 and 1000.'));
    const res = await post({ did: 'did:plc:a', action: 'set-limits', maxListeners: 5000 });
    expect(res.status).toBe(400);
  });

  it('rejects an unparseable limitsUntil instead of gifting forever', async () => {
    const res = await post({ did: 'did:plc:a', action: 'set-limits', maxListeners: 1000, limitsUntil: '2027-13-45' });
    expect(res.status).toBe(400);
    expect(mockSetShowLimits).not.toHaveBeenCalled();
  });

  it('rejects a numeric limitsUntil instead of gifting forever', async () => {
    const res = await post({ did: 'did:plc:a', action: 'set-limits', maxListeners: 1000, limitsUntil: 1893456000000 });
    expect(res.status).toBe(400);
    expect(mockSetShowLimits).not.toHaveBeenCalled();
  });

  it('rejects a past limitsUntil', async () => {
    const res = await post({ did: 'did:plc:a', action: 'set-limits', maxListeners: 1000, limitsUntil: '2020-01-01T00:00:00.000Z' });
    expect(res.status).toBe(400);
    expect(mockSetShowLimits).not.toHaveBeenCalled();
  });

  describe('plan gift (issue #478)', () => {
    it('gifts a plan with an expiry', async () => {
      const giftPlanUntil = aYearFromNow();
      mockSetGiftPlan.mockResolvedValueOnce({
        did: 'did:plc:a',
        handle: 'alice.test',
        displayName: null,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        bannedAt: null,
        banReason: null,
        maxListeners: null,
        maxShowMinutes: null,
        limitsUntil: null,
        giftPlan: 'pro',
        giftPlanUntil: new Date(giftPlanUntil),
      });
      const res = await post({
        did: 'did:plc:a',
        action: 'gift-plan',
        plan: 'pro',
        giftPlanUntil,
      });
      expect(res.status).toBe(200);
      expect(mockSetGiftPlan).toHaveBeenCalledWith('did:plc:a', {
        plan: 'pro',
        giftPlanUntil: new Date(giftPlanUntil),
      });
      const body = await res.json();
      expect(body.user.giftPlan).toBe('pro');
      expect(body.user.giftPlanUntil).toBe(giftPlanUntil);
    });

    it('gifting with no expiry sends a null giftPlanUntil', async () => {
      mockSetGiftPlan.mockResolvedValueOnce({
        did: 'did:plc:a',
        handle: 'alice.test',
        displayName: null,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        bannedAt: null,
        banReason: null,
        maxListeners: null,
        maxShowMinutes: null,
        limitsUntil: null,
        giftPlan: 'plus',
        giftPlanUntil: null,
      });
      await post({ did: 'did:plc:a', action: 'gift-plan', plan: 'plus' });
      expect(mockSetGiftPlan).toHaveBeenCalledWith('did:plc:a', { plan: 'plus', giftPlanUntil: null });
    });

    it('rejects a plan outside Plus/Pro', async () => {
      const res = await post({ did: 'did:plc:a', action: 'gift-plan', plan: 'free' });
      expect(res.status).toBe(400);
      expect(mockSetGiftPlan).not.toHaveBeenCalled();
    });

    it('clears a plan gift', async () => {
      mockClearGiftPlan.mockResolvedValueOnce({
        did: 'did:plc:a',
        handle: 'alice.test',
        displayName: null,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        bannedAt: null,
        banReason: null,
        maxListeners: null,
        maxShowMinutes: null,
        limitsUntil: null,
        giftPlan: null,
        giftPlanUntil: null,
      });
      const res = await post({ did: 'did:plc:a', action: 'clear-plan' });
      expect(res.status).toBe(200);
      expect(mockClearGiftPlan).toHaveBeenCalledWith('did:plc:a');
      expect(mockSetGiftPlan).not.toHaveBeenCalled();
    });

    it('turns a validation error from setGiftPlan into a 400', async () => {
      const { AdminActionError } = await import('@/lib/admin');
      mockSetGiftPlan.mockRejectedValueOnce(new AdminActionError('plan must be one of: plus, pro.'));
      const res = await post({ did: 'did:plc:a', action: 'gift-plan', plan: 'pro' });
      expect(res.status).toBe(400);
    });

    it('rejects an unparseable giftPlanUntil instead of gifting forever', async () => {
      const res = await post({ did: 'did:plc:a', action: 'gift-plan', plan: 'pro', giftPlanUntil: '2027-13-45' });
      expect(res.status).toBe(400);
      expect(mockSetGiftPlan).not.toHaveBeenCalled();
    });

    it('rejects a numeric giftPlanUntil instead of gifting forever', async () => {
      const res = await post({ did: 'did:plc:a', action: 'gift-plan', plan: 'pro', giftPlanUntil: 1893456000000 });
      expect(res.status).toBe(400);
      expect(mockSetGiftPlan).not.toHaveBeenCalled();
    });

    it('rejects a past giftPlanUntil', async () => {
      const res = await post({
        did: 'did:plc:a',
        action: 'gift-plan',
        plan: 'pro',
        giftPlanUntil: '2020-01-01T00:00:00.000Z',
      });
      expect(res.status).toBe(400);
      expect(mockSetGiftPlan).not.toHaveBeenCalled();
    });
  });
});
