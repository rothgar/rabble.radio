// scripts/lib/deploy-changes.mjs
//
// deploy.yml's "What changed" step: which commit to diff the current push
// against, and which jobs the changed files mean must run. Split out of the
// workflow so the decision in pickDiffBase (the actual fix for #349) has a
// test: a push's own parent is not a safe diff base when a concurrency
// group cancelled an earlier, still-undeployed run for that parent, so the
// base is the last run that actually succeeded, falling back to the push's
// own parent only when no successful run is known. `isAncestor(ref)` must
// check that `ref` is actually an ancestor of the push being diffed, not
// merely that the commit exists locally — a shared checkout (fetch-depth: 0)
// holds every branch's history, so a successful run's sha from another
// branch can otherwise pass as if it were on this one.

export function pickDiffBase({ lastSuccessfulSha, before, isAncestor }) {
  if (lastSuccessfulSha && isAncestor(lastSuccessfulSha)) return lastSuccessfulSha;
  if (before && isAncestor(before)) return before;
  return null;
}

export function classifyChanges(files) {
  let web = false;
  let android = false;
  let ios = false;
  let labeler = false;
  for (const f of files) {
    if (f.startsWith('android/')) android = true;
    else if (f.startsWith('ios/')) ios = true;
    else if (f === '.github/workflows/deploy.yml') {
      web = true;
      android = true;
      ios = true;
      labeler = true;
    } else if (f.startsWith('labeler/') || f.startsWith('scripts/labeler-')) {
      // The labeler is a separate Worker with its own D1 database; only its
      // own files (and its scripts/) trigger a labeler deploy, not the web app.
      labeler = true;
    } else if (/^(docs|kanban|redesign|\.discobox|\.claude)\//.test(f) || f.endsWith('.md')) {
      // docs-only change: no deploy needed
    } else web = true;
  }
  return { web, android, ios, labeler };
}
