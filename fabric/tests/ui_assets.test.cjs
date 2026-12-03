const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const repo = path.resolve(__dirname, '../..');

test('shipped UI artwork contains image bytes and every HTML script/stylesheet is present', () => {
  const ui = path.join(repo, 'fabric/ui');
  const html = fs.readFileSync(path.join(ui, 'index.html'), 'utf8');
  for(const [, asset] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    if(/^(https?:|data:)/.test(asset))continue;
    assert(fs.existsSync(path.join(ui, asset)), 'Missing UI asset: ' + asset);
  }
  const walk = folder => fs.readdirSync(folder, {withFileTypes: true}).flatMap(entry => {
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
  const png = [...walk(path.join(repo, 'scripts/startup/fabric_ui/assets')),
    ...walk(path.join(ui, 'icons'))].filter(file => file.endsWith('.png'));
  assert(png.length >= 27);
  for(const file of png)assert.equal(fs.readFileSync(file).subarray(0, 8).toString('hex'), '89504e470d0a1a0a', file);
  assert.equal(fs.readFileSync(path.join(repo, 'release/darwin/Blender.app/Contents/Resources/blender_icon_legacy.icns')).subarray(0, 4).toString(), 'icns');
});
