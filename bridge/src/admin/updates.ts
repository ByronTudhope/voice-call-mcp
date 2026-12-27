import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { config } from '../config.ts';
import { readDocument, saveDocument } from '../store.ts';
import { maintenanceLocked } from '../maintenance.ts';

const track = z.enum(['stable', 'beta', 'development']);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const status = z.object({
  checked_at: z.iso.datetime({ offset: true }), track,
  current: z.string().max(100), revision: z.string().regex(/^(?:sha256:[0-9a-f]{64}|[0-9a-f]{40})$/).nullable(),
  target: z.string().max(100), target_revision: sha,
});
export const updateTrack = () => track.catch('stable').parse(process.env.UPDATE_TRACK);

function hostCheck() {
  try {
    return status.parse(JSON.parse(readFileSync(join(config.dataDir, 'update-status.json'), 'utf8')));
  } catch { return null; }
}

export function lastUpdateCheck() {
  const host = hostCheck();
  const saved = status.safeParse(readDocument('update-check'));
  if (!saved.success || saved.data.track !== updateTrack() ||
      (host && Date.parse(host.checked_at) >= Date.parse(saved.data.checked_at))) return host;
  return saved.data;
}

async function github(path: string): Promise<unknown> {
  const result = await fetch('https://api.github.com/repos/ByronTudhope/voice-call-mcp/' + path, {
    headers: { Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) throw new Error();
  return result.json();
}

// Match scripts/update.py. Checking never launches a process or installs code.
export async function checkUpdates(get = github) {
  const channel = updateTrack();
  let target: string = channel, revision: string;
  if (channel === 'development') {
    revision = z.object({ commit: z.object({ sha }) }).parse(await get('branches/development')).commit.sha;
    const runs = z.object({ workflow_runs: z.array(z.object({
      head_sha: sha, head_branch: z.string(), event: z.string(), conclusion: z.string().nullable(),
    })) }).parse(await get('actions/workflows/ci.yml/runs?branch=development&head_sha=' + revision + '&event=push&status=success'));
    if (!runs.workflow_runs.some(r => r.head_sha === revision && r.head_branch === channel &&
        r.event === 'push' && r.conclusion === 'success')) return { message: 'The newest development build is still awaiting a passing test run.' };
  } else {
    const releases = z.array(z.object({ tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean() }))
      .parse(await get('releases?per_page=100'));
    const beta = channel === 'beta';
    const tags = releases.filter(r => !r.draft && r.prerelease === beta && r.tag_name.includes('-beta') === beta)
      .map(r => r.tag_name).filter(t => /^v\d+\.\d+\.\d+(?:-beta(?:[.-]\d+)?)?$/.test(t))
      .sort((a, b) => b.replace('-beta-', '-beta.').localeCompare(a.replace('-beta-', '-beta.'), 'en', { numeric: true }));
    if (!tags.length) return { message: 'There are no published releases on this channel yet.' };
    target = tags[0];
    revision = z.object({ sha }).parse(await get('commits/' + target)).sha;
  }
  const host = hostCheck();
  const update = status.parse({
    checked_at: new Date().toISOString(), track: channel, current: host?.current ?? 'local',
    revision: host?.revision ?? null, target, target_revision: revision,
  });
  if (!maintenanceLocked()) saveDocument('update-check', JSON.stringify(update));
  return { update };
}
