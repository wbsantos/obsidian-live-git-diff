import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { App, TFile } from 'obsidian';
import { resolveRepository } from '../src/repository.ts';
import { createChange, getRepositoryStatus } from '../src/repositoryManager.ts';

for (const colocate of [true, false]) for (const mode of ['all', 'subset', 'failure'] as const)
  test('JJ large selected changes: ' + mode + ' (colocated=' + colocate + ')', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgd-jj-large-'));
    const previousConfig = process.env.JJ_CONFIG;
    const jj = (...args: string[]) => execFileSync('jj', ['--no-pager', '--color=never', '--config',
      'git.abandon-unreachable-commits=false', '-R', dir, ...args],
      { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    try {
      execFileSync('jj', ['git', 'init', ...(colocate ? [] : ['--no-colocate']), dir], { windowsHide: true, stdio: 'pipe' });
      const config = path.join(dir, '.jj', 'large-selection-config.toml');
      fs.writeFileSync(config, '[user]\nname = "QA"\nemail = "qa@localhost"\n');
      process.env.JJ_CONFIG = config;
      const oldDir = 'antes/Documentos [originais]';
      const newDir = 'depois/Histórias [revisão]';
      fs.mkdirSync(path.join(dir, oldDir), { recursive: true });
      fs.mkdirSync(path.join(dir, newDir), { recursive: true });
      const names = Array.from({ length: 320 }, (_, i) => 'História [' + i + '] - revisão do processo ' + 'a'.repeat(40) + '.md');
      for (const [i, name] of names.entries()) fs.writeFileSync(path.join(dir, oldDir, name), 'Unique note ' + i + '\n');
      for (const name of ['modified.md', 'deleted.md', 'unselected.md']) fs.writeFileSync(path.join(dir, name), 'Base ' + name + '\n');
      jj('commit', '-m', 'Base');
      for (const name of names) fs.renameSync(path.join(dir, oldDir, name), path.join(dir, newDir, name));
      fs.writeFileSync(path.join(dir, 'modified.md'), 'Reviewed modification\n');
      fs.unlinkSync(path.join(dir, 'deleted.md'));
      fs.writeFileSync(path.join(dir, newDir, 'added [note].md'), 'Reviewed addition\n');
      const unselected = mode === 'all' ? [] : ['unselected.md', newDir + '/não selecionado.md'];
      for (const name of unselected) fs.writeFileSync(path.join(dir, name), 'Keep pending: ' + name + '\n');
      if (mode === 'failure') fs.appendFileSync(config, '\n[revset-aliases]\n"immutable_heads()" = "@-"\n');
      const app = { vault: { adapter: { getFullPath: (p: string) => path.join(dir, p) } } } as unknown as App;
      const ctx = await resolveRepository(app, { path: newDir + '/' + names[0] } as TFile);
      const status = await getRepositoryStatus(ctx);
      const selected = status.files.filter(file => !unselected.includes(file.path));
      const filesets = selected.flatMap(file => [file.path, ...(file.status === 'R' ? [file.oldPath!] : [])])
        .map(value => 'root-file:' + JSON.stringify(value)).join(' | ');
      assert.ok(filesets.length > 48_000, 'exercise more than two command-line batches');
      assert.equal(selected.filter(file => file.status === 'R').length, names.length);
      const before = jj('--ignore-working-copy', 'log', '-G', '-r', '@', '-T', 'commit_id');
      const changeId = jj('--ignore-working-copy', 'log', '-G', '-r', '@', '-T', 'change_id');
      const operation = jj('--ignore-working-copy', 'op', 'log', '-G', '-n', '1', '-T', 'id');
      if (mode === 'failure') {
        await assert.rejects(createChange(ctx, selected.map(file => file.path), 'Reviewed move', status.token), /immutable/);
        assert.equal(jj('--ignore-working-copy', 'log', '-G', '-r', '@', '-T', 'commit_id'), before);
        assert.equal(jj('--ignore-working-copy', 'op', 'log', '-G', '-n', '1', '-T', 'id'), operation,
          'a failed prepared batch must not update the visible operation log');
        assert.deepEqual((await getRepositoryStatus(ctx)).files, status.files);
      } else {
        await createChange(ctx, selected.map(file => file.path), 'Reviewed move', status.token);
        assert.deepEqual((await getRepositoryStatus(ctx)).files.map(file => file.path).sort(), [...unselected].sort());
        assert.equal(jj('--ignore-working-copy', 'log', '-G', '-r', '@-', '-T', 'description'), 'Reviewed move');
        assert.equal(jj('--ignore-working-copy', 'log', '-G', '-r', '@-', '-T', 'change_id'), changeId);
        assert.equal(jj('--ignore-working-copy', 'log', '-G', '-r', 'all() ~ root()', '-T', 'commit_id ++ "\\n"').split(/\r?\n/).length,
          3, 'all selected batches must produce one finalized change and one working copy');
        assert.equal(jj('--ignore-working-copy', 'file', 'show', '-r', '@-', '--', 'root-file:' + JSON.stringify(newDir + '/' + names[0])), 'Unique note 0');
      }
      assert.equal(jj('--ignore-working-copy', 'diff', '--from', before, '--to', '@', '--summary'), '', 'preserve the complete working-copy tree');
      assert.equal(fs.readFileSync(path.join(dir, newDir, names[319]), 'utf8'), 'Unique note 319\n');
      for (const name of unselected) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), 'Keep pending: ' + name + '\n');
    } finally {
      if (previousConfig === undefined) delete process.env.JJ_CONFIG; else process.env.JJ_CONFIG = previousConfig;
      assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep));
      assert.ok(path.basename(dir).startsWith('lgd-jj-large-'));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
