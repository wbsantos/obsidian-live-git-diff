import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { App, TFile } from 'obsidian';
import { evolution, repositoryHead, repositoryLog, resolveRepository, snapshotNote, snapshotWorkspace } from '../src/repository.ts';
import { createChange, getRepositoryStatus } from '../src/repositoryManager.ts';
import { HistoryCache, HistoryController } from '../src/history.ts';

function fixture(backend: 'git' | 'jj') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgd-history-regression-'));
  const run = (binary: string, args: string[]) => execFileSync(binary, args, { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  const git = (...args: string[]) => run('git', args);
  const jj = (...args: string[]) => run('jj', ['--ignore-working-copy', '--no-pager', '--color=never', ...args]);
  const write = (file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
  git('init', '-q'); git('config', 'user.name', 'QA'); git('config', 'user.email', 'qa@localhost');
  git('config', 'commit.gpgsign', 'false'); git('config', 'core.autocrlf', 'false');
  write('note.md', 'original\n'); write('other.md', 'other\n'); git('add', '.'); git('commit', '-qm', 'Original Git commit');
  const imported = git('rev-parse', 'HEAD');
  if (backend === 'jj') { run('jj', ['git', 'init']); jj('config', 'set', '--repo', 'user.name', 'QA'); jj('config', 'set', '--repo', 'user.email', 'qa@localhost'); }
  const app = { vault: { adapter: { getFullPath: (rel: string) => path.join(dir, rel) } } } as unknown as App;
  const context = () => resolveRepository(app, { path: 'note.md' } as TFile);
  const cleanup = () => { assert.equal(path.dirname(dir), os.tmpdir()); assert.ok(path.basename(dir).startsWith('lgd-history-regression-')); fs.rmSync(dir, { recursive: true, force: true }); };
  return { dir, git, jj, write, imported, context, cleanup };
}

for (const backend of ['git', 'jj'] as const) test(`clean file combines Workcopy and HEAD; edits restore distinct versions (${backend})`, async () => {
  const f = fixture(backend);
  try {
    const ctx = await f.context();
    const clean = await repositoryLog(ctx, await repositoryHead(ctx), 30);
    assert.equal(clean.length, 1);
    assert.equal(clean[0].kind, 'workcopy');
    assert.equal(clean[0].headCommit?.sha, f.imported);
    assert.equal(clean[0].headCommit?.subject, 'Original Git commit');
    f.write('note.md', 'changed\n');
    const dirty = await repositoryLog(ctx, await repositoryHead(ctx), 30);
    assert.equal(dirty[0].headCommit, undefined);
    assert.equal(dirty[1].sha, f.imported);
    f.write('note.md', 'original\n');
    const restored = await repositoryLog(ctx, await repositoryHead(ctx), 30);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].headCommit?.sha, f.imported);
  } finally { f.cleanup(); }
});

test('imported Git commits have no JJ operation but their evolution remains readable', async () => {
  const f = fixture('jj');
  try {
    const ctx = await f.context();
    const log = await repositoryLog(ctx, await repositoryHead(ctx), 30);
    const result = await evolution(ctx, log[0].headCommit!, 30);
    assert.deepEqual(result, { commits: [], hasMore: false });
    // Description-only rewrites also visit the imported predecessor, without adding a duplicate note version.
    f.jj('--ignore-immutable', 'describe', '-r', f.imported, '-m', 'Updated description');
    const sha = f.jj('log', '-G', '-r', '@-', '-T', 'commit_id');
    const rewritten = await evolution(ctx, { ...log[0].headCommit!, sha }, 30);
    assert.deepEqual(rewritten, { commits: [], hasMore: false });
  } finally { f.cleanup(); }
});

for (const partial of [false, true]) test(`merged Workcopy and HEAD retain earlier JJ snapshots after creating a change (partial=${partial})`, async () => {
  const f = fixture('jj');
  try {
    const ctx = await f.context();
    for (const text of ['one\n', 'two\n', 'three\n']) {
      f.write('note.md', text);
      await snapshotWorkspace(ctx);
    }
    if (partial) f.write('other.md', 'still pending\n');
    await createChange(ctx, ['note.md'], 'Reviewed note', (await getRepositoryStatus(ctx)).token);
    const log = await repositoryLog(ctx, await repositoryHead(ctx), 30);
    const wc = log[0], merged = wc.headCommit;
    assert.ok(merged);
    const result = await evolution(ctx, wc, 30, undefined, 'three\n');
    const texts = result.commits.filter(c => !c.absent).map(c => f.jj('file', 'show', '-r', c.sha, c.path));
    assert.ok(texts.includes('two'), `missing second snapshot: ${texts}`);
    assert.ok(texts.includes('one'), `missing first snapshot: ${texts}`);
    assert.ok(result.commits.every(c => c.sha !== merged.sha && c.sha !== wc.currentSha && c.groupId === 'workcopy'));
    const unsaved = await evolution(ctx, wc, 30, undefined, 'unsaved live edit\n');
    assert.ok(unsaved.commits.some(c => c.sha === wc.currentSha));
    assert.ok(unsaved.commits.every(c => c.sha !== merged.sha));
    let limit = 1, page = await evolution(ctx, wc, limit, undefined, 'three\n');
    while (page.hasMore && limit < 30) page = await evolution(ctx, wc, ++limit, undefined, 'three\n');
    assert.deepEqual(page.commits.map(c => c.sha), result.commits.map(c => c.sha));
    assert.equal(page.hasMore, false);

    const cache = new HistoryCache();
    const panel = partial ? null : new HistoryController(cache, async () => ctx, () => 30, () => {},
      async () => fs.readFileSync(path.join(f.dir, 'note.md'), 'utf8'));
    if (panel) {
      await panel.setFile({ path: 'note.md', name: 'note.md' });
      assert.ok(panel.state.expanded?.workcopy?.commits.some(c => c.sha === result.commits[0].sha));
      panel.setSelection(['workcopy', result.commits[0].sha]);
    }
    f.write('note.md', 'new edit\n');
    const dirty = await repositoryLog(ctx, await repositoryHead(ctx), 30);
    assert.equal(dirty[0].headCommit, undefined);
    assert.equal(dirty[1].sha, merged.sha);
    const older = await evolution(ctx, dirty[1], 30);
    assert.ok(older.commits.some(c => f.jj('file', 'show', '-r', c.sha, c.path) === 'two'));
    if (panel) {
      await panel.refresh();
      assert.equal(panel.state.selected.find(c => c.snapshot)?.groupId, merged.sha);
      assert.ok(panel.state.expanded?.[merged.sha]?.commits.some(c => c.sha === result.commits[0].sha));
      f.write('note.md', 'three\n');
      await panel.refresh();
      assert.equal(panel.state.entry?.commits[0].headCommit?.sha, merged.sha);
      assert.equal(panel.state.selected.find(c => c.snapshot)?.groupId, 'workcopy');
      assert.ok(panel.state.expanded?.workcopy?.commits.some(c => c.sha === result.commits[0].sha));
      const combined = panel.state.expanded!.workcopy!.commits.filter(c => !c.absent)
        .map(c => f.jj('file', 'show', '-r', c.sha, c.path));
      assert.ok(combined.includes('new edit'));
      assert.ok(combined.includes('two'));
      panel.dispose();
    }
    cache.dispose();
  } finally { f.cleanup(); }
});

test('automatic note snapshots skip unchanged content and unrelated workspace edits', async () => {
  const f = fixture('jj');
  try {
    const ctx = await f.context();
    const operation = () => f.jj('op', 'log', '-G', '-n', '1', '-T', 'id');
    const before = operation();
    f.write('other.md', 'unrelated edit\n');
    assert.equal(await snapshotNote(ctx), false);
    await repositoryHead(ctx);
    assert.equal(operation(), before);
    assert.equal(f.jj('file', 'show', '-r', '@', 'other.md'), 'other');
    f.write('note.md', 'changed\n');
    assert.equal(await snapshotNote(ctx), true);
    assert.equal(f.jj('file', 'show', '-r', '@', 'note.md'), 'changed');
    const saved = operation();
    assert.equal(await snapshotNote(ctx), false);
    await Promise.all([snapshotNote(ctx), snapshotNote(ctx)]);
    assert.equal(operation(), saved);
    const newContext = { ...ctx, rel: 'new.md', abs: path.join(f.dir, 'new.md') };
    f.write('new.md', '');
    assert.equal(await snapshotNote(newContext), true, 'new empty files must be snapshotted');
  } finally { f.cleanup(); }
});
