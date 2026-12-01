import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import type { GitContext } from '../src/git.ts';
import type { RepositoryRoute } from '../src/repositoryView.ts';

class TFile { path: string; constructor(path: string) { this.path = path; } get name() { return this.path.split('/').pop()!; } get extension() { return this.name.split('.').pop()!; } }
class TFolder { path: string; constructor(path: string) { this.path = path; } }
class MarkdownView {}
class PluginStub { app: unknown; constructor(app: unknown) { this.app = app; } }
class MenuStub {
  static latest: MenuStub;
  items: Array<{ title: string; disabled: boolean; click?: () => void }> = [];
  constructor() { MenuStub.latest = this; }
  addItem(callback: (item: unknown) => void) {
    const state: { title: string; disabled: boolean; click?: () => void } = { title: '', disabled: false };
    const item = { setTitle: (title: string) => { state.title = title; return item; }, setIcon: () => item,
      setDisabled: (disabled: boolean) => { state.disabled = disabled; return item; },
      onClick: (click: () => void) => { state.click = click; return item; } };
    callback(item); this.items.push(state);
  }
  addSeparator() {}
  showAtMouseEvent() {}
}
class TestElement {
  children: TestElement[] = [];
  attrs: Record<string, string>;
  cls: string;
  text: string;
  value = '';
  disabled = false;
  scrollTop = 0;
  oncontextmenu?: (event: any) => void;
  onclick?: () => void;
  onchange?: () => void;
  ownerDocument = { defaultView: { navigator: { clipboard: { writeText: async () => {} } } } };
  constructor(options: any = {}) { this.cls = options.cls || ''; this.text = options.text || ''; this.attrs = options.attr || {}; }
  createDiv(options?: any) { return this.add(options); }
  createEl(_tag: string, options?: any) { return this.add(options); }
  createSpan(options?: any) { return this.add(options); }
  add(options?: any) { const child = new TestElement(options); this.children.push(child); return child; }
  addEventListener() {}
  empty() { this.children = []; }
  setAttr(name: string, value: string) { this.attrs[name] = value; }
  removeAttribute(name: string) { delete this.attrs[name]; }
  find(cls: string): TestElement | undefined {
    return this.cls.split(' ').includes(cls) ? this : this.children.map(child => child.find(cls)).find(Boolean);
  }
}
interface Leaf {
  view: { getViewType(): string };
  type: string;
  isDeferred: boolean;
  getViewState(): { type: string };
  loadIfDeferred(): Promise<void>;
  setViewState(state: { type: string; active: boolean }): Promise<void>;
  detach(): void;
}
interface FileState { path: string; historicalHead?: string }
interface HistoryView {
  leaf: Leaf;
  getViewType(): string;
  controller: { state: { file: FileState | null } };
  setFile(file: TFile | null): Promise<void>;
  setHistoricalFile(file: string, context: GitContext, head: string): Promise<void>;
  updateNavigation(): void;
}
interface RepositoryView { leaf: Leaf; getViewType(): string; setRoute(route: RepositoryRoute): Promise<void>; updateNavigation(): void }
interface TestPlugin {
  updateActions(): void;
  openRepository(file?: TFile): Promise<void>;
  openChanges(file?: TFile): Promise<void>;
  navigateRepository(route: RepositoryRoute): Promise<void>;
  openHistory(file: TFile): Promise<void>;
  openRepositoryFile(context: GitContext, relative: string, revision?: string): Promise<void>;
  navigationBack(): void;
  navigationForward(): void;
  navigationState(): { back: boolean; forward: boolean };
}
interface PersistHost { settings: Record<string, unknown>; repositoryCache: { serialize(): unknown }; saveData(value: unknown): Promise<void> }
const notices: string[] = [];
const require = createRequire(import.meta.url);
const source = buildSync({ stdin: { contents: `export { default as Plugin } from './main.ts';
  export { GitHistoryView, HISTORY_VIEW_TYPE } from './historyView.ts'; export { GitRepositoryView, REPOSITORY_VIEW_TYPE } from './repositoryView.ts';
  export { registerFileMenus } from './contextMenus.ts';
  export { persistSettings, mergeSettings } from './settings.ts';`, resolveDir: fileURLToPath(new URL('../src/', import.meta.url)) },
bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', external: ['lgd:worker'] }).outputFiles[0].text;
const module = { exports: {} };
new Function('require', 'module', 'exports', source)((id: string) => id === 'obsidian'
  ? { Plugin: PluginStub, MarkdownView, TFile, TFolder, Menu: MenuStub, Component: class {}, ItemView: class {}, PluginSettingTab: class {},
    Modal: class {}, Setting: class {}, setIcon() {}, setTooltip() {}, Notice: class { constructor(message: string) { notices.push(message); } hide() {} } } : require(id), module, module.exports);
const { Plugin, GitHistoryView, GitRepositoryView, HISTORY_VIEW_TYPE, REPOSITORY_VIEW_TYPE, persistSettings, mergeSettings, registerFileMenus } = module.exports as {
  Plugin: new (app: unknown) => TestPlugin;
  GitHistoryView: { prototype: HistoryView }; GitRepositoryView: { prototype: RepositoryView };
  HISTORY_VIEW_TYPE: string; REPOSITORY_VIEW_TYPE: string;
  persistSettings(host: PersistHost): Promise<void>; mergeSettings(value: unknown): Record<string, unknown>;
  registerFileMenus(plugin: unknown, host: unknown): void;
};
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }

test('note header keeps file history and replaces Pending changes with repository history for that note', async () => {
  const actions: {icon:string;title:string;callback:()=>void}[]=[];
  const file=new TFile('Stories/note.md');
  const view=Object.assign(new MarkdownView(),{file,leaf:{},containerEl:{contains:()=>true},addAction(icon:string,title:string,callback:()=>void){
    actions.push({icon,title,callback});return {remove(){},addClass(){},setAttr(){}};
  }});
  const plugin=new Plugin({workspace:{getLeavesOfType:()=>[{view}]}});
  let opened:TFile|undefined;plugin.openRepository=async target=>{opened=target;};
  plugin.updateActions();
  assert.equal(actions.find(action=>action.title==='VCS History')?.icon,'history');
  assert.equal(actions.find(action=>action.title==='Repository history')?.icon,'git-branch');
  assert.equal(actions.some(action=>action.title==='Pending changes'),false);
  actions.find(action=>action.title==='Repository history')!.callback();await turn();
  assert.equal(opened,file);
});

test('repository history button follows navigation arrows in every applicable view', async () => {
  const context = { root: 'repo', abs: 'repo', rel: '', backend: 'jj' } as GitContext;
  const calls: RepositoryRoute[] = [];
  const repo = Object.assign(Object.create(GitRepositoryView.prototype), {
    contentEl: new TestElement(), closed: false, loading: false, mutating: false, state: null,
    host: {
      settings: { logLimit: 10 }, navigationBack() {}, navigationForward() {},
      navigationState: () => ({ back: true, forward: true }),
      navigateRepository: async (route: RepositoryRoute) => { calls.push(route); },
      syncRepository: async () => {},
    },
    renderRemoteHealth() {}, renderFileLayout() {}, renderBody() {}, renderComposer() {},
    updateFooter() {}, setMutationDisabled() {},
  });
  const routes: RepositoryRoute[] = [
    { kind: 'changes', context }, { kind: 'details', context, sha: 'revision' },
    { kind: 'log', context, path: 'Notes' },
  ];
  for (const route of routes) {
    repo.route = route; repo.render();
    const children: TestElement[] = repo.contentEl.children[0].children;
    assert.deepEqual(children.slice(0, 4).map(child => child.attrs['aria-label'] || child.cls),
      ['Back', 'Forward', 'Repository history', 'lgd-repository-title']);
    assert.equal(children.filter(child => child.attrs['aria-label'] === 'Repository history').length, 1);
    children[2].onclick!(); await turn();
    assert.deepEqual(calls.at(-1), { kind: 'log', context });
  }
  repo.route = { kind: 'log', context }; repo.render();
  const children: TestElement[] = repo.contentEl.children[0].children;
  assert.equal(children.some(child => child.attrs['aria-label'] === 'Repository history'), false);
  assert.equal(children[2].cls, 'lgd-repository-title');
});

test('file and folder menus offer VCS Pending Changes for the clicked target', async () => {
  const callbacks = new Map<string, (...args: any[]) => void>();
  const targets: unknown[] = [];
  const plugin = { app: { workspace: { on: (event: string, callback: (...args: any[]) => void) => callbacks.set(event, callback),
    onLayoutReady() {} } }, registerEvent() {}, register() {} };
  registerFileMenus(plugin, { openChanges: async (target: unknown) => { targets.push(target); } });
  const clicked = [new TFile('note.md'), new TFolder('folder')];
  for (const target of clicked) {
    const items: Array<{ title: string; click?: () => void }> = [];
    const menu = { addItem(callback: (item: unknown) => void) {
      const state: { title: string; click?: () => void } = { title: '' };
      const item = { setSection: () => item, setTitle: (title: string) => { state.title = title; return item; },
        setIcon: () => item, onClick: (click: () => void) => { state.click = click; return item; } };
      callback(item); items.push(state);
    } };
    callbacks.get('file-menu')!(menu, target);
    const action = items.find(item => item.title === 'VCS Pending Changes');
    assert.ok(action); action.click!();
  }
  assert.deepEqual(targets, clicked);
});

test('repository history offers partial sync only for known unsynced changes', () => {
  const context = { root: 'repo', abs: 'repo', rel: '', backend: 'git' } as GitContext;
  const repo = Object.assign(Object.create(GitRepositoryView.prototype), {
    body: new TestElement(), route: { kind: 'log', context }, state: { query: '' },
    changes: [{ sha: 'a', shortSha: 'a', subject: 'Local', author: '', date: '' },
      { sha: 'b', shortSha: 'b', subject: 'Synced', author: '', date: '' }],
    syncState: { synced: ['b'], remote: 'origin/main' }, pendingCount: 0, loading: false, mutating: false,
    host: { syncRepository() {} }, folderSelections: new Map(),
    remote: (action: string, sha: string) => { calls.push([action, sha]); },
  });
  const calls: string[][] = [];
  const event = { preventDefault() {} };
  repo.renderBody();
  repo.body.children[0].oncontextmenu(event);
  MenuStub.latest.items.find(item => item.title === 'Sync up to here')!.click!();
  assert.deepEqual(calls, [['push', 'a']]);
  repo.body.children[1].oncontextmenu(event);
  assert.equal(MenuStub.latest.items.some(item => item.title === 'Sync up to here'), false);
  repo.mutating = true;
  repo.renderBody(); repo.body.children[0].oncontextmenu(event);
  assert.equal(MenuStub.latest.items.find(item => item.title === 'Sync up to here')!.disabled, true);
  repo.mutating = false;
  repo.syncState.warning = 'Remote status unavailable';
  repo.renderBody(); repo.body.children[0].oncontextmenu(event);
  assert.equal(MenuStub.latest.items.some(item => item.title === 'Sync up to here'), false);
});

test('pending file rows show the filename followed by the containing path', () => {
  const context = { root: 'repo', abs: 'repo', rel: '', backend: 'git' } as GitContext;
  const opened: string[] = [];
  const repo = Object.assign(Object.create(GitRepositoryView.prototype), {
    body: new TestElement(), route: { kind: 'changes', context }, state: { query: '', selected: new Set(), collapsed: new Set() },
    status: { files: [{ path: 'Notes/Archive/note.md', status: 'R', oldPath: 'old.md' }, { path: 'root.md', status: 'M' }] },
    loading: false, mutating: false, host: { settings: { pendingChangesView: 'list' },
      openRepositoryFile: async (_context: GitContext, path: string) => { opened.push(path); } },
    folderSelections: new Map(),
  });
  repo.renderBody();
  const tree = repo.body.children[0], row = tree.children[0], button = row.find('lgd-repository-filename')!;
  assert.equal(button.find('lgd-repository-filename-text')!.text, 'note.md');
  assert.equal(button.find('lgd-repository-file-path')!.text, 'Notes/Archive');
  assert.equal(row.find('lgd-repository-old-path'), undefined);
  assert.equal(tree.children[1].find('lgd-repository-file-path'), undefined);
  button.onclick!(); assert.deepEqual(opened, ['Notes/Archive/note.md']);
});

for (const kind of ['details', 'changes'] as const) for (const layout of ['tree', 'list'] as const)
test(`${kind} ${layout} file menu compares the clicked revision and ignores stale or busy actions`, async () => {
  const context = { root: 'repo', abs: 'repo', rel: '', backend: 'git' } as GitContext;
  const file = { path: 'Notes/note.md', status: 'R', oldPath: 'old.md' }, calls: unknown[][] = [];
  const repo = Object.assign(Object.create(GitRepositoryView.prototype), {
    body: new TestElement(), route: { kind, context, sha: 'revision' },
    state: { query: '', selected: new Set(), collapsed: new Set() },
    details: { change: { sha: 'revision', subject: 'Review', author: '', date: '' }, files: [file] },
    status: { files: [file] }, loading: false, mutating: false, folderSelections: new Map(),
    host: { settings: { pendingChangesView: layout, changeDetailsView: layout },
      compareRepositoryFile: async (...args: unknown[]) => { calls.push(args); } },
  });
  const event = { preventDefault() {}, stopPropagation() {} };
  const menu = () => {
    repo.renderBody(); repo.body.find('lgd-repository-file')!.oncontextmenu!(event);
    return MenuStub.latest.items.find(item => item.title === 'Compare with previous version')!;
  };
  const action = menu();
  assert.equal(action.disabled, false); await action.click!();
  assert.deepEqual(calls, [[context, file, kind === 'details' ? 'revision' : undefined]]);
  repo.mutating = true;
  assert.equal(menu().disabled, true); await action.click!(); assert.equal(calls.length, 1);
  repo.mutating = false; repo.route = { kind: 'log', context };
  await action.click!(); assert.equal(calls.length, 1);
});

test('change details switch and remember tree or list independently of pending changes', () => {
  const context = { root: 'repo', abs: 'repo', rel: '', backend: 'git' } as GitContext;
  const opened: string[][] = [], settings = { pendingChangesView: 'list', changeDetailsView: 'list' };
  let saves = 0;
  const repo = Object.assign(Object.create(GitRepositoryView.prototype), {
    body: new TestElement(), route: { kind: 'details', context, sha: 'revision' },
    state: { query: '', selected: new Set(), collapsed: new Set() },
    details: { change: { sha: 'revision', subject: 'Review', author: '', date: '' }, files: [
      { path: 'Notes/Archive/note.md', status: 'R', oldPath: 'old.md' },
      { path: 'root.md', status: 'M' },
    ] },
    loading: false, mutating: false, settings, folderSelections: new Map(),
    host: { settings, saveSettings: async () => { saves++; },
      openRepositoryFile: async (_context: GitContext, file: string, revision: string) => { opened.push([file, revision]); } },
    updateSelection() {},
  });
  const controls = new TestElement();
  repo.renderFileLayout(controls, 'details');
  const select = controls.find('dropdown')!;
  assert.equal(select.attrs['aria-label'], 'Affected files view');
  assert.deepEqual(select.children.map(option => option.text), ['File Tree', 'File List']);
  assert.equal(select.value, 'list');
  repo.renderBody();
  const list = repo.body.children[1], row = list.children[0], button = row.find('lgd-repository-filename')!;
  assert.ok(list.cls.includes('lgd-repository-list'));
  assert.equal(button.find('lgd-repository-filename-text')!.text, 'note.md');
  assert.equal(button.find('lgd-repository-file-path')!.text, 'Notes/Archive');
  assert.equal(row.find('lgd-repository-old-path')!.text, 'old.md');
  button.onclick!(); assert.deepEqual(opened, [['Notes/Archive/note.md', 'revision']]);
  select.value = 'tree'; select.onchange!();
  assert.equal(settings.changeDetailsView, 'tree');
  assert.equal(settings.pendingChangesView, 'list');
  assert.equal(saves, 1);
  assert.ok(repo.body.children[1].children[0].cls.includes('lgd-repository-folder'));
  repo.state.query = 'old.md'; repo.renderBody();
  assert.equal(repo.body.children[1].children.length, 1);
  assert.equal(mergeSettings({ changeDetailsView: 'list' }).changeDetailsView, 'list');
  assert.equal(mergeSettings({ changeDetailsView: 'invalid' }).changeDetailsView, 'tree');
});

function setup(vaultRoot = path.resolve('repository-navigation-fixture')) {
  const context: GitContext = { root: vaultRoot, abs: path.join(vaultRoot, 'Stories/note.md'), rel: 'Stories/note.md', backend: 'git' };
  const files = new Map<string, TFile>(), leaves = new Set<Leaf>();
  let active: Leaf | null = null;
  const visited: RepositoryRoute[] = [];
  const history = Object.create(GitHistoryView.prototype) as HistoryView;
  const repo = Object.create(GitRepositoryView.prototype) as RepositoryView;
  const viewFor = (type: string) => type === HISTORY_VIEW_TYPE ? history : type === REPOSITORY_VIEW_TYPE ? repo : { getViewType: () => 'empty' };
  function makeLeaf(type: string): Leaf {
    const leaf: Leaf = {
      type, isDeferred: false, view: viewFor(type),
      getViewState: () => ({ type: leaf.type }),
      loadIfDeferred: async () => { leaf.isDeferred = false; leaf.view = viewFor(leaf.type); },
      setViewState: async state => {
        leaf.type = state.type; leaf.isDeferred = false; leaf.view = viewFor(state.type);
        history.leaf = leaf; repo.leaf = leaf; leaves.add(leaf);
      },
      detach: () => { leaves.delete(leaf); },
    };
    return leaf;
  }
  const panel = makeLeaf(HISTORY_VIEW_TYPE);
  history.leaf = panel; repo.leaf = panel; leaves.add(panel);
  history.controller = { state: { file: null } };
  history.setFile = async file => { history.controller.state.file = file; };
  history.setHistoricalFile = async (file, _context, head) => { history.controller.state.file = { path: file, historicalHead: head }; };
  history.updateNavigation = () => {}; repo.updateNavigation = () => {};
  repo.setRoute = async route => { visited.push(route); };
  const workspace = {
    get activeLeaf() { return active; },
    getActiveViewOfType: (): { file: TFile } | null => null,
    getLeavesOfType: (type: string) => [...leaves].filter(leaf => leaf.type === type),
    getRightLeaf: () => makeLeaf('empty'),
    revealLeaf: async (leaf: Leaf) => { active = leaf; },
  };
  const plugin = new Plugin({ workspace, vault: { adapter: { getFullPath: (relative: string) => path.join(vaultRoot, relative) },
    getAbstractFileByPath: (file: string) => files.get(file) || null } });
  const note = (file: string) => { const value = new TFile(file); files.set(file, value); return value; };
  return { plugin, context, files, leaves, history, repo, panel, workspace, makeLeaf, visited, note, get active() { return active; } };
}

test('folder, change, file and another folder share one reversible navigation trail', async () => {
  const s = setup(); s.note('Stories/note.md');
  const folder: RepositoryRoute = { kind: 'log', context: s.context, path: 'Stories' };
  const first: RepositoryRoute = { kind: 'details', context: s.context, sha: 'first' };
  const second: RepositoryRoute = { kind: 'details', context: s.context, sha: 'second' };
  const other: RepositoryRoute = { kind: 'log', context: s.context, path: 'Other' };
  await s.plugin.navigateRepository(folder); await s.plugin.navigateRepository(first);
  assert.equal(s.active, s.panel); assert.equal(s.panel.view, s.repo);
  await s.plugin.openRepositoryFile(s.context, 'Stories/note.md', 'first');
  assert.equal(s.active, s.panel); assert.equal(s.panel.view, s.history);
  assert.equal(s.history.controller.state.file?.path, 'Stories/note.md');
  await s.plugin.navigateRepository(second); await s.plugin.navigateRepository(other);
  assert.equal(s.leaves.size, 1); assert.equal(s.panel.view, s.repo);
  s.plugin.navigationBack(); await turn(); assert.equal(s.visited.at(-1), second);
  s.plugin.navigationBack(); await turn(); assert.equal(s.active, s.panel); assert.equal(s.panel.view, s.history);
  s.plugin.navigationBack(); await turn(); assert.equal(s.visited.at(-1), first);
  s.plugin.navigationBack(); await turn(); assert.equal(s.visited.at(-1), folder);
  assert.deepEqual(s.plugin.navigationState(), { back: false, forward: true });
  s.plugin.navigationForward(); await turn(); assert.equal(s.visited.at(-1), first);
  s.plugin.navigationForward(); await turn(); assert.equal(s.active, s.panel); assert.equal(s.panel.view, s.history);
  assert.equal(s.leaves.size, 1);
});

test('removed paths enter historical history and preserve its revision across back/forward', async () => {
  const s = setup(), folder: RepositoryRoute = { kind: 'log', context: s.context, path: 'Stories' };
  await s.plugin.navigateRepository(folder);
  await s.plugin.openRepositoryFile(s.context, 'Stories/deleted.md', 'archived');
  assert.deepEqual(s.history.controller.state.file, { path: 'Stories/deleted.md', historicalHead: 'archived' });
  s.plugin.navigationBack(); await turn(); assert.equal(s.visited.at(-1), folder);
  s.plugin.navigationForward(); await turn(); assert.deepEqual(s.history.controller.state.file, { path: 'Stories/deleted.md', historicalHead: 'archived' });
});

test('logical vault mapping rejects files outside the vault before creating a navigation entry', async () => {
  const s = setup(); notices.length = 0;
  await s.plugin.openRepositoryFile(s.context, '../outside.md', 'revision');
  assert.equal(s.active, null); assert.match(notices.at(-1)!, /outside the vault/);
  assert.deepEqual(s.plugin.navigationState(), { back: false, forward: false });
});

test('choosing file history supersedes pending creation of a repository pane', async () => {
  const s = setup(), note = s.note('Stories/note.md'), gate = deferred();
  s.leaves.delete(s.panel);
  const panel = s.makeLeaf('empty'), setViewState = panel.setViewState; let creations = 0;
  s.workspace.getRightLeaf = () => { creations++; return panel; };
  panel.setViewState = async state => { await gate.promise; await setViewState(state); };
  const pending = s.plugin.navigateRepository({ kind: 'log', context: s.context });
  await turn(); const latest = s.plugin.openHistory(note); gate.resolve(); await Promise.all([pending, latest]);
  assert.equal(creations, 1); assert.equal(s.leaves.size, 1);
  assert.equal(s.active, panel); assert.equal(panel.view, s.history);
  assert.equal(s.visited.length, 0);
});

test('choosing a repository route supersedes pending creation of a file history pane', async () => {
  const s = setup(), note = s.note('Stories/note.md'), gate = deferred();
  s.leaves.delete(s.panel);
  const panel = s.makeLeaf('empty'), setViewState = panel.setViewState; let creations = 0;
  s.workspace.getRightLeaf = () => { creations++; return panel; };
  panel.setViewState = async state => { await gate.promise; await setViewState(state); };
  const pending = s.plugin.openHistory(note); await turn();
  const route: RepositoryRoute = { kind: 'details', context: s.context, sha: 'newer' };
  const latest = s.plugin.navigateRepository(route); gate.resolve(); await Promise.all([pending, latest]);
  assert.equal(creations, 1); assert.equal(s.leaves.size, 1);
  assert.equal(s.active, panel); assert.equal(panel.view, s.repo); assert.equal(s.visited.at(-1), route);
});

test('a navigation raised during view creation still uses the same panel', async () => {
  const s = setup(), note = s.note('Stories/note.md');
  s.leaves.delete(s.panel);
  const panel = s.makeLeaf('empty'), setViewState = panel.setViewState; let creations = 0, latest: Promise<void> | undefined;
  s.workspace.getRightLeaf = () => { creations++; return panel; };
  panel.setViewState = async state => {
    if (state.type === REPOSITORY_VIEW_TYPE) latest = s.plugin.openHistory(note);
    await setViewState(state);
  };
  await s.plugin.navigateRepository({ kind: 'log', context: s.context });
  await latest;
  assert.equal(creations, 1); assert.equal(s.leaves.size, 1);
  assert.equal(s.active, panel); assert.equal(panel.view, s.history);
});

for (const type of [HISTORY_VIEW_TYPE, REPOSITORY_VIEW_TYPE]) test(`restored deferred ${type} reuses its existing panel`, async () => {
  const s = setup(), note = s.note('Stories/note.md'), panel = s.panel;
  panel.type = type; panel.isDeferred = true; panel.view = { getViewType: () => 'deferred' };
  let loads = 0, creations = 0;
  const load = panel.loadIfDeferred;
  panel.loadIfDeferred = async () => { loads++; await load(); };
  s.workspace.getRightLeaf = () => { creations++; return s.makeLeaf('empty'); };
  if (type === HISTORY_VIEW_TYPE) await s.plugin.openHistory(note);
  else await s.plugin.navigateRepository({ kind: 'log', context: s.context });
  assert.equal(loads, 1); assert.equal(creations, 0);
  assert.equal(s.active, panel); assert.equal(s.leaves.size, 1);
  assert.equal(panel.view, type === HISTORY_VIEW_TYPE ? s.history : s.repo);
});

for (const action of ['openRepository', 'openChanges'] as const) test(`${action} cannot replace a newer file-history request after slow context discovery`, async () => {
  const s = setup(), note = s.note('Stories/note.md'), gate = deferred();
  Object.assign(s.plugin, { contextRepository: async () => { await gate.promise; return s.context; } });
  const pending = s.plugin[action]();
  await s.plugin.openHistory(note); gate.resolve(); await pending;
  assert.equal(s.panel.view, s.history); assert.equal(s.history.controller.state.file?.path, note.path);
  assert.equal(s.visited.length, 0); assert.equal(s.leaves.size, 1);
});

test('repository commands use the active note instead of an older panel repository', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lgd-panel-context-'));
  try {
    const first = path.join(root, 'first'), second = path.join(root, 'second');
    for (const dir of [first, second]) {
      fs.mkdirSync(dir); execFileSync('git', ['init', '-q', dir], { windowsHide: true });
      fs.writeFileSync(path.join(dir, 'note.md'), 'note');
    }
    const s = setup(root), file = s.note('second/note.md');
    const old: GitContext = { root: first, abs: path.join(first, 'note.md'), rel: 'note.md', backend: 'git' };
    for (const action of ['openRepository', 'openChanges'] as const) {
      await s.plugin.navigateRepository({ kind: 'log', context: old });
      s.workspace.getActiveViewOfType = () => ({ file });
      await s.plugin[action]();
      assert.equal(path.resolve(s.visited.at(-1)!.context.root).toLowerCase(), path.resolve(second).toLowerCase());
      assert.equal(s.visited.at(-1)!.kind, action === 'openRepository' ? 'log' : 'changes');
      assert.equal(s.leaves.size, 1);
    }
  } finally {
    assert.ok(path.basename(root).startsWith('lgd-panel-context-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cache persistence and settings writes are serialized and capture latest queued settings', async () => {
  const first = deferred(), saves: Array<Record<string, unknown>> = []; let active = 0, maxActive = 0;
  const host: PersistHost = { settings: { debug: false }, repositoryCache: { serialize: () => ({ generation: saves.length }) },
    saveData: async value => { active++; maxActive = Math.max(active, maxActive); saves.push(value as Record<string, unknown>);
      if (saves.length === 1) await first.promise; active--; } };
  const older = persistSettings(host); await turn();
  host.settings.debug = true; const newer = persistSettings(host); await turn();
  assert.equal(saves.length, 1); first.resolve(); await Promise.all([older, newer]);
  assert.equal(maxActive, 1); assert.equal(saves[1].debug, true);
  assert.deepEqual(saves[1].repositoryHistoryCache, { generation: 1 });
  assert.equal(mergeSettings(saves[1]).repositoryHistoryCache, undefined);
});

test('a failed cache/settings save cannot poison the next persistence request', async () => {
  let writes = 0;
  const host: PersistHost = { settings: { debug: false }, repositoryCache: { serialize: () => ({}) },
    saveData: async () => { if (++writes === 1) throw new Error('disk full'); } };
  const failure = persistSettings(host), recovery = persistSettings(host);
  await assert.rejects(failure, /disk full/); await recovery; assert.equal(writes, 2);
});

test('legacy remote overrides are discarded and the previous-version comparison becomes the default once', () => {
  assert.equal(mergeSettings({}).remoteTargets, undefined);
  assert.equal(mergeSettings({ remoteTargets: { repo: { remote: 'other', branch: 'wrong' } } }).remoteTargets, undefined);
  assert.equal(mergeSettings({}).baseRefMode, 'file-prev');
  assert.equal(mergeSettings({baseRefMode:'head'}).baseRefMode, 'file-prev');
  assert.equal(mergeSettings({baseRefMode:'head',comparisonDefaultsVersion:1}).baseRefMode, 'head');
  assert.equal(mergeSettings({baseRefMode:'custom',baseRef:'main'}).baseRefMode, 'custom');
});
