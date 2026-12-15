// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { errorKind, updateLedger } from '../../scripts/box-watch-ledger.mjs';

const box = (id: string, agent: { state: string; msg?: string } = { state: 'working' }) => ({
  id, name: `box ${id}`, tags: { job: 'deliver', issue: '939' }, harnessId: 'harness_x', agent,
});

describe('errorKind', () => {
  it.each([
    ['Request timed out. No data arrived for more than 5 minutes.', 'timeout'],
    ["You've hit your weekly limit · resets 5pm", 'limit'],
    ['API Error: 529 Overloaded', 'overloaded'],
    ['OAuth token has expired', 'auth'],
    ['Prompt is too long', 'context'],
    ['API Error: 502 Bad Gateway', 'connection'],
    ['API Error: 400 invalid effort', 'api'],
    ['something odd', 'other'],
  ])('reads %j as %s', (msg, kind) => {
    expect(errorKind(msg)).toBe(kind);
  });
});

describe('updateLedger', () => {
  it('opens an entry for a new box and counts error ticks by kind', () => {
    let { open } = updateLedger({}, [box('a')], 1);
    ({ open } = updateLedger(open, [box('a', { state: 'error', msg: 'Request timed out.' })], 2));
    ({ open } = updateLedger(open, [box('a', { state: 'error', msg: 'Request timed out.' })], 3));
    expect(open.a).toMatchObject({ job: 'deliver', issue: '939', firstSeen: 1, lastSeen: 3, ticks: 3, errorTicks: 2 });
    expect(open.a.errors.timeout).toMatchObject({ ticks: 2, first: 2, last: 3, msg: 'Request timed out.' });
  });

  it('closes a box that left the list and keeps the rest open', () => {
    const { open } = updateLedger({}, [box('a'), box('b')], 1);
    const r = updateLedger(open, [box('b')], 2);
    expect(r.closed.map((e) => e.id)).toEqual(['a']);
    expect(Object.keys(r.open)).toEqual(['b']);
  });
});
