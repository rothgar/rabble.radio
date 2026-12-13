// tests/lib/recording-lexicon.test.ts
//
// Verifies the `radio.rabble.show.recording` lexicon
// (lexicons/radio.rabble.show.recording.json) is a well-formed lexicon
// document and that the record `buildRecordingRecord` produces validates
// against it.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlobRef, Lexicons, parseLexiconDoc } from '@atproto/lexicon';
import { buildRecordingRecord } from '@/lib/atproto';

const LEXICON_PATH = join(
  __dirname,
  '..',
  '..',
  'lexicons',
  'radio.rabble.show.recording.json',
);

const lexiconDoc = parseLexiconDoc(JSON.parse(readFileSync(LEXICON_PATH, 'utf8')));

// A syntactically valid CID (the same one atproto.test.ts uses for fixtures).
const CID = 'bafyreie5cz5vcfwsx2wxzvqglpqzyyr4lnvxrfm2w2apxdpdqcngozv2vu';

const input = {
  blobCid: CID,
  title: 'My show',
  hostDid: 'did:plc:host123',
  spaceId: 'space123',
  recordedAt: '2026-01-01T18:00:00.000Z',
};

// The validator checks the blob field with `instanceof BlobRef` (the shape
// the PDS runtime uses), so wrap the CID in a BlobRef the same way.
function recordingRecord(): Record<string, unknown> {
  return {
    ...buildRecordingRecord(input),
    blob: BlobRef.fromJsonRef({ cid: CID, mimeType: 'video/mp4' }),
  };
}

describe('radio.rabble.show.recording lexicon', () => {
  const lexicons = new Lexicons([lexiconDoc]);

  it('accepts the record buildRecordingRecord builds', () => {
    expect(() =>
      lexicons.assertValidRecord(
        'radio.rabble.show.recording',
        recordingRecord()
      )
    ).not.toThrow();
  });

  it('rejects a record missing a required field', () => {
    const record = recordingRecord();
    delete record.title;
    expect(() =>
      lexicons.assertValidRecord('radio.rabble.show.recording', record)
    ).toThrow();
  });

  it('rejects a record with the wrong $type', () => {
    const record = { ...recordingRecord(), $type: 'radio.rabble.show.episode' };
    expect(() =>
      lexicons.assertValidRecord('radio.rabble.show.recording', record)
    ).toThrow();
  });
});
