// Check the files DevTools will see, including paths assembled from catalog data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const project of ['.', 'backend/workbench']) {
  test(project + ' routes, component boundaries and packaged assets', t => {
    const base = path.resolve(__dirname, '..', project);
    const config = require(path.join(base, 'project.config.json'));
    const root = path.resolve(base, config.miniprogramRoot || '');
    const app = require(path.join(root, 'app.json'));
    const packages = app.subPackages || [];
    const routes = [...app.pages, ...packages.flatMap(p => p.pages.map(name => p.root + '/' + name))];
    assert.equal(new Set(routes).size, routes.length);
    const owner = file => packages.find(p => file.startsWith(p.root + '/'))?.root;
    for (const page of app.pages) assert.equal(owner(page), undefined, page);
    for (const tab of app.tabBar?.list || []) assert(app.pages.includes(tab.pagePath), tab.pagePath);

    const sources = new Set(['app.js', 'app.json', 'app.wxss', app.sitemapLocation]);
    const images = new Set();
    function check(file) {
      const ignored = config.packOptions.ignore.some(({type, value}) =>
        type === 'folder' ? file.startsWith(value + '/') : type === 'suffix' ? file.endsWith(value) : file === value);
      assert(!ignored && fs.existsSync(path.join(root, file)), 'Missing or excluded: ' + file);
    }
    function image(src) {
      assert(src.startsWith('/'), src);
      check(src.slice(1));
      images.add(src);
    }
    function entry(name) {
      for (const ext of ['.js', '.wxml', '.json']) sources.add(name + ext);
      if (fs.existsSync(path.join(root, name + '.wxss'))) sources.add(name + '.wxss');
    }
    routes.forEach(entry);
    if (app.tabBar?.custom) entry('custom-tab-bar/index');

    for (const file of sources) {
      check(file);
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      const resolve = ref => ref.startsWith('/') ? ref.slice(1) : path.posix.join(path.posix.dirname(file), ref);
      if (file.endsWith('.json')) {
        const page = JSON.parse(text);
        for (const [tag, ref] of Object.entries(page.usingComponents || {})) {
          const target = resolve(ref);
          if (owner(target) && owner(target) !== owner(file)) assert(page.componentPlaceholder?.[tag], file + ' ' + tag);
          entry(target);
        }
      }
      for (const [, ref] of text.matchAll(/(?:require\(\s*|@import\s+|<(?:include|import)\s+src=)['"]([^'"]+)['"]/g)) {
        const target = resolve(ref);
        assert(!owner(target) || owner(target) === owner(file), file + ' imports ' + target);
        sources.add(path.posix.extname(target) ? target : target + '.js');
      }
      for (const [, route] of text.matchAll(/['"` ]\/(pages\/(?:[\w-]+\/)+[\w-]+)(?=[?'"`#])/g)) {
        if (!file.endsWith('.json')) assert(routes.includes(route), file + ' -> ' + route);
      }
      // homeBackground also holds the disabled legacy slideshow. Check only its active rows below.
      if (file !== 'data/homeBackground.js') {
        for (const [src] of text.matchAll(/\/(?:assets|pages)\/[\w./-]+\.(?:png|jpe?g|svg|webp|gif)\b/gi)) image(src);
      }
    }

    if (project === '.') {
      const home = require('../data/homeBackground');
      const slides = home.preview ? home.promos : [home.original];
      for (const row of [...slides, ...home.ad.pairs.flatMap(pair => pair.rows), ...home.characters]) {
        [row.cardSrc, row.popSrc, row.src, row.handsSrc].filter(Boolean).forEach(image);
      }
      const menu = require('../data/menu');
      for (const food of [...menu.categories.flatMap(c => c.foods), ...menu.hotFoods]) image(menu.foodImage(food.id));
      const { displayCart } = require('../utils/cartReview');
      for (const food of require('../pages/store/catalog').foods) {
        image(food.image);
        assert.equal(displayCart([{...food, num: 1}])[0].image, food.image);
      }
      assert.equal(displayCart([{id: 'shop-noodles', price: 4, num: 1}])[0].image, '');
      for (const plan of Object.values(require('../data/vip-config').plans)) {
        for (const {icon} of [plan, ...plan.benefits]) image('/assets/vip/' + icon + '.svg');
      }
      const forum = fs.readFileSync(path.join(root, 'pages/forum/forum.wxml'), 'utf8');
      const posts = vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/forum/forum.js'), 'utf8'), {
        Page: page => page.data.posts
      });
      const templates = [...forum.matchAll(/src="([^"]+\.jpg)"/g)].map(match => match[1]);
      for (const [key, names] of [['{{item.avatar}}', posts.map(p => p.avatar)], ['{{item}}', posts.flatMap(p => p.photos)]]) {
        const template = templates.find(src => src.includes(key));
        assert(template, 'Missing forum image binding ' + key);
        for (const name of names) image(template.replace(key, name));
      }
    }
    t.diagnostic(routes.length + ' pages, ' + sources.size + ' source files, ' + images.size + ' images');
  });
}
