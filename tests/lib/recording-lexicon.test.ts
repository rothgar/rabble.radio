// tests/lib/recording-lexicon.test.ts
//
// Verifies the two record lexicons a PDS copy writes (issue #924) are
// well-formed and that the records the builders produce validate against them:
//   - community.lexicon.media.audio.recording  (the shared audio record)
//   - radio.rabble.show.recording              (rabble's sidecar)

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlobRef, Lexicons, parseLexiconDoc } from '@atproto/lexicon';
import {
  SHARED_AUDIO_RECORD_NSID,
  RECORDING_SIDECAR_NSID,
  buildSharedAudioRecord,
  buildRecordingSidecar,
} from '@/lib/recording-pds';

const LEXICON_DIR = join(__dirname, '..', '..', 'lexicons');

function loadLexicon(file: string) {
  return parseLexiconDoc(
    JSON.parse(readFileSync(join(LEXICON_DIR, file), 'utf8'))
  );
}

// A syntactically valid CID (the same one atproto.test.ts uses for fixtures).
const CID = 'bafyreie5cz5vcfwsx2wxzvqglpqzyyr4lnvxrfm2w2apxdpdqcngozv2vu';

describe('community.lexicon.media.audio.recording lexicon', () => {
  const lexicons = new Lexicons([
    loadLexicon('community.lexicon.media.audio.recording.json'),
  ]);

  function sharedRecord(overrides: Record<string, unknown> = {}) {
    const record = buildSharedAudioRecord({
      title: 'My show',
      audioCid: CID,
      durationSeconds: 3600,
      contributors: [{ displayName: 'Host', did: 'did:plc:host123', role: 'host' }],
      recordedAt: '2026-01-01T18:00:00.000Z',
      createdAt: '2026-01-01T19:00:00.000Z',
      ...overrides,
    });
    // The validator checks the blob field with `instanceof BlobRef` (the shape
    // the PDS runtime uses), so wrap the CID in a BlobRef the same way.
    return {
      ...record,
      audio: BlobRef.fromJsonRef({ cid: CID, mimeType: 'audio/mp4' }),
    };
  }

  it('accepts the record buildSharedAudioRecord builds', () => {
    expect(() =>
      lexicons.assertValidRecord(SHARED_AUDIO_RECORD_NSID, sharedRecord())
    ).not.toThrow();
  });

  it('accepts a published record with audioUrl and publishedAt', () => {
    const record = sharedRecord();
    (record as Record<string, unknown>).audioUrl =
      'https://rabble.rodeo/api/recordings/abc/audio?src=pds';
    (record as Record<string, unknown>).publishedAt =
      '2026-01-02T10:00:00.000Z';
    expect(() =>
      lexicons.assertValidRecord(SHARED_AUDIO_RECORD_NSID, record)
    ).not.toThrow();
  });

  it('accepts a record with transcripts and chapters', () => {
    const record = sharedRecord();
    (record as Record<string, unknown>).transcripts = [
      {
        lang: 'en',
        uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
        mimeType: 'application/json',
      },
      {
        lang: 'en',
        uri: 'https://rabble.rodeo/api/recordings/rec1/transcript?format=vtt',
        mimeType: 'text/vtt',
      },
    ];
    (record as Record<string, unknown>).chapters = [
      { startMs: 0, title: 'Intro' },
      { startMs: 60000, title: 'Main topic' },
    ];
    expect(() =>
      lexicons.assertValidRecord(SHARED_AUDIO_RECORD_NSID, record)
    ).not.toThrow();
  });

  it('rejects a record missing a required field', () => {
    const record = sharedRecord();
    delete (record as Record<string, unknown>).title;
    expect(() =>
      lexicons.assertValidRecord(SHARED_AUDIO_RECORD_NSID, record)
    ).toThrow();
  });

  it('rejects a record with the wrong $type', () => {
    const record = {
      ...sharedRecord(),
      $type: 'community.lexicon.media.audio.episode',
    };
    expect(() =>
      lexicons.assertValidRecord(SHARED_AUDIO_RECORD_NSID, record)
    ).toThrow();
  });
});

describe('radio.rabble.show.recording lexicon', () => {
  const lexicons = new Lexicons([
    loadLexicon('radio.rabble.show.recording.json'),
  ]);

  const sidecar = () =>
    buildRecordingSidecar({
      recordingUri:
        'at://did:plc:host123/community.lexicon.media.audio.recording/3jzfcijpj2z2a',
      spaceId: 'space123',
      createdAt: '2026-01-01T19:00:00.000Z',
    });

  it('accepts the record buildRecordingSidecar builds', () => {
    expect(() =>
      lexicons.assertValidRecord(RECORDING_SIDECAR_NSID, sidecar())
    ).not.toThrow();
  });

  it('rejects a record missing a required field', () => {
    const record = { ...sidecar() };
    delete record.recording;
    expect(() =>
      lexicons.assertValidRecord(RECORDING_SIDECAR_NSID, record)
    ).toThrow();
  });

  it('rejects a record with the wrong $type', () => {
    const record = { ...sidecar(), $type: 'radio.rabble.show.episode' };
    expect(() =>
      lexicons.assertValidRecord(RECORDING_SIDECAR_NSID, record)
    ).toThrow();
  });
});
