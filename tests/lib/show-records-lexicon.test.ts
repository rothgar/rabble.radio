// tests/lib/show-records-lexicon.test.ts
//
// Verifies the two record lexicons added for show follows (issue #978) are
// well-formed and that the records the builders produce validate against them:
//   - radio.rabble.show              (the show, in the host's repo)
//   - radio.rabble.show.subscription  (the follower's follow record)

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlobRef, Lexicons, parseLexiconDoc } from '@atproto/lexicon';
import {
  SHOW_RECORD_NSID,
  SHOW_SUBSCRIPTION_NSID,
  buildShowRecord,
  buildShowSubscription,
} from '@/lib/show-records';

const LEXICON_DIR = join(__dirname, '..', '..', 'lexicons');

// A syntactically valid CID (the same one recording-lexicon.test.ts uses).
const CID = 'bafyreie5cz5vcfwsx2wxzvqglpqzyyr4lnvxrfm2w2apxdpdqcngozv2vu';

function loadLexicon(file: string) {
  return parseLexiconDoc(JSON.parse(readFileSync(join(LEXICON_DIR, file), 'utf8')));
}

describe('radio.rabble.show lexicon', () => {
  const lexicons = new Lexicons([loadLexicon('radio.rabble.show.json')]);

  it('accepts the record buildShowRecord builds', () => {
    const record = buildShowRecord({
      name: 'My Show',
      description: 'A show about things',
      url: 'https://rabble.rodeo/show/sp1',
      iconCid: CID,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    // The validator checks the blob field with `instanceof BlobRef`, so wrap
    // the CID in a BlobRef the same way the PDS runtime does.
    record.icon = BlobRef.fromJsonRef({ cid: CID, mimeType: 'image/png' });
    expect(() => lexicons.assertValidRecord(SHOW_RECORD_NSID, record)).not.toThrow();
  });

  it('accepts a minimal record (name, url, createdAt)', () => {
    const record = buildShowRecord({
      name: 'My Show',
      url: 'https://rabble.rodeo/show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(() => lexicons.assertValidRecord(SHOW_RECORD_NSID, record)).not.toThrow();
  });

  it('rejects a record missing a required field', () => {
    const record = buildShowRecord({
      name: 'My Show',
      url: 'https://rabble.rodeo/show/sp1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    delete (record as Record<string, unknown>).url;
    expect(() => lexicons.assertValidRecord(SHOW_RECORD_NSID, record)).toThrow();
  });

  it('rejects a record with the wrong $type', () => {
    const record = {
      ...buildShowRecord({
        name: 'My Show',
        url: 'https://rabble.rodeo/show/sp1',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
      $type: 'radio.rabble.show.subscription',
    };
    expect(() => lexicons.assertValidRecord(SHOW_RECORD_NSID, record)).toThrow();
  });
});

describe('radio.rabble.show.subscription lexicon', () => {
  const lexicons = new Lexicons([loadLexicon('radio.rabble.show.subscription.json')]);

  it('accepts the record buildShowSubscription builds', () => {
    const record = buildShowSubscription(
      'at://did:plc:h/radio.rabble.show/sp1',
      '2026-01-01T00:00:00.000Z'
    );
    expect(() => lexicons.assertValidRecord(SHOW_SUBSCRIPTION_NSID, record)).not.toThrow();
  });

  it('rejects a record missing a required field', () => {
    const record = buildShowSubscription(
      'at://did:plc:h/radio.rabble.show/sp1',
      '2026-01-01T00:00:00.000Z'
    );
    delete (record as Record<string, unknown>).show;
    expect(() => lexicons.assertValidRecord(SHOW_SUBSCRIPTION_NSID, record)).toThrow();
  });

  it('rejects a record with the wrong $type', () => {
    const record = {
      ...buildShowSubscription('at://did:plc:h/radio.rabble.show/sp1', '2026-01-01T00:00:00.000Z'),
      $type: 'radio.rabble.show',
    };
    expect(() => lexicons.assertValidRecord(SHOW_SUBSCRIPTION_NSID, record)).toThrow();
  });
});
