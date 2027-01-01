const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');

// Run after build.sh chrome. Keep localhost out of the store packages.
const src = path.join(__dirname, 'dist', 'chrome');
const out = path.join(homedir(), 'GradeSim-Local');
const origin = 'http://localhost:4321';
const site = 'https://room-tba.uplb.tools';
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
manifest.name = 'GradeSim Local - Room TBA 4321';
// Distinguish the locally rebuilt bridge from the base release in chrome://extensions.
if (manifest.version.split('.').length === 3) manifest.version += '.7';
const planner = manifest.content_scripts.find(item => item.js.includes('room-tba.js'));
planner.matches = ['http://localhost/*'];
// Match patterns ignore ports. Limit injection to this dev server.
planner.include_globs = [origin + '/*'];
if (fs.existsSync(out)) {
  const old = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  if (old.name !== manifest.name) throw new Error('Choose an empty GradeSim-Local directory.');
}
fs.cpSync(src, out, { recursive: true });
for (const name of ['background.js', 'amis-planner.js', 'popup.js', 'room-tba.js']) {
  const file = path.join(out, name);
  let js = fs.readFileSync(file, 'utf8').replaceAll(site, origin);
  if (name === 'room-tba.js') js = "if (location.origin === '" + origin + "') {\n" + js + "\n}\n";
  fs.writeFileSync(file, js);
}
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(out);
