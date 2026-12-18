import { describe, it, expect } from 'vitest';
import { drislEncode } from '../../labeler/src/cbor.js';

const hex = (u8: Uint8Array) => Buffer.from(u8).toString('hex');

describe('drislEncode (DRISL / deterministic CBOR)', () => {
  it('encodes a one-entry map to the exact expected bytes', () => {
    // { a: 1 } -> map(1) [ "a" : 1 ]
    //   A1            map, 1 pair
    //   61 61         text(1) "a"
    //   01            unsigned int 1
    expect(hex(drislEncode({ a: 1 }))).toBe('a1616101');
  });

  it('sorts map keys bytewise, independent of insertion order', () => {
    const a = drislEncode({ src: 'x', cts: 'c', val: 'v' });
    const b = drislEncode({ val: 'v', cts: 'c', src: 'x' });
    const c = drislEncode({ cts: 'c', val: 'v', src: 'x' });
    expect(hex(a)).toBe(hex(b));
    expect(hex(a)).toBe(hex(c));
  });

  it('is deterministic across calls', () => {
    const o = { src: 'at://x', cts: '2026-01-01T00:00:00Z', val: 'v' };
    expect(hex(drislEncode(o))).toBe(hex(drislEncode(o)));
  });

  it('encodes the three label fields to a stable 19-byte encoding', () => {
    // { src:'x', cts:'c', val:'v' } -> map(3) with keys cts, src, val
    const h = hex(drislEncode({ src: 'x', cts: 'c', val: 'v' }));
    // A3 = map(3); keys are cts, src, val in bytewise order.
    expect(h).toBe('a36363747361636373726361786376616c6176');
  });

  it('encodes negative integers in major type 1', () => {
    // { n: -1 } -> A1 61 6e 20  ("n" then -1)
    expect(hex(drislEncode({ n: -1 }))).toBe('a1616e20');
  });

  it('encodes byte strings in major type 2', () => {
    // { b: <0x01,0x02> } -> A1 61 62 42 01 02
    expect(hex(drislEncode({ b: new Uint8Array([1, 2]) }))).toBe('a16162420102');
  });

  it('encodes booleans, null, and arrays', () => {
    // { t: true, f: false, n: null, a: [1, 2] }
    // keys sorted: a, f, n, t
    const h = hex(drislEncode({ t: true, f: false, n: null, a: [1, 2] }));
    // a:[1,2] -> 61 61 82 01 02 ; f:false -> 61 66 f4 ; n:null -> 61 6e f6 ; t:true -> 61 74 f5
    expect(h).toBe('a461618201026166f4616ef66174f5');
  });
});
