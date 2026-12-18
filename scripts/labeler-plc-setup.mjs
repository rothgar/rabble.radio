#!/usr/bin/env node
// scripts/labeler-plc-setup.mjs
//
// Turns the labeler's Bluesky account into an atproto labeler: adds the
// `#atproto_label` signing key and the `#atproto_labeler` service endpoint to
// its DID document (a PLC operation), then publishes the
// `app.bsky.labeler.service` record with scripts/labeler-publish-service.mjs.
//
// Run by the account owner in a terminal: it asks for the account password
// (not an app password; PLC operations need a full session) and for the code
// the PDS emails to the account.
//
//   node scripts/labeler-plc-setup.mjs did:key:zQ3s...
//
// The did:key is the public half of LABELER_PRIVATE_KEY.
//
// Optional env:
//   LABELER_DID  default did:plc:zwgoyedb6ciomgjut2anmd4t
//   LABELER_URL  default https://labeler.rabble.radio
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DID = process.env.LABELER_DID || 'did:plc:zwgoyedb6ciomgjut2anmd4t';
const ENDPOINT = (process.env.LABELER_URL || 'https://labeler.rabble.radio').replace(/\/+$/, '');
const KEY = process.argv[2] || '';

if (!/^did:key:zQ3s[1-9A-HJ-NP-Za-km-z]+$/.test(KEY)) {
  console.error('Pass the labeler public key as a secp256k1 did:key (did:key:zQ3s...).');
  process.exit(1);
}

function ask(question, { hidden = false } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    rl._writeToOutput = (s) => {
      if (s.startsWith(question)) rl.output.write(question);
    };
  }
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function xrpc(pds, method, { token, body } = {}) {
  const res = await fetch(`${pds}/xrpc/${method}`, {
    method: 'POST',
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(`${method}: ${res.status} ${data.error ?? ''} ${data.message ?? ''}`.trim());
    err.code = data.error;
    throw err;
  }
  return data;
}

async function plcData() {
  const res = await fetch(`https://plc.directory/${DID}/data`);
  if (!res.ok) throw new Error(`plc.directory: ${res.status}`);
  return res.json();
}

const current = await plcData();
const pds = current.services?.atproto_pds?.endpoint;
if (!pds) throw new Error(`${DID} has no atproto_pds service`);
const handle = (current.alsoKnownAs?.[0] ?? DID).replace('at://', '');
console.log(`Labeler account: ${handle} (${DID}) on ${pds}`);

if (
  current.verificationMethods?.atproto_label === KEY &&
  current.services?.atproto_labeler?.endpoint === ENDPOINT
) {
  console.log('The DID document already has this label key and endpoint.');
}

const password = await ask(`Password for ${handle}: `, { hidden: true });
let session;
try {
  session = await xrpc(pds, 'com.atproto.server.createSession', {
    body: { identifier: DID, password },
  });
} catch (err) {
  if (err.code !== 'AuthFactorTokenRequired') throw err;
  const authFactorToken = await ask('Sign-in code from the email Bluesky just sent: ');
  session = await xrpc(pds, 'com.atproto.server.createSession', {
    body: { identifier: DID, password, authFactorToken },
  });
}
if (session.did !== DID) throw new Error(`Signed in as ${session.did}, expected ${DID}`);

if (
  current.verificationMethods?.atproto_label !== KEY ||
  current.services?.atproto_labeler?.endpoint !== ENDPOINT
) {
  await xrpc(pds, 'com.atproto.identity.requestPlcOperationSignature', { token: session.accessJwt });
  const code = await ask('PLC confirmation code from the email Bluesky just sent: ');
  const { operation } = await xrpc(pds, 'com.atproto.identity.signPlcOperation', {
    token: session.accessJwt,
    body: {
      token: code,
      rotationKeys: current.rotationKeys,
      alsoKnownAs: current.alsoKnownAs,
      verificationMethods: { ...current.verificationMethods, atproto_label: KEY },
      services: {
        ...current.services,
        atproto_labeler: { type: 'AtprotoLabeler', endpoint: ENDPOINT },
      },
    },
  });
  await xrpc(pds, 'com.atproto.identity.submitPlcOperation', {
    token: session.accessJwt,
    body: { operation },
  });
  const after = await plcData();
  if (
    after.verificationMethods?.atproto_label !== KEY ||
    after.services?.atproto_labeler?.endpoint !== ENDPOINT
  ) {
    throw new Error('plc.directory does not show the new label key and endpoint yet');
  }
  console.log('DID document updated: #atproto_label key and #atproto_labeler endpoint are set.');
}

console.log('Publishing the app.bsky.labeler.service record...');
const publish = spawnSync(process.execPath, [join(HERE, 'labeler-publish-service.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, ATPROPO_PASSWORD: password, ATPROPO_PDS: pds, ATPROPO_HANDLE: DID },
});
process.exit(publish.status ?? 1);
