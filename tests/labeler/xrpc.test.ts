import { describe, it, expect } from 'vitest';
import {
  encodeSubscribeFrame,
  encodeErrorFrame,
  toAtprotoLabel,
  toLabelJson,
  queryResponse,
} from '../../labeler/src/xrpc.js';
import { drislEncode } from '../../labeler/src/cbor.js';
import type { StoredLabel } from '../../labeler/src/store.js';

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
};

const LABEL: StoredLabel = {
  seq: 7,
  src: 'at://did:plc:abc/app.bsky.feed.post/3abc',
  val: 'music',
  cts: '2026-01-01T00:00:00.000Z',
  neg: false,
  sig: 'c2ln', // base64url of "sig"
};
const LABELER_DID = 'did:plc:labeler';

describe('subscribeLabels frame encoding', () => {
  it('encodeSubscribeFrame is the {op:1,t:"#labels"} header followed by {seq,labels}', () => {
    const atproto = toAtprotoLabel(LABEL, LABELER_DID);
    const frame = encodeSubscribeFrame(7, [atproto]);

    // Reconstruct the expected frame from its two CBOR parts and compare
    // byte-for-byte: header {op:1, t:"#labels"} then body {seq, labels}.
    const expected = concat(
      drislEncode({ op: 1, t: '#labels' }),
      drislEncode({ seq: 7, labels: [atproto] }),
    );
    expect(Buffer.from(frame).equals(Buffer.from(expected))).toBe(true);
  });

  it('frame carries the label value in its body', () => {
    const atproto = toAtprotoLabel(LABEL, LABELER_DID);
    const frame = encodeSubscribeFrame(7, [atproto]);
    // The header is a fixed prefix; the label value must appear in the body.
    const header = drislEncode({ op: 1, t: '#labels' });
    expect(Buffer.from(frame.subarray(0, header.length)).equals(Buffer.from(header))).toBe(true);
    expect(new TextDecoder().decode(frame)).toContain('music');
  });
});

describe('subscribeLabels error frame', () => {
  it('encodeErrorFrame is the {op:-1} header followed by {error, message}', () => {
    const frame = encodeErrorFrame('FutureCursor', 'Cursor is in the future');
    const expected = concat(
      drislEncode({ op: -1 }),
      drislEncode({ error: 'FutureCursor', message: 'Cursor is in the future' }),
    );
    expect(Buffer.from(frame).equals(Buffer.from(expected))).toBe(true);
  });

  it('encodeErrorFrame omits the message when none is given', () => {
    const frame = encodeErrorFrame('FutureCursor');
    const expected = concat(drislEncode({ op: -1 }), drislEncode({ error: 'FutureCursor' }));
    expect(Buffer.from(frame).equals(Buffer.from(expected))).toBe(true);
  });
});

describe('label JSON shaping', () => {
  it('toAtprotoLabel maps a stored label to the wire form (ver 1, neg false)', () => {
    const out = toAtprotoLabel(LABEL, LABELER_DID);
    expect(out.src).toBe(LABELER_DID);
    expect(out.uri).toBe(LABEL.src);
    expect(out.val).toBe('music');
    expect(out.cts).toBe(LABEL.cts);
    expect(out.ver).toBe(1);
    expect(out.neg).toBe(false);
    // The stored base64url signature is decoded back to its raw bytes.
    expect(Buffer.from(out.sig).toString('utf8')).toBe('sig');
  });

  it('toAtprotoLabel carries a negation label through to the wire (neg true)', () => {
    const retraction: StoredLabel = { ...LABEL, neg: true };
    const out = toAtprotoLabel(retraction, LABELER_DID);
    expect(out.neg).toBe(true);
    expect(toLabelJson(out).neg).toBe(true);
  });

  it('toLabelJson encodes sig as an XRPC bytes field ({"$bytes": ...})', () => {
    const atproto = toAtprotoLabel(LABEL, LABELER_DID);
    const json = toLabelJson(atproto);
    // A `bytes` field is serialised as {"$bytes": "<standard base64>"}.
    expect(json.sig).toEqual({ $bytes: Buffer.from(atproto.sig).toString('base64') });
    expect(json.ver).toBe(1);
    expect(json.neg).toBe(false);
  });

  it('queryResponse maps labels to JSON and carries the cursor as a string', () => {
    const atproto = toAtprotoLabel(LABEL, LABELER_DID);
    const res = queryResponse([atproto], 42);
    expect(res.cursor).toBe('42');
    expect(res.labels).toHaveLength(1);
    expect(res.labels[0].sig).toEqual({ $bytes: Buffer.from(atproto.sig).toString('base64') });
  });
});
