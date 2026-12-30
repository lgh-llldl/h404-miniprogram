// Default to working files, including new, non-ignored components.
// Pass a tree-ish (e.g. HEAD) for Git blob sizes. DevTools may transform files.
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const ref = process.argv[2] || 'WORKTREE';
const working = ref === 'WORKTREE';
const git = args => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
  stdio: ['ignore', 'pipe', 'pipe'], encoding: 'buffer', maxBuffer: 64 * 1024 * 1024
});
const gitText = args => git(args).toString('utf8');
const tree = working ? gitText(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .split('\0').filter(path => path && fs.existsSync(path))
  .map(path => ({ path, size: fs.statSync(path).size }))
  : gitText(['ls-tree', '-r', '-l', '-z', ref]).split('\0').filter(Boolean).map(row => {
  const match = /^(\d+) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/.exec(row);
  if (!match) throw new Error('Unexpected tree row: ' + row);
  return { mode: match[1], sha: match[2], size: Number(match[3]), path: match[4] };
});
const byPath = new Map(tree.map(file => [file.path, file]));
const showBlob = path => working ? fs.readFileSync(path) : git(['show', ref + ':' + path]);
const show = path => showBlob(path).toString('utf8');
const json = path => JSON.parse(show(path));
const loadModule = path => {
  const module = { exports: {} };
  new Function('module', 'exports', show(path))(module, module.exports);
  return module.exports;
};

for (const base of ['', 'backend/workbench/']) {
  const config = json(base + 'project.config.json');
  const root = base + (config.miniprogramRoot || '');
  const app = json(root + 'app.json');
  const ignore = config.packOptions?.ignore || [];
  const ignored = file => ignore.some(rule => rule.type === 'suffix' ? file.endsWith(rule.value)
    : rule.type === 'folder' ? file.startsWith(rule.value + '/') : file === rule.value);
  const included = new Set(tree.filter(file => file.path.startsWith(root)).map(file => file.path.slice(root.length)).filter(file =>
    !ignored(file) &&
    /\.(js|json|wxml|wxss|jpg|jpeg|webp|gif|png|svg)$/i.test(file) &&
    !file.startsWith('.') && file !== 'project.config.json'));
  const groups = {};
  const sources = [];
  const media = [];
  const home = base ? null : loadModule('data/homeBackground.js');
  if (home?.original) {
    for (const src of [home.original.cardSrc, home.original.popSrc]) assert(byPath.has(src.slice(1)), src);
    // Historical trees with paired ads excluded the fallback artwork in preview.
    const active = home.preview ? home.promos : [home.original];
    const slides = home.ad ? [...active, ...home.ad.pairs.flatMap(pair => pair.rows)] : [...home.promos, home.original];
    for (const slide of slides)
      for (const src of [slide.cardSrc, slide.popSrc, slide.src])
        if (src) assert(included.has(src.slice(1)), 'Active home asset excluded: ' + src);
  }
  for (const file of included) {
    assert(!/(^|\/)(backend|scripts|tests|node_modules|logs)\//.test(file), file);
    const part = app.subPackages?.find(pkg => file.startsWith(pkg.root + '/'))?.root || 'main';
    const group = groups[part] ??= { media: 0, js: 0, markup: 0, total: 0, files: 0 };
    const size = byPath.get(root + file).size;
    const code = /\.(js|json|wxml|wxss)$/.test(file);
    group[code ? (file.endsWith('.js') ? 'js' : 'markup') : 'media'] += size;
    group.total += size;
    group.files += 1;
    if (code) sources.push(show(root + file));
    else media.push({ path: file, size });
  }
  for (const page of [...app.pages, ...(app.subPackages || []).flatMap(pkg => pkg.pages.map(file => pkg.root + '/' + file))])
    for (const ext of ['js', 'wxml']) assert(included.has(page + '.' + ext), page);
  for (const match of sources.join('\n').matchAll(/\/(assets\/[a-z0-9_./-]+\.(?:png|jpg|svg|webp))/ig))
    assert(ignored(match[1]) || included.has(match[1]), match[1]);
  if (!base) {
    const forum = show('pages/forum/forum.js');
    const template = show('pages/forum/forum.wxml');
    assert(template.includes('/pages/forum/images/{{item.avatar}}.jpg'));
    const names = [...forum.matchAll(/avatar: "([^"]+)"/g)].map(match => match[1]);
    for (const name of [...names, 'talk', 'horn', 'fire', 'likes', 'reply']) {
      const image = 'pages/forum/images/' + name + '.jpg';
      assert(included.has(image) && !included.has('assets/' + name + '.jpg'), image);
      assert(showBlob(image).equals(showBlob('assets/' + name + '.jpg')), image);
    }
    if (json('pages/index/index.json').usingComponents?.['h404-ad-showcase']) {
      for (const file of ['ad-campaigns.js', 'index.js', 'index.json', 'index.wxml', 'index.wxss'])
        assert(included.has('components/h404-ad-showcase/' + file), file);
      assert(groups.main.total < 2 * 1024 * 1024, 'Customer main package exceeds 2 MiB');
    }
    for (const character of home.characters)
      for (const file of [character.src, character.handsSrc]) assert(included.has(file.slice(1)), file);
    assert.equal([...included].filter(file => /^pages\/store\/\d\d-.*\.jpg$/.test(file)).length, 9);
    assert(included.has('pages/menu/suanmeitang.png') && included.has('pages/help/tree.jpg'));
  }
  const totals = Object.values(groups).reduce((sum, group) => sum + group.total, 0);
  console.log(JSON.stringify({ ref, root: root || '.', totals, groups,
    largestMedia: media.sort((a, b) => b.size - a.size).slice(0, 10) }, null, 2));
}
