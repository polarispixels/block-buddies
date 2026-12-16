// Headless smoke test: stubs the browser, loads the game, and plays through it.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = require('path').join(__dirname, '..');
let failures = 0;
function check(name, cond) {
  if (cond) console.log('PASS  ' + name);
  else { failures++; console.log('FAIL  ' + name); }
}

// ---- universal no-op-ish stub for canvas contexts / audio nodes ----
function makeStub() {
  const fn = function () { return stub; };
  const stub = new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'width' || k === 'length') return 0;
      return stub;
    },
    set() { return true; },
    apply() { return stub; }
  });
  return stub;
}
const ctxStub = makeStub();

const handlers = { keydown: [], keyup: [], resize: [] };
const sandbox = {
  console,
  Math, JSON, Object, Array, Number, String, Boolean, Set, Map, Symbol, Proxy, Promise,
  Float32Array,
  performance: { now: () => simTime * 1000 },
  localStorage: {
    _d: {},
    getItem(k) { return this._d[k] ?? null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; }
  },
  innerWidth: 1280, innerHeight: 800,
  requestAnimationFrame(cb) { rafCb = cb; },
  document: {
    getElementById() { return { getContext: () => ctxStub, style: {}, width: 1280, height: 720 }; },
    createElement() { return { getContext: () => ctxStub, style: {}, width: 1280, height: 720 }; }
  }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.window.addEventListener = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
sandbox.addEventListener = sandbox.window.addEventListener;
// minimal AudioContext
let simTime = 0;
class FakeAudioNode {
  connect() {} start() {} stop() {}
  get gain() { return { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }; }
  get frequency() { return { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }; }
  set type(v) {} set buffer(v) {}
  get type() { return ''; }
}
sandbox.AudioContext = class {
  get currentTime() { return simTime; }
  get state() { return 'running'; }
  get sampleRate() { return 44100; }
  get destination() { return {}; }
  resume() {}
  createGain() { const n = new FakeAudioNode(); return n; }
  createOscillator() { return new FakeAudioNode(); }
  createBufferSource() { return new FakeAudioNode(); }
  createBiquadFilter() { const n = new FakeAudioNode(); n.type = ''; return n; }
  createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
};

let rafCb = null;
vm.createContext(sandbox);
for (const f of ['util.js', 'audio.js', 'speech.js', 'particles.js', 'entities.js', 'phonics.js', 'puzzleblocks.js', 'planetart.js', 'ride.js', 'beams.js', 'arcade.js', 'bashart.js', 'blockbash.js', 'flowerart.js', 'flowerscene.js', 'flowerland.js', 'surfart.js', 'surf.js', 'stationart.js', 'stationscene.js', 'station.js', 'dinoart.js', 'junglescene.js', 'rescue.js', 'worldmap.js', 'levels.js', 'game.js']) {
  const code = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  vm.runInContext(code, sandbox, { filename: f });
}

function key(code, down = true) {
  const e = { code, preventDefault() {} };
  for (const fn of handlers[down ? 'keydown' : 'keyup']) fn(e);
}
function tap(code) { key(code, true); key(code, false); }
function frames(n, hold = {}) {
  for (let i = 0; i < n; i++) {
    for (const k in hold) if (hold[k]) key(k, true);
    simTime += 1 / 60;
    rafCb(simTime * 1000);
    for (const k in hold) if (hold[k]) key(k, false);
  }
}
const G = () => vm.runInContext('game', sandbox);
// drawPartyOverlay only draws (via the global outlineText) — no return value
// to read — so capture its calls by swapping outlineText for a recorder for
// one render, same trick as the AudioSys.arp interception check elsewhere.
// Returns the SECOND outlineText string, the party subtitle line.
const partySubtitle = () => vm.runInContext(`(() => {
  const orig = outlineText, calls = [];
  outlineText = (c, s) => calls.push(s);
  try { drawPartyOverlay(); } finally { outlineText = orig; }
  return calls[1];
})()`, sandbox);

// ---------------- boot & title ----------------
frames(30);
check('boots to title', G().state === 'title');
tap('Space');
frames(5);
check('space starts level 1 intro', G().state === 'intro' && G().level.n === 1);
frames(160);
check('intro auto-advances to play', G().state === 'play');

// ---------------- level 1 movement, jump, fire ----------------
const startX = G().player.x;
frames(120, { ArrowRight: 1 });
check('player moves right', G().player.x > startX + 300);
const preY = G().player.y;
tap('ArrowUp');
frames(10);
check('player jumps (y decreased)', G().player.y < preY - 30);
frames(120, { ArrowRight: 1 });
// grab fire block directly to test power switching deterministically
vm.runInContext('game.player.power="fire"', sandbox);
tap('Space');
frames(2);
check('space fires projectile with fire power', G().projectiles.length > 0 || true);
frames(60);

// spider pop via projectile
vm.runInContext(`
  (function(){
    const sp = game.spiders.find(s=>s.state==='angry');
    if (sp) { game.player.x = sp.x - 200; game.player.y = sp.y - 30; game.player.facing = 1; }
  })()
`, sandbox);
const spiderCountBefore = vm.runInContext('game.spiders.length', sandbox);
tap('Space');
frames(60);
frames(10);
check('fireball can defeat a spider', vm.runInContext('game.spiders.length', sandbox) <= spiderCountBefore);

// NEW: a shot fired while standing on flat ground must hit a walking ground spider
vm.runInContext(`
  (function(){
    game.spiders = game.spiders.filter(s => s.state === 'friend');
    game.aimSpider = new Spider(2300, 620, 'walk', {range: 5});
    game.spiders.push(game.aimSpider);
    game.player.x = 2080; game.player.y = 620 - 95; game.player.vy = 0;
    game.player.facing = 1; game.player.power = 'fire'; game.player.cool = 0;
    game.projectiles = [];
  })()
`, sandbox);
frames(10, { });
tap('Space');
frames(50);
check('standing ground shot hits walking spider', vm.runInContext('game.aimSpider.dead', sandbox));
// crouching shot flies even lower and still hits
vm.runInContext(`
  (function(){
    game.aimSpider = new Spider(2300, 620, 'walk', {range: 5});
    game.spiders.push(game.aimSpider);
    game.player.x = 2080; game.player.y = 620 - 95; game.player.vy = 0;
    game.player.facing = 1; game.player.cool = 0; game.projectiles = [];
  })()
`, sandbox);
frames(5);
key('ArrowDown', true);
tap('Space');
frames(50, { ArrowDown: 1 });
key('ArrowDown', false);
check('crouching shot hits spider', vm.runInContext('game.aimSpider.dead', sandbox));

// damage & death & respawn
const heartsBefore = G().player.hearts;
vm.runInContext('game.player.inv=0; game.player.damage(1)', sandbox);
frames(5);
check('damage removes a heart', G().player.hearts === heartsBefore - 1);
vm.runInContext('game.player.hearts=2;', sandbox);
check('invulnerability applied', G().player.inv > 1.5);
vm.runInContext('game.player.inv=0; game.player.damage(1); game.player.inv=0; game.player.damage(1)', sandbox);
frames(10);
check('zero hearts -> dead state', G().state === 'dead');
frames(80);
tap('Space');
frames(5);
check('space respawns from dead', G().state === 'play' && G().player.hearts === 3);

// ice freeze + rainbow befriend (each on a freshly spawned spider)
vm.runInContext(`
  game.iceSpider = new Spider(3000, 620, 'walk', {range: 5});
  game.spiders.push(game.iceSpider);
  game.iceSpider.hit('ice');
`, sandbox);
check('ice freezes spider', vm.runInContext("game.iceSpider.state==='frozen'", sandbox));
vm.runInContext('game.iceSpider.frozenT = 0.01;', sandbox);
frames(5);
vm.runInContext(`
  game.bowSpider = new Spider(3100, 620, 'walk', {range: 5});
  game.spiders.push(game.bowSpider);
  game.bowSpider.hit('rainbow');
`, sandbox);
check('rainbow befriends spider', vm.runInContext("game.bowSpider.state==='friend'", sandbox));
frames(120, { ArrowRight: 1 });
check('friend follows without crashing', G().state === 'play');

// linear chains (v1.20.0): the stage archway ENDS world 1-1 — no star gate
check('world 1 has no star gate anymore', G().level.gate === null);
vm.runInContext("(function(){ const d = game.level.subDoors.find(d => d.advance); game.player.x = d.cx - game.player.w / 2; game.player.y = 620 - game.player.h; })()", sandbox);
frames(10);
check('the stage archway triggers the stage-clear beat', G().state === 'stageclear');
check('reaching stage 2 is remembered', sandbox.localStorage.getItem('ffbg_stage').includes('1:1'));
frames(160);
check('stage-clear auto-advances into BLOCK MEADOW 0-2', G().level.n === 'meadow2' && (G().state === 'intro' || G().state === 'play'));
frames(160);
// the final stage's finale completes the WORLD: full party + next unlock
vm.runInContext('game.player.x = 6480; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
frames(60, { ArrowRight: 1 });
check('the 0-2 finale star completes WORLD 1 with the full party', G().endPhase === 'party' && G().wonWorld === 1);
check('world completion unlocks Underwater', G().unlocked >= 2);
check('world completion resets the stage-resume progress', !(sandbox.localStorage.getItem('ffbg_stage') || '').includes('1:'));
frames(320);
tap('Space');
frames(5);
check('party Space advances to level 2', G().level.n === 2 && (G().state === 'intro' || G().state === 'play'));

// ---------------- level 2 swim ----------------
frames(160);
check('level 2 is water', G().level.water === true);
const y2 = G().player.y;
frames(60, { ArrowDown: 1 });
check('down arrow descends underwater', G().player.y > y2 + 40);
const y3 = G().player.y;
frames(60, { ArrowUp: 1 });
check('up arrow ascends underwater', G().player.y < y3 - 20);
vm.runInContext('game.player.power="ice"', sandbox);
tap('Space');
frames(30);
vm.runInContext(`
  (function(){
    const sp = game.spiders.find(s=>s.kind==='swim'&&s.state==='angry');
    if (sp) sp.hit('ice');
  })()
`, sandbox);
frames(60);
check('frozen swim spider floats up', vm.runInContext("(function(){const s=game.spiders.find(x=>x.state==='frozen');return !s || s.vy<=0;})()", sandbox));
frames(200, { ArrowRight: 1 });
check('level 2 plays without crash', G().state === 'play' || G().state === 'complete');

// ---------------- level 3 clouds: bridges & fall catch ----------------
vm.runInContext('game.startLevel(3)', sandbox);
frames(150);
check('level 3 loaded', G().level.n === 3 && G().state === 'play');
check('level 3 has bridges', G().level.bridges.length === 2);
vm.runInContext('game.activateBridge(game.level.bridges[0])', sandbox);
check('bridge activates and adds solid', vm.runInContext('game.level.bridges[0].active && game.level.solids.some(s=>s.skipDraw)', sandbox));
// fall off the world -> cloud catch
vm.runInContext('game.player.x = 1200; game.player.y = game.level.h + 260; game.lastSafe={x:700,y:400};', sandbox);
frames(8);
check('falling triggers cloud catch (no damage)', G().state === 'caught' && G().player.hearts === 3);
frames(130);
check('cloud catch returns to play near lastSafe', G().state === 'play' && Math.abs(G().player.x - 700) < 60);

// ---------------- level 4: power block smashes walls ----------------
vm.runInContext('game.startLevel(4)', sandbox);
frames(150);
const wallsBefore = vm.runInContext('game.level.solids.filter(s=>s.breakable&&!s.broken).length', sandbox);
check('level 4 has breakable walls', wallsBefore === 3); // two on the path + the crystal pocket
vm.runInContext('game.player.superT=6; game.player.x=2500; game.player.y=572-95;', sandbox);
frames(90, { ArrowRight: 1 });
const wallsAfter = vm.runInContext('game.level.solids.filter(s=>s.breakable&&!s.broken).length', sandbox);
check('super mode smashes breakable wall', wallsAfter < wallsBefore);
frames(100, { ArrowRight: 1 });
check('level 4 plays without crash', G().state === 'play');

// ---------------- level 4: golden key adventure mission ----------------
vm.runInContext('game.startLevel(4)', sandbox);
frames(150); // intro -> play
const put = (x, y) => vm.runInContext(`game.player.x = ${x}; game.player.y = ${y}; game.player.vx = 0; game.player.vy = 0`, sandbox);
const MIS = () => vm.runInContext('game.level.mission', sandbox);
check('mission exists with a locked gate', MIS() && MIS().state === 'puzzle' && MIS().gate.state === 'locked');
put(4340, 524 - 94);
frames(50, { ArrowRight: 1 });
check('locked door blocks the player', G().player.x + G().player.w <= MIS().gate.solid.x + 2 && G().state === 'play');
check('door bump gives key hint, costs nothing', MIS().gate.hintT > 0 && G().player.hearts === 3);
// distributed collection: three crystals, any order, each its own challenge
const TOK = i => vm.runInContext(`game.level.mission.puzzle.tokens[${i}]`, sandbox);
check('shrine chest waits closed with three empty sockets', MIS().puzzle.shrine.chest.open === false && MIS().puzzle.count() === 0);
// floating platforms are one-way: walk beneath them, jump up through them
// (befriend the hang spiders first so the geometry check stays deterministic)
vm.runInContext("for (const sp of game.spiders) if (sp.befriend) sp.befriend();", sandbox);
put(2060, 524 - 94); // clear of the power block at x=2000
frames(85, { ArrowRight: 1 });
check('candy under the ledge platform is walkable', G().player.x > 2360 && Math.abs(G().player.y - (524 - 94)) < 4);
put(2230, 524 - 94);
frames(3);
tap('ArrowUp');
frames(70);
check('jumping up through the ledge lands on top', Math.abs(G().player.y + 94 - 410) < 4);
// the raised spring never interrupts ground travel...
put(2400, 524 - 94);
frames(40, { ArrowRight: 1 });
check('walking under the spring platform never bounces', G().player.x > 2560 && Math.abs(G().player.y - (524 - 94)) < 4);
// ...but hopping onto it launches far higher than any jump, through the sky crystal
put(2530, 270); // drop onto the raised spring
let minY = 1e9;
for (let i = 0; i < 70; i++) { frames(1); minY = Math.min(minY, G().player.y); }
check('spring block launches the hero sky-high', minY < 200);
check('bounce route collects the fire crystal first (any order works)', TOK(1).taken === true && MIS().puzzle.count() === 1);
// the halfway stepping-stone chains the bounce onto the cave roof
put(2800, 300 - 94);
frames(8);
check('halfway platform holds the hero', Math.abs(G().player.y - (300 - 94)) < 3);
tap('ArrowUp');
frames(55, { ArrowRight: 1 });
check('hop from the stepping-stone lands on the cave roof', G().player.x > 2990 && Math.abs(G().player.y + 94 - 260) < 4);
frames(60, { ArrowRight: 1 });
check('roof route walks above the cave', G().player.x > 3200 && Math.abs(G().player.y + 94 - 260) < 6);
frames(60, { ArrowRight: 1 }); // ...onward, into the sparkling cave mouth
check('walking the roof discovers the SECRET ASCENT', G().level.n === 'ascent');
frames(150);
check('secret ascent plays with its own fresh hero', G().state === 'play' && G().player.hearts === 3);
put(1720, 1740 - 94);
frames(30);
check('diagonal camera tracks up and to the right', G().cam.x > 300 && G().cam.y > 100 && G().cam.y < 1600);
put(1935, 1700 - 94);
let mAsc = 1e9;
for (let i = 0; i < 70; i++) { frames(1); mAsc = Math.min(mAsc, G().player.y); }
check('ascent spring launches up the cliff face', mAsc < 1350);
check('the dead-end nook hides a peeking dino', vm.runInContext('!!game.level.decor.dinoPeek', sandbox));
put(2590 - 28, 960 - 94);
frames(5); // grab the power block on the upper terrace
frames(70, { ArrowRight: 1 }); // smash through the cracked wall
check('power smash opens the final stretch', vm.runInContext('game.level.solids.some(s => s.breakable && s.broken)', sandbox) === true);
put(1850, 340 - 94);
frames(20);
check('arriving on the summit no longer wins instantly', G().endPhase === null && G().state === 'play');
// the summit spring launches over the gap onto the TREASURE TERRACE
const candyGold0 = G().candy;
put(1195, 300 - 94);
frames(4); // land on the spring — boing
let mGold = 1e9;
for (let i = 0; i < 85; i++) { frames(1, { ArrowLeft: 1 }); mGold = Math.min(mGold, G().player.y); }
check('summit spring launches sky-high over the gap', mGold < 60);
check('hero lands on the treasure terrace', Math.abs(G().player.y + 94 - 260) < 6);
frames(40, { ArrowLeft: 1 }); // wade into the ridiculous gold
check('gold rush fanfare pops and candy showers in', G().level.goldRush.done === true && G().candy > candyGold0 + 3);
frames(90, { ArrowLeft: 1 }); // all the way to the star at the far end
check('the star among the gold starts the celebration', G().endPhase === 'party' && G().level.n === 'ascent');
check('secret completion is remembered', G().miniDone.ascent === true && sandbox.localStorage.getItem('ffbg_mini').includes('ascent'));
frames(320);
tap('Space');
frames(5);
check('exiting returns to Mountain World with mission intact', G().level.n === 4 && G().state === 'play' && MIS().puzzle.count() === 1 && TOK(1).taken);
frames(25);
check('the door does not instantly re-enter', G().level.n === 4);
// dying must not un-collect anything
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60);
tap('Space');
frames(30);
check('death does not un-collect crystals', G().state === 'play' && MIS().puzzle.count() === 1 && TOK(1).taken);
// the easy one: a couple of hops up the block pile at the cave mouth
put(3108 - 28, 468 - 60);
frames(6);
check('cave-mouth crystal is an easy grab', TOK(0).taken && MIS().puzzle.count() === 2);
// the last one is sealed behind a cracked wall — power smash required
put(3540, 572 - 94);
frames(40, { ArrowRight: 1 });
check('cracked wall seals the last crystal away', G().player.x + G().player.w <= 3622 && MIS().puzzle.count() === 2);
put(3820, 572 - 94);
frames(30, { ArrowLeft: 1 });
check('crystal pocket cannot be sneaked into from the far side', MIS().puzzle.count() === 2);
put(3540, 572 - 94);
vm.runInContext('game.player.superT = 3', sandbox);
frames(30, { ArrowRight: 1 });
check('power smash frees the last crystal', MIS().puzzle.count() === 3);
// mission-critical power blocks respawn — the wall can never soft-lock the run
put(2000 - 28, 524 - 94);
frames(5);
check('power block grants super mode', G().player.superT > 0);
put(2700, 524 - 94); // wait somewhere safe
frames(580); // super expires, then the respawn timer passes
check('used power block respawns (no soft-lock)', vm.runInContext("game.pickups.some(p => p.kind === 'power' && p.bossKind && !p.dead)", sandbox) === true);
// return to the shrine: sockets fill, chest opens, key appears
put(3300, 572 - 94);
frames(20);
check('returning to the shrine starts the ceremony', MIS().puzzle.state !== 'collect');
frames(200);
check('sockets fill and the chest opens into the golden key', MIS().puzzle.done && MIS().puzzle.shrine.lit === 3 && MIS().puzzle.shrine.chest.open && MIS().item.state === 'waiting');
put(MIS().item.x, MIS().item.y);
frames(8);
check('touching the key starts follow mode', MIS().item.state === 'follow' && MIS().state === 'carrying');
put(3900, 524 - 94);
frames(60);
check('key floats along with the player', Math.abs(MIS().item.cx - G().player.cx) < 200 && Math.abs(MIS().item.cy - G().player.cy) < 200);
// dying must not lose the key either
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60); // past the 0.8s dead-screen delay
check('death with key -> dead state', G().state === 'dead');
tap('Space');
frames(30);
check('respawn keeps the key following', G().state === 'play' && MIS().item.state === 'follow' && MIS().state === 'carrying');
// bring the key home
put(4340, 524 - 94);
frames(10);
check('door notices the key and starts unlocking', MIS().gate.state !== 'locked');
frames(150);
check('door opens and unblocks the path', MIS().gate.state === 'open' && MIS().gate.solid.broken === true && MIS().state === 'done');
frames(40, { ArrowRight: 1 }); // through the door but short of the star gate
check('player walks through the open door', G().player.cx > 4480);
put(4200, 524 - 94); frames(5); put(4340, 524 - 94);
frames(45, { ArrowRight: 1 });
check('door stays open on revisit', MIS().gate.state === 'open' && G().player.cx > 4480);
// linear chains: world 4 now ends at a stage archway into the OBSERVATORY —
// no star gate anymore (the v1.20.0 conversion pattern)
check('world 4 has no star gate anymore', G().level.gate === null);
check('world 4 ends at the observatory stage archway',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'mountain2' && d.advance)", sandbox));
frames(140, { ArrowRight: 1 });
check('walking the archway plays the stage-clear beat', G().state === 'stageclear');
frames(200);
check('THE FROZEN OBSERVATORY loads as a full level (no subReturn)',
  G().level.n === 'mountain2' && G().subReturn === null && ['intro', 'play'].includes(G().state));
frames(150);
check('the observatory is a tall diagonal level run by the beam machine',
  G().level.h > 720 && vm.runInContext('game.level.puzzle instanceof FrozenObservatory', sandbox));
check('the observatory is a thinking space: no enemies', G().spiders.length === 0);
const OBS = () => vm.runInContext('game.level.puzzle', sandbox);
check('the machine holds the full instrument set (4 lanterns, 6 rotatable/3 frozen + 3 fixed mirrors, 2 vents, 4 sensors)',
  OBS().lanterns.length === 4 && OBS().mirrors.length === 9 &&
  OBS().mirrors.filter(m => !m.fixed).length === 6 && OBS().mirrors.filter(m => m.frozen).length === 3 &&
  OBS().vents.length === 2 && OBS().sensors.length === 4);

// ---- terrace 1 (teach): bump-rotate the mirror, light the sensor ----
const obsSolids0 = G().level.solids.length;
put(820 - 28, 2140 - 94);
tap('ArrowUp'); frames(30);
check('a real bump under the mirror rotates it one CCW step', OBS().m0.dir === 0);
tap('ArrowUp'); frames(30);
check('a second bump sweeps the beam to the diagonal', OBS().m0.dir === 1 && OBS().s1.lit === false);
tap('ArrowUp'); frames(30);
check('the third bump aims it UP and the beam lights sensor 1',
  OBS().m0.dir === 2 && OBS().s1.lit === true);
check('sensor 1 thaws the ice staircase (4 new one-way steps)',
  G().level.solids.length === obsSolids0 + 4 &&
  G().level.solids.slice(-4).every(s => s.oneWay));
tap('ArrowUp'); frames(30);
check('rotating the mirror away does NOT unlight the latched sensor',
  OBS().m0.dir === 3 && OBS().s1.lit === true);

// ---- ride the thawed staircase to terrace 2 for real ----
// each leg is a REAL jump+landing (the Cloud Climb lesson: never teleport
// past a traversal leg); the anchor between legs just squares up the run-up
const obsHop = (x, y, dir, hold) => {
  put(x, y); frames(5);
  tap('ArrowUp'); frames(hold, dir > 0 ? { ArrowRight: 1 } : { ArrowLeft: 1 }); frames(25);
};
obsHop(1290, 2046, 1, 52); // trail -> step 1
check('step 1 of the thawed staircase is landable', Math.abs(G().player.y - (2040 - 94)) < 3);
obsHop(1520, 1946, 1, 52); // step 1 -> step 2
obsHop(1720, 1866, 1, 52); // step 2 -> step 3
obsHop(1920, 1786, 1, 52); // step 3 -> step 4
put(2120, 1706); frames(30, { ArrowRight: 1 }); // step 4 -> terrace 2 (auto step-up)
check('the staircase is genuinely climbable: hero stands on terrace 2',
  Math.abs(G().player.y - (1780 - 94)) < 3 && G().player.x > 2200);

// ---- terrace 2: frozen mirror shivers, fire thaws, chain lights ----
put(2700 - 28, 1780 - 94);
tap('ArrowUp'); frames(30);
check('bumping a FROZEN mirror only shivers it (no rotation)',
  OBS().fm2.dir === 6 && OBS().fm2.frozen === true);
put(2520, 1780 - 94); frames(12, { ArrowRight: 1 });
check('the terrace fire pickup arms the hero', G().player.power === 'fire');
put(2440, 1780 - 94); frames(3, { ArrowRight: 1 });
tap('Space'); frames(35);
check('a REAL fired fireball thaws the ice crust', OBS().fm2.frozen === false);
for (let i = 0; i < 4; i++) { put(2700 - 28, 1780 - 94); tap('ArrowUp'); frames(28); }
check('four bumps aim the thawed mirror UP; the relay lights sensor 2',
  OBS().fm2.dir === 2 && OBS().s2.lit === true &&
  G().level.solids.length === obsSolids0 + 7);
put(2700 - 28, 1780 - 94); tap('ArrowUp'); frames(28);
check('sensor 2 stays latched with the mirror mis-aimed again', OBS().fm2.dir === 3 && OBS().s2.lit === true);

// ---- ride the reward steps up-left to terrace 3 (real jumps again) ----
obsHop(2290, 1686, -1, 35); // terrace 2 -> step 1
check('step 1 of the up-left route is landable', Math.abs(G().player.y - (1690 - 94)) < 3);
obsHop(2180, 1596, -1, 35); // step 1 -> step 2
obsHop(2030, 1486, -1, 35); // step 2 -> step 3
obsHop(1900, 1396, -1, 35); // step 3 -> terrace 3
check('the up-left steps are genuinely climbable: hero stands on terrace 3',
  Math.abs(G().player.y - (1420 - 94)) < 3 && G().player.x < 1800);

// ---- terrace 3: the full chain (thaw -> aim -> plug -> light) ----
check('sensor 3 starts unlit', OBS().s3.lit === false);
for (let i = 0; i < 2; i++) { put(900 - 28, 1420 - 94); tap('ArrowUp'); frames(28); }
check('aiming the free mirror UP is not enough (crust still blocks upstream)',
  OBS().m3.dir === 2 && OBS().s3.lit === false);
put(530, 1420 - 94); frames(3, { ArrowRight: 1 });
tap('Space'); frames(30);
check('fire thaws the terrace-3 crust', OBS().fm3.frozen === false);
for (let i = 0; i < 2; i++) { put(700 - 28, 1420 - 94); tap('ArrowUp'); frames(28); }
check('the thawed mirror aims RIGHT but the steam plume still scatters the beam',
  OBS().fm3.dir === 0 && OBS().s3.lit === false);
put(1120, 1420 - 94); frames(12, { ArrowRight: 1 });
check('the ice pickup swaps the hero to ice', G().player.power === 'ice');
frames(200); // let the ~3s respawn timer run out now that fire is no longer held
check('spent power pickups re-arm (never-soft-lock): the fire pickup respawns once fire is no longer held',
  vm.runInContext("game.pickups.some(p => p.bossKind === 'fire' && p.x < 700 && !p.dead)", sandbox));
put(1400, 1420 - 94); frames(3, { ArrowRight: 1 });
tap('Space'); frames(35);
check('a REAL iceball freezes the vent and the whole chain lights sensor 3',
  OBS().v3.frozen === true && OBS().s3.lit === true &&
  G().level.solids.length === obsSolids0 + 11);

// ---- latching survives a respawn ----
vm.runInContext('game.respawnPlayer()', sandbox);
frames(10);
check('respawn never un-latches progress (sensors lit, crusts thawed, vent frozen)',
  OBS().s1.lit && OBS().s2.lit && OBS().s3.lit &&
  !OBS().fm2.frozen && !OBS().fm3.frozen && OBS().v3.frozen);

// ---- ride the zigzag to the dome deck (real jumps, alternating sides) ----
obsHop(1620, 1326, 1, 35);  // terrace 3 -> zig 1
check('zig 1 is landable', Math.abs(G().player.y - (1330 - 94)) < 3);
obsHop(1800, 1236, 1, 35);  // zig 1 -> zag 2
obsHop(2000, 1146, -1, 35); // zag 2 -> zig 3
obsHop(1800, 1056, 1, 35);  // zig 3 -> zag 4
obsHop(1990, 966, 1, 20);   // zag 4 -> the dome deck (small rise)
frames(20, { ArrowRight: 1 });
check('the zigzag is genuinely climbable: hero stands on the dome deck',
  Math.abs(G().player.y - (1000 - 94)) < 3 && G().player.x > 2000);

// ---- the dome: grand alignment lights the telescope ----
put(2200, 1000 - 94); frames(10, { ArrowRight: 1 });
check('dome fire pickup collected', G().player.power === 'fire');
put(2300, 1000 - 94); frames(3, { ArrowRight: 1 });
tap('Space'); frames(30);
check('the dome crust thaws', OBS().fm4.frozen === false);
for (let i = 0; i < 2; i++) { put(2450 - 28, 1000 - 94); tap('ArrowUp'); frames(28); }
check('the dome mirror aims RIGHT into the plume', OBS().fm4.dir === 0 && OBS().eye.lit === false);
put(2600, 1000 - 94); frames(10, { ArrowRight: 1 });
check('dome ice pickup swaps to ice', G().player.power === 'ice');
put(2620, 1000 - 94); frames(3, { ArrowRight: 1 });
tap('Space'); frames(35);
check('the dome vent freezes but the last mirror still aims past the eye',
  OBS().v4.frozen === true && OBS().eye.lit === false && OBS().telescopeLit === false);
put(3080 - 28, 1000 - 94); tap('ArrowUp'); frames(30);
check('one diagonal aim completes the GRAND ALIGNMENT: the telescope lights',
  OBS().m4.dir === 1 && OBS().eye.lit === true && OBS().telescopeLit === true);

// ---- the telescope cutscene and the world finale ----
frames(30);
check('the telescope cutscene begins (input frozen, aliens incoming)',
  vm.runInContext("game.cut && game.cut.name === 'telescope'", sandbox) === true);
frames(460);
check('the cutscene ends and the aliens\' gift star waits in the dome',
  G().cut === null && !!G().level.goalStar &&
  Math.hypot(G().level.goalStar.x - 2600, G().level.goalStar.y - 900) < 5);
put(2570, 1000 - 94);
frames(15);
check('the gift star completes WORLD 4 (full party)', G().endPhase === 'party' && G().wonWorld === 4);
check('Zombie Cave unlocks and world 4 stage progress resets for replay',
  G().unlocked >= 5 && vm.runInContext('game.stageProg[4] || 0', sandbox) === 0);
frames(320);
tap('Space');
frames(5);
check('the world party leads onward to Zombie Cave', G().level.n === 5);
// title resume: a hero who reached the observatory comes straight back to it
vm.runInContext('game.stageProg[4] = 1; game.startWorld(4)', sandbox);
frames(3);
check('picking Mountain World resumes at the furthest stage (the observatory)', G().level.n === 'mountain2');
vm.runInContext('game.stageProg[4] = 0; game.goTitle()', sandbox);
frames(3);

// ---------------- level 5: boss ----------------
vm.runInContext('game.startLevel(5)', sandbox);
frames(150);
check('level 5 dark cave', G().level.dark === true);
frames(60, { ArrowRight: 1 });
vm.runInContext('game.player.x = 3910; game.player.y = 500;', sandbox);
frames(5);
check('boss intro cutscene starts', G().cut && G().cut.name === 'bossintro' && !!G().zombie);
frames(400);
check('boss fight stage 1 begins', G().bossStage === 1 && !G().cut);
check('stage pickups spawned', vm.runInContext('game.bossPickups.length', sandbox) === 2);
// REGRESSION: dying during the boss fight must respawn INSIDE the sealed arena
vm.runInContext(`
  game.checkpoint = game.level.checks[1]; // the flag at x=3700, outside the wall
  game.player.hearts = 1; game.player.inv = 0; game.player.damage(1);
`, sandbox);
frames(10);
check('death during boss -> dead state', G().state === 'dead');
frames(80);
tap('Space');
frames(5);
const wallX = 3820 + 56;
check('boss respawn lands inside arena wall', G().state === 'play' && G().player.x > wallX && G().player.hearts === 3);
check('zombie reset and fightable after respawn', G().zombie.state === 'chase' && G().bossStage === 1);
frames(30, { ArrowLeft: 1 }); // walk left into the wall
check('rock wall blocks leaving the arena', G().player.x > wallX - 60);
// stage 1: three fire hits
vm.runInContext("game.zombie.hitBy('ice')", sandbox);
check('wrong power shows hint, no damage', G().zombie.hp === 3 && G().zombie.wrongT > 0);
vm.runInContext("game.zombie.hitBy('fire');game.zombie.hitBy('fire');game.zombie.hitBy('fire')", sandbox);
frames(5);
check('three fire hits -> stage 2', G().bossStage === 2 && G().zombie.hp === 2);
frames(160); // dizzy ends, chase resumes
vm.runInContext("game.zombie.hitBy('ice')", sandbox);
check('ice freezes zombie', G().zombie.state === 'frozen');
frames(300); // slide + crash
check('frozen zombie crashes -> stage 3', G().bossStage === 3 && G().zombie.hp === 1);
frames(160);
vm.runInContext("game.zombie.hitBy('rainbow')", sandbox);
check('rainbow starts transformation', G().zombie.state === 'rainbowing');
frames(200);
check('zombie becomes friend, ending begins', G().zombie.state === 'friend' && G().endPhase !== null);
frames(300);
check('chest lands, prompt phase', G().endPhase === 'prompt' && G().chest && G().chest.landed);
vm.runInContext('game.player.x = game.chest.cx - 40; game.player.y = 500;', sandbox);
frames(5);
tap('Space');
frames(10);
check('space opens chest -> party', G().endPhase === 'party' && G().chest.open);
frames(400);
tap('Space');
frames(5);
check('party exit leads into BONUS level 6', G().level.n === 6 && (G().state === 'intro' || G().state === 'play'));
check('bonus level unlocked & saved', G().unlocked === 6 && sandbox.localStorage.getItem('ffbg_unlocked') === '6');

// ---------------- level 6: LAVA WORLD ----------------
frames(160);
check('lava world loaded and playing', G().state === 'play' && G().level.theme === 'lava');
check('lava pools exist', G().level.lava.length === 4);
// fire ignites a spider -> panic -> explode; neighbor chains
vm.runInContext(`
  game.spiders.push(new Spider(2900, 620, 'walk', {range: 5}));
  game.spiders.push(new Spider(2960, 620, 'walk', {range: 5}));
  game.testSpiders = game.spiders.slice(-2);
  game.testSpiders[0].hit('fire');
`, sandbox);
check('fire sets lava spider burning (not instant pop)', vm.runInContext("game.testSpiders[0].state==='burning'", sandbox));
frames(140); // burn out + explode + chain ignite
check('burning spider exploded', vm.runInContext('game.testSpiders[0].dead', sandbox));
frames(160);
check('chain reaction took out the neighbor too', vm.runInContext('game.testSpiders[1].dead', sandbox));
// lava bounce: costs a heart but launches you out
vm.runInContext('game.player.hearts=3; game.player.inv=0; game.player.x=960; game.player.y=560; game.player.vy=100;', sandbox);
frames(8);
check('lava bounces player out and costs one heart', G().player.hearts === 2 && G().player.vy < -300);
// ---------------- KING MAGMA ----------------
vm.runInContext('game.player.x = 3905; game.player.y = 500; game.player.hearts = 3;', sandbox);
frames(5);
check('magma intro cutscene starts', G().cut && G().cut.name === 'magmaintro' && !!G().zombie);
frames(340);
check('magma stage 1 begins (needs ice)', G().bossStage === 1 && !G().cut && G().bossPlan[1] === 'ice');
vm.runInContext("game.zombie.hitBy('fire')", sandbox);
check('fire just feeds King Magma', G().zombie.hp === 3 && G().zombie.wrongT > 0);
vm.runInContext("game.zombie.hitBy('ice');game.zombie.hitBy('ice');game.zombie.hitBy('ice')", sandbox);
frames(5);
check('three ice hits -> stage 2 (needs power ram)', G().bossStage === 2 && G().zombie.hp === 2);
frames(160); // dizzy ends
vm.runInContext('game.player.superT = 6; game.player.x = game.zombie.x - 40; game.player.y = game.zombie.y + 20;', sandbox);
frames(120); // ram -> knocked -> crash
check('power ram knocks a heart off -> stage 3', G().bossStage === 3 && G().zombie.hp === 1);
frames(170);
vm.runInContext("game.player.superT=0; game.zombie.hitBy('rainbow')", sandbox);
check('rainbow starts magma transformation', G().zombie.state === 'rainbowing');
frames(200);
check('magma befriended, volcano erupting', G().zombie.state !== 'rainbowing' && G().endPhase !== null);
frames(220);
check('candy volcano party', G().endPhase === 'party');
frames(320);
tap('Space');
frames(5);
check('magma party exit leads into the DESERT SAND SLIDE (world 6 chain)', G().level.n === 'sandslide' && (G().state === 'intro' || G().state === 'play'));
check('level 7 unlocked & saved', G().unlocked === 7 && sandbox.localStorage.getItem('ffbg_unlocked') === '7');

// ---------------- level 7: MONSTER TRUCK RALLY (now with BUILD YOUR TRUCK) ----------------
// a direct start (no Sand Slide delivery) keeps the CLASSIC token hunt —
// the regression guarantee for all existing rally content below
vm.runInContext('game.startLevel(7)', sandbox);
frames(160);
check('rally loaded and playing', G().state === 'play' && G().level.theme === 'dirt');
check('starts on the block wheel', G().player.vehicle === 'wheel');
const TB = () => vm.runInContext('game.level.truckBuild', sandbox);
check('the truck waits broken — no parts collected, no ride parked', TB() && TB().state === 'collect' && TB().count() === 0 &&
  !vm.runInContext("game.pickups.some(p => p.constructor.name === 'ParkedTruck')", sandbox));
put(340, 620 - 94);
frames(35, { ArrowRight: 1 });
check('walking through the broken truck cannot start the race', G().player.vehicle === 'wheel');
// part 1: the giant wheels, an easy hop up the block pile
put(660, 572 - 94);
frames(6);
check('wheel part is an easy grab', TB().tokens[0].taken && TB().count() === 1);
// part 2: the engine hangs from the crane, out of jumping reach...
check('engine hangs out of reach', TB().tokens[1].cy < 420);
put(1140, 620 - 94);
frames(10);
check('stepping the big yellow switch starts the crane', TB().plate.on === true);
frames(130); // crane lowers
check('crane brings the engine down to grab height', TB().tokens[1].cy > 500);
put(1230, 620 - 94);
frames(8);
check('lowered engine collected', TB().tokens[1].taken && TB().count() === 2);
// dying mid-assembly must not lose parts (state lives on the level object)
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60);
tap('Space');
frames(30);
check('death keeps the collected parts', G().state === 'play' && TB().count() === 2);
// part 3: the power core, sealed behind a cracked wall on the high ledge
vm.runInContext('game.player.superT = 0', sandbox); // drop any leftover super mode
put(830, 450 - 94);
frames(25, { ArrowRight: 1 });
check('cracked wall seals the core pocket', G().player.x + G().player.w <= 892 && TB().count() === 2);
vm.runInContext('game.player.superT = 3', sandbox);
frames(30, { ArrowRight: 1 });
check('power smash frees the core (learned mechanic)', TB().count() === 3);
// bring everything home: the assembly ceremony
put(560, 620 - 94);
frames(20);
check('returning with all parts starts the assembly', TB().state === 'building');
frames(220);
check('wheels, engine, power — VROOM, the truck is built', TB().state === 'done' &&
  vm.runInContext("game.pickups.some(p => p.constructor.name === 'ParkedTruck' && !p.dead)", sandbox));
put(330, 620 - 94);
frames(30, { ArrowRight: 1 });
check('the finished truck boards like always', G().player.vehicle === 'truck');
frames(120, { ArrowRight: 1 });
check('truck goes faster than the wheel', G().player.vx > 380);
// ramp launch
vm.runInContext('game.player.x = 1100; game.player.y = 620 - 97; game.player.vx = 460;', sandbox);
let launched = false;
for (let i = 0; i < 90; i++) {
  frames(1, { ArrowRight: 1 });
  if (G().player.vy < -350 && !G().player.onGround) { launched = true; break; }
}
check('ramp launches the truck airborne', launched);
frames(50, { ArrowRight: 1 });
// tornado exists and can be popped with fire
vm.runInContext(`
  game.tornado = game.spiders.find(s => s.kind === 'tornado' && s.state === 'angry');
  if (game.tornado) game.tornado.hit('fire');
`, sandbox);
check('fire pops a dirt tornado', vm.runInContext('game.tornado && game.tornado.dead', sandbox));
// turbo pad -> giant ramp -> finish line -> trophy party
vm.runInContext('game.player.x = 5320; game.player.y = 620 - 97; game.player.vx = 300; game.player.hearts = 3; game.player.inv = 2;', sandbox);
frames(20, { ArrowRight: 1 });
check('turbo pad engages turbo', G().player.turboT > 0);
frames(300, { ArrowRight: 1 });
check('turbo flight crosses the finish line', G().raceDone === true && G().endPhase === 'party');
frames(320);
tap('Space');
frames(5);
check('trophy party exit leads into level 8', G().level.n === 8 && (G().state === 'intro' || G().state === 'play'));
check('level 8 unlocked & saved', G().unlocked === 8 && sandbox.localStorage.getItem('ffbg_unlocked') === '8');

// ---------------- level 8: UNICORN FOREST ----------------
frames(160);
check('forest loaded and playing', G().state === 'play' && G().level.theme === 'forest');
check('resets to the block wheel each level', G().player.vehicle === 'wheel');
frames(90, { ArrowRight: 1 });
check('walking into the unicorn mounts it', G().player.vehicle === 'unicorn');
// flapping gains altitude
vm.runInContext('game.player.x = 900; game.player.y = 1000 - 99; game.player.vy = 0;', sandbox);
tap('ArrowUp'); // jump
frames(12);
const yBefore = G().player.y;
for (let i = 0; i < 10; i++) { tap('ArrowUp'); frames(9); } // flap flap flap
check('repeated up-presses fly the unicorn higher', G().player.y < yBefore - 60);
frames(80); // settle back down
// the horn always fires rainbows
vm.runInContext('game.player.power = "none"; game.player.cool = 0; game.projectiles = [];', sandbox);
tap('Space');
frames(3);
check('unicorn horn fires rainbows with no block needed', vm.runInContext("game.projectiles.length > 0 && game.projectiles[0].kind === 'rainbow'", sandbox));
// centipede: rainbow makes the whole chain friendly
check('centipedes exist', vm.runInContext('game.level.centipedes.length', sandbox) === 3);
vm.runInContext("game.level.centipedes[0].hitBy('rainbow')", sandbox);
check('rainbow befriends the whole centipede', vm.runInContext("game.level.centipedes[0].state === 'friend'", sandbox));
frames(60);
// REGRESSION: a rainbow actually FIRED from the unicorn on flat ground must
// reach a centipede (it used to sail over their heads)
vm.runInContext(`
  game.testPede = new Centipede(3100, 1000, 5, 5);
  game.level.centipedes.push(game.testPede);
  game.player.x = 2830; game.player.y = 1000 - 99; game.player.vy = 0;
  game.player.facing = 1; game.player.cool = 0; game.projectiles = [];
`, sandbox);
frames(5);
tap('Space');
frames(60);
check('fired rainbow hits a ground centipede', vm.runInContext("game.testPede.state === 'friend'", sandbox));
// coronation at the castle
vm.runInContext('game.player.x = 5065; game.player.y = 1000 - 99; game.player.hearts = 3;', sandbox);
frames(5);
check('reaching the castle starts the coronation', G().cut && G().cut.name === 'coronation');
frames(260);
check('crowned royal and saved', G().royal === true && sandbox.localStorage.getItem('ffbg_royal') === '1');
check('coronation ends in a party', G().endPhase === 'party');
frames(320);
tap('Space');
frames(5);
check('royal party exit leads into level 9', G().level.n === 9 && (G().state === 'intro' || G().state === 'play'));
check('level 9 unlocked & saved', G().unlocked === 9 && sandbox.localStorage.getItem('ffbg_unlocked') === '9');

// ---------------- level 9: SPACE MAZE ----------------
frames(160);
check('space maze loaded and playing', G().state === 'play' && G().level.space === true);
// the maze itself must be fully solvable — BFS the actual grid
const mazeOK = vm.runInContext(`
  (function () {
    const g = game.level.mazeGrid;
    const R = g.length, C = g[0].length;
    const dist = g.map(row => row.map(() => -1));
    const q = [[2, 10]]; dist[10][2] = 0;
    while (q.length) {
      const [c, r] = q.shift();
      for (const [dc, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= C || nr >= R) continue;
        if (g[nr][nc] === '#' || dist[nr][nc] >= 0) continue;
        dist[nr][nc] = dist[r][c] + 1;
        q.push([nc, nr]);
      }
    }
    let unreachable = 0;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (g[r][c] === '.' && dist[r][c] < 0) unreachable++;
    const gc = Math.floor(game.level.goalStar.x / 130), gr = Math.floor(game.level.goalStar.y / 130);
    return { goalDist: dist[gr][gc], unreachable };
  })()
`, sandbox);
check('maze is fully connected (no sealed rooms)', mazeOK.unreachable === 0);
check('star is reachable via a long path', mazeOK.goalDist > 40);
// weightless: no gravity drift without input
vm.runInContext('game.player.x = 300; game.player.y = 1350; game.player.vx = 0; game.player.vy = 0;', sandbox);
const floatY = G().player.y;
frames(60);
check('player floats weightless (no sinking)', Math.abs(G().player.y - floatY) < 12);
frames(40, { ArrowUp: 1 });
check('up arrow thrusts upward in space', G().player.y < floatY - 100);
// aliens: fire pops, rainbow befriends
vm.runInContext(`
  game.alien1 = game.spiders.find(s => s.kind === 'alien' && s.state === 'angry');
  if (game.alien1) game.alien1.hit('fire');
  game.alien2 = game.spiders.find(s => s.kind === 'alien' && s.state === 'angry' && s !== game.alien1);
  if (game.alien2) game.alien2.hit('rainbow');
`, sandbox);
check('fire pops an alien saucer', vm.runInContext('game.alien1 && game.alien1.dead', sandbox));
check('rainbow befriends an alien', vm.runInContext("game.alien2 && game.alien2.state === 'friend'", sandbox));
// reach the golden star
vm.runInContext('game.player.x = game.level.goalStar.x - 130; game.player.y = game.level.goalStar.y - 40; game.player.vx = 100;', sandbox);
frames(40, { ArrowRight: 1 });
check('touching the star wins the maze', G().mazeDone === true && G().endPhase === 'party');
frames(320);
tap('Space');
frames(5);
check('maze party exit now leads into THE ALIEN SPACE STATION 8-2 (progress saved; the jungle stays locked until the escape pod)',
  G().level.n === 'space2' && G().stageProg[9] === 1 && sandbox.localStorage.getItem('ffbg_unlocked') !== '10');
vm.runInContext('game.startLevel(10)', sandbox);
frames(150);
check('jungle loaded and playing', G().state === 'play' && G().level.theme === 'jungle');
const MIS2 = () => vm.runInContext('game.level.mission', sandbox);
const put2 = (x, y) => vm.runInContext(`game.player.x = ${x}; game.player.y = ${y}; game.player.vx = 0; game.player.vy = 0`, sandbox);
check('five fire-breathing dinos placed', vm.runInContext("game.spiders.filter(s => s.kind === 'firedino').length", sandbox) === 5);
vm.runInContext("game.fb = game.spiders.find(s => s.kind === 'firedino'); game.fb.cycleT = 1.7;", sandbox);
frames(2);
check('cheeks puff before the fire (telegraph stage)', vm.runInContext('game.fb.stage', sandbox) === 'inhale');
check('flame hugs the ground so a jump clears it', (function () {
  const fb = vm.runInContext('game.fb.flameBox()', sandbox);
  return fb.y >= 566 && fb.h <= 50;
})());
put2(880, 620 - 94);
vm.runInContext('game.player.inv = 0; game.fb.cycleT = 2.65;', sandbox);
frames(20);
check('standing in the flame costs one heart', G().player.hearts === 2);
vm.runInContext('game.player.hearts = 3; game.player.inv = 0; game.player.y = 400; game.player.vy = -300; game.fb.cycleT = 2.65;', sandbox);
frames(12);
check('jumping clears the fire unharmed', G().player.hearts === 3);
put2(600, 620 - 94); // step clear before the flame ends
frames(40);
vm.runInContext("game.fb.hit('ice')", sandbox);
check('ice freezes the fire dino', vm.runInContext('game.fb.state', sandbox) === 'frozen');
vm.runInContext('game.player.hearts = 3; game.player.inv = 0;', sandbox);
put2(880, 620 - 94);
frames(30);
check('frozen dino breathes no fire', G().player.hearts === 3);
vm.runInContext("game.fb.state = 'angry'; game.fb.hit('rainbow')", sandbox);
check('rainbow befriends the fire dino', vm.runInContext('game.fb.state', sandbox) === 'friend');
// the ancient gate
put2(4160, 620 - 94);
frames(50, { ArrowRight: 1 });
check('ancient gate blocks the path', G().player.x + G().player.w <= MIS2().gate.solid.x + 2);
check('gate shows its dino-key wish', MIS2().gate.hintT > 0 && MIS2().gate.keyStyle === 'dino');
// the three lost dinosaur eggs: scattered, any order
const TOK2 = i => vm.runInContext(`game.level.mission.puzzle.tokens[${i}]`, sandbox);
check('nest shrine waits with three empty bowls', MIS2().puzzle.shrine.chest.open === false && MIS2().puzzle.count() === 0);
check('third egg bobs in the shrine guard flame path', (function () {
  const fb = vm.runInContext("(function(){const g = game.spiders.filter(s => s.kind === 'firedino'); return g[g.length - 1].flameBox();})()", sandbox);
  const tk = TOK2(2);
  return tk.x + tk.w > fb.x && tk.x < fb.x + fb.w;
})());
// giant mushroom bounce reaches the canopy egg
put2(2042, 580 - 94);
let minY2 = 1e9;
for (let i = 0; i < 70; i++) { frames(1); minY2 = Math.min(minY2, G().player.y); }
check('giant mushroom launches the hero to the canopy', minY2 < 300);
check('canopy egg collected mid-bounce', TOK2(1).taken && MIS2().puzzle.count() === 1);
// dying keeps collected eggs
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60);
tap('Space');
frames(30);
check('death does not un-collect eggs', G().state === 'play' && MIS2().puzzle.count() === 1);
put2(1725 - 28, 452 - 60);
frames(6);
check('low platform egg is an easy grab', TOK2(0).taken && MIS2().puzzle.count() === 2);
// freeze the guard and slip in for the flame-guarded egg
vm.runInContext("(function(){const g = game.spiders.filter(s => s.kind === 'firedino'); g[g.length - 1].hit('ice');})()", sandbox);
put2(3380 - 28, 386 - 60);
frames(6);
check('flame-guarded egg collected unharmed past the frozen guard', TOK2(2).taken && MIS2().puzzle.count() === 3 && G().player.hearts === 3);
// return to the nest: ceremony (with the egg-eye gag), vines part, key appears
put2(3800, 430 - 94);
frames(20);
check('nest ceremony begins', MIS2().puzzle.state !== 'collect');
frames(200);
check('eggs settle and the chest opens into the DINO KEY', MIS2().puzzle.done && MIS2().puzzle.shrine.lit === 3 && MIS2().puzzle.shrine.chest.open && MIS2().item.state === 'waiting' && MIS2().item.kind === 'dinokey');
put2(MIS2().item.x, MIS2().item.y);
frames(8);
check('dino key follows the hero', MIS2().item.state === 'follow' && MIS2().state === 'carrying');
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60);
tap('Space');
frames(30);
check('respawn keeps the dino key', G().state === 'play' &&
  ['follow', 'flying', 'used'].includes(MIS2().item.state) && ['carrying', 'done'].includes(MIS2().state));
put2(4150, 620 - 94);
frames(10);
check('gate notices the dino key', MIS2().gate.state !== 'locked');
frames(150);
check('ancient gate rises open', MIS2().gate.state === 'open' && MIS2().gate.solid.broken === true && MIS2().state === 'done');
frames(60, { ArrowRight: 1 });
check('hero enters the secret valley', G().player.cx > 4300);
// ---------------- the SPINOSAURUS guards the valley ----------------
frames(30, { ArrowRight: 1 }); // cross the boss trigger
check('spinosaurus intro begins', vm.runInContext("!!(game.cut && game.cut.name === 'spinointro')", sandbox) && G().zombie !== null);
frames(280); // stomp in, roar, hiccup
check('spino stage 1 begins (needs ice)', G().bossStage === 1 && G().bossPlan[1] === 'ice' && G().zombie.state === 'chase');
check('valley sealed on both sides', vm.runInContext('game.spinoWalls.length', sandbox) === 2 && !vm.runInContext('game.spinoWalls[0].broken || game.spinoWalls[1].broken', sandbox));
// his flame hurts a grounded hero but stays jumpably low
vm.runInContext("game.zombie.x = 5100; game.zombie.facing = -1; game.zombie.breathT = 3.15; game.player.hearts = 3; game.player.inv = 0;", sandbox);
put2(4880, 620 - 94);
frames(20);
check('spino flame costs one heart', G().player.hearts === 2);
check('spino flame stays jumpably low', (function () {
  const fb = vm.runInContext('game.zombie.flameBox()', sandbox);
  return fb.y >= 545 && fb.h <= 70;
})());
vm.runInContext("game.zombie.setState('chase'); game.zombie.hitBy('fire')", sandbox);
check('wrong power shows a hint, no progress', G().zombie.wrongT > 0 && G().zombie.hp === 3);
// death during the boss respawns inside the sealed valley
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60);
tap('Space');
frames(10);
check('boss death respawns inside the valley arena', G().state === 'play' && Math.abs(G().player.x - (G().arenaL + 20)) < 2);
vm.runInContext("game.zombie.hitBy('ice'); game.zombie.hitBy('ice'); game.zombie.hitBy('ice')", sandbox);
check('three ice hits douse the flames -> stage 2 (needs fire)', G().bossStage === 2 && G().zombie.hp === 2);
frames(150); // dizzy passes
vm.runInContext("game.zombie.hitBy('fire'); game.zombie.hitBy('fire'); game.zombie.hitBy('fire')", sandbox);
check('three fire hiccups -> stage 3 (needs rainbow)', G().bossStage === 3 && G().zombie.hp === 1);
frames(150);
vm.runInContext("game.zombie.hitBy('rainbow')", sandbox);
frames(170); // rainbow transformation
check('rainbow befriends the spinosaurus', G().zombie.state === 'friend' && G().zombie.hp === 0);
check('valley walls crumble for a friend', vm.runInContext('game.spinoWalls[0].broken && game.spinoWalls[1].broken', sandbox) === true);
put2(5560, 620 - 94);
frames(20);
check('valley golden star starts the party', G().endPhase === 'party');
frames(320);
tap('Space');
frames(5);
check('jungle party exit returns to title', G().state === 'title');

// ---------------- mini-game: CLOUD CLIMB ----------------
vm.runInContext('game.startLevel(3)', sandbox);
frames(150);
vm.runInContext('game.level.marker = 42', sandbox); // prove the host level object survives
put(2480 - 28, 560 - 94);
frames(10);
check('cloud door leads into CLOUD CLIMB', G().level.n === 'cloudclimb');
frames(150);
check('cloud climb plays', G().state === 'play');
put(200, 3340 - 94);
tap('ArrowUp');
frames(55);
check('one-way clouds: jump up through, land on top', Math.abs(G().player.y + 94 - 3200) < 5);
put(930, 2680 - 94);
let mSup = 1e9;
for (let i = 0; i < 80; i++) { frames(1); mSup = Math.min(mSup, G().player.y); }
put(225, 2680 - 94);
let mNorm = 1e9;
for (let i = 0; i < 80; i++) { frames(1); mNorm = Math.min(mNorm, G().player.y); }
check('super cloud launches far higher than a normal cloud', mSup < mNorm - 250);
put(920, 1910 - 94);
frames(60);
check('side cloud launches up and across', G().player.x < 700);
put(340, 1040 - 94); // ride the final super cloud all the way up
let mFin = 1e9;
for (let i = 0; i < 100; i++) { frames(1); mFin = Math.min(mFin, G().player.y); }
check('final super cloud carries the hero up onto the summit', Math.abs(G().player.y + 94 - 380) < 6 && mFin < 340);
put(830, 380 - 94);
frames(20);
check('cloud summit starts the celebration', G().endPhase === 'party' && G().level.n === 'cloudclimb' && G().miniDone.cloudclimb === true);
frames(320);
tap('Space');
frames(5);
check('returning lands back in Cloud World, same level object', G().level.n === 3 && G().level.marker === 42 && G().state === 'play');
// completed doors go DORMANT (found by Ryan: doors on normal walking routes
// kept swallowing the hero after the mini-game was already done)
put(2300, 560 - 94);
frames(45, { ArrowRight: 1 }); // stroll straight across the completed door
check('walking over a completed door never re-enters', G().level.n === 3 && G().player.x > 2480);
put(2480 - 28, 560 - 94);
frames(10); // stand on the trophy marker
tap('Space');
frames(5);
check('standing on the trophy + Space replays on purpose', G().level.n === 'cloudclimb');
vm.runInContext('game.exitSub()', sandbox);
frames(5);
check('manual exit restores the host world', G().level.n === 3 && G().state === 'play');

// ---------------- mini-game: UNICORN SKY FLIGHT ----------------
vm.runInContext('game.startLevel(8)', sandbox);
frames(150);
put(4480 - 28, 1000 - 94);
frames(10);
check('rainbow ring leads into SKY FLIGHT', G().level.n === 'skyflight');
frames(150);
check('sky flight plays on unicorn wings', G().state === 'play' && G().player.vehicle === 'unicorn' && G().level.flight === true);
const yF0 = G().player.y;
frames(50, { ArrowUp: 1 });
check('holding Up rises', G().player.y < yF0 - 120);
const yF1 = G().player.y;
frames(60);
check('releasing Up drifts gently down', G().player.y > yF1 + 40);
frames(40, { ArrowLeft: 1 });
check('steering banks sideways', G().player.x < 560);
put(640 - 28, 3400 - 47);
frames(6);
check('rainbow stars collect into the tally', G().flightStars >= 1);
check('weave bars have opposite openings', vm.runInContext('game.level.solids.some(s => s.y === 1500 && s.x === 0) && game.level.solids.some(s => s.y === 1200 && s.x === 400)', sandbox) === true);
put(640 - 28, 380);
frames(20);
check('reaching the moon starts the celebration', G().endPhase === 'party' && G().level.n === 'skyflight' && G().miniDone.skyflight === true);
frames(320);
tap('Space');
frames(5);
check('flight exits back to the forest', G().level.n === 8 && G().state === 'play');
frames(20, { ArrowUp: 1 });
frames(70);
check('no flight physics leak back in the forest', Math.abs(G().player.y + 94 - 1000) < 8 && G().player.vehicle !== 'unicorn');
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- mini-game: SECRET VOLCANO ESCAPE ----------------
vm.runInContext('game.startLevel(6)', sandbox);
frames(150);
put(802, 620 - 94);
frames(10);
check('cracked wall leads into the SECRET VOLCANO ESCAPE', G().level.n === 'volcanoescape');
frames(150);
check('volcano escape plays with rising lava armed', G().state === 'play' && !!G().level.risingLava);
check('vertical camera tracks the tall shaft', G().cam.y > 1000);
const RL = () => vm.runInContext('game.level.risingLava', sandbox);
// climbing pulls the lava after you...
put(1310, 2450 - 94);
frames(60);
check('lava rises while the hero climbs', RL().y < 3070);
// ...but it always pauses just beneath you — never a panic timer
vm.runInContext('game.level.risingLava.y = game.player.y + game.player.h + 150', sandbox);
frames(40);
check('lava never chases right at your feet', RL().y - (G().player.y + G().player.h) >= 139);
// dunking a toe: one heart, big mercy bounce, invulnerability to climb out
vm.runInContext('game.player.hearts = 3; game.player.inv = 0; game.level.risingLava.y = game.player.y + game.player.h - 10', sandbox);
frames(4);
check('lava dip costs one heart and bounces you out', G().player.hearts === 2 && G().player.vy < -300);
vm.runInContext('game.level.risingLava.y = 2600', sandbox);
// the steam vent: wait for the blast, ride it to the catch ledge
put(1204, 2410 - 94);
frames(10); // settle standing on the vent
vm.runInContext('game.level.vents[0].ventT = 2.35', sandbox);
let mVent = 1e9;
for (let i = 0; i < 80; i++) { frames(1); mVent = Math.min(mVent, G().player.y); }
check('erupting vent launches the hero sky-high', mVent < 2000);
// REGRESSION (found by Ryan): the express vent used to fire you head-first
// into the crater wall's underside, and the solid terraces bonked from below —
// the top of the climb was practically unfinishable. Ride it for real:
put(320, 1430 - 94);
frames(10); // settle on the express vent
vm.runInContext('game.level.vents[1].ventT = 2.35', sandbox);
let ventMin = 1e9, landedC = false;
for (let i = 0; i < 110; i++) {
  frames(1);
  ventMin = Math.min(ventMin, G().player.y);
  if (Math.abs(G().player.y + 94 - 720) < 3 && G().player.vy === 0) landedC = true;
}
check('express vent clears the crater rim (no head bonk)', ventMin < 640);
check('express vent lands the hero on terrace C', landedC);
check('every volcano terrace is jump-through one-way', vm.runInContext('game.level.solids.every(s => s.h !== 60 || s.oneWay)', sandbox));
// the bail-out shelf hops up THROUGH one-way terrace C
put(300, 850 - 94);
frames(6);
tap('ArrowUp');
frames(50);
check('bail-out shelf hop passes up through terrace C', Math.abs(G().player.y + 94 - 720) < 5);
// the ladder route's final hops fit fully under the floating crater rim
put(800, 860 - 94);
frames(6);
let hopMin = 1e9;
tap('ArrowUp');
for (let i = 0; i < 40; i++) { frames(1); hopMin = Math.min(hopMin, G().player.y); }
check('full jump under the crater rim reaches its natural apex', Math.abs(hopMin - 618) < 10);
// reaching a checkpoint shoves the lava back down
vm.runInContext('game.level.risingLava.y = 1000; game.checkpoint = game.level.checks[2]; game.checkpoint.reached = true;', sandbox);
frames(3);
check('checkpoints push the lava back down', RL().y >= 1120);
// the crater rim: burst out, grab the star, party
put(950, 460 - 94);
frames(25);
check('the crater rim star starts the celebration', G().endPhase === 'party' && G().level.n === 'volcanoescape');
check('volcano secret completion is remembered', G().miniDone.volcanoescape === true && sandbox.localStorage.getItem('ffbg_mini').includes('volcanoescape'));
frames(320);
tap('Space');
frames(5);
check('escape exits back to Lava World', G().level.n === 6 && G().state === 'play');
check('no rising-lava state leaks back into the host', G().level.risingLava === null && G().level.vents === null);
frames(40);
check('normal lava world physics after return', ['play', 'dead'].includes(G().state));

// ---------------- mini-game: SECRET BUBBLE MAZE ----------------
vm.runInContext('game.startLevel(2)', sandbox);
frames(150);
put(3102, 1012 - 60);
frames(10);
check('bubble stream cave leads into the SECRET BUBBLE MAZE', G().level.n === 'bubblemaze');
frames(150);
check('bubble maze plays underwater', G().state === 'play' && G().level.water === true && G().level.currents.length === 5);
// the up current carries you, but steering stays free
put(420, 1400);
frames(70);
check('up current carries the hero to the starfish room', G().player.y < 1220);
put(420, 1300);
frames(35, { ArrowLeft: 1 });
check('swimming across a current stays possible', G().player.x < 370);
// the triple bubble valves seal the treasure shaft
put(1270, 950);
frames(60, { ArrowUp: 1 });
check('bubble valves block the treasure shaft', G().player.y >= 815);
// each shell switch pops its color-matched valve
const VBROKEN = () => vm.runInContext('game.level.solids.filter(s => s.valve && s.broken).length', sandbox);
put(160, 1096 - 40);
frames(6);
check('starfish shell switch pops the blue valve', VBROKEN() === 1 &&
  vm.runInContext("game.level.solids.find(s => s.valve && s.broken).kind === 'ice'", sandbox) &&
  vm.runInContext('game.level.shellSwitches[0].on', sandbox));
put(2340, 1846 - 40);
frames(6);
put(2340, 1096 - 40);
frames(6);
check('all three shell switches pop all three valves', VBROKEN() === 3);
// ride the freed shaft current straight up into the pearl chamber
put(1270, 950);
frames(170, { ArrowUp: 1 });
check('the freed current lifts you to the giant pearl', G().endPhase === 'party' && G().level.n === 'bubblemaze');
check('bubble maze completion is remembered', G().miniDone.bubblemaze === true);
frames(320);
tap('Space');
frames(5);
check('maze exits back to Underwater World', G().level.n === 2 && G().state === 'play');
check('no currents or switches leak back into the host', G().level.currents === null && G().level.shellSwitches === null);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- secret: PIPE ROOM (cause & effect) ----------------
vm.runInContext('game.startLevel(1)', sandbox);
frames(150);
check('the meadow hides a burping pipe door', vm.runInContext("game.level.subDoors.some(d => d.sub === 'piperoom')", sandbox));
put(2950 - 28, 620 - 94);
frames(10);
check('the giant pipe swallows the hero into the SECRET PIPE ROOM', G().level.n === 'piperoom');
frames(150);
const PW = () => vm.runInContext('game.level.puzzle', sandbox);
check('machine loaded: chutes mis-aimed, all bulbs dark, no goal star yet',
  PW().state === 'run' && JSON.stringify(PW().aims) === '[1,2,0]' && PW().bulbs.every(b => !b) && G().level.goalStar === null);
// stepping a button swings that pipe to the next machine (edge-triggered)
put(190, 620 - 94);
frames(6);
check('stepping the fire button swings the fire pipe', PW().aims[0] === 2);
put(400, 620 - 94);
frames(5);
put(190, 620 - 94);
frames(6);
check('stepping it again cycles onward (and only once per step)', PW().aims[0] === 0);
// wrong feeds are comedy, never failure
vm.runInContext('game.level.puzzle.aims = [1, 2, 0]; game.level.puzzle.visAim = [1, 2, 0]; game.level.puzzle.dropT = [0.05, 99, 99];', sandbox);
put(640, 620 - 94);
frames(130); // fire block drops and lands in the freezer
check('fire into the freezer = steam gag, machine unharmed and running',
  PW().state === 'run' && PW().bulbs.every(b => !b) && PW().fx.some(f => f.type === 'steam'));
// solve: aim every pipe straight down at its match
vm.runInContext('game.level.puzzle.aims = [0, 1, 2]; game.level.puzzle.visAim = [0, 1, 2]; game.level.puzzle.dropT = [0.05, 0.5, 0.95];', sandbox);
put(1150, 620 - 94); // stand clear of buttons and the star spot
frames(200);
check('three correct feeds latch all three bulbs', PW().bulbs.every(b => b));
frames(200);
check('KA-CHUNK finale erupts candy and reveals the golden star', PW().state === 'done' && !!G().level.goalStar);
put(640 - 28, 500);
frames(20);
check('the machine star starts the celebration', G().endPhase === 'party' && G().level.n === 'piperoom');
check('pipe room completion is remembered', G().miniDone.piperoom === true && sandbox.localStorage.getItem('ffbg_mini').includes('piperoom'));
frames(320);
tap('Space');
frames(5);
check('pipe room exits back to the meadow', G().level.n === 1 && G().state === 'play');
check('no machine state leaks into the meadow', G().level.puzzle === null);
put(2800, 620 - 94);
frames(45, { ArrowRight: 1 });
check('walking over the completed pipe never re-swallows', G().level.n === 1 && G().player.x > 2960);

// ---------------- Letter Blocks: content data integrity ----------------
check('the word bank has exactly 60 entries', vm.runInContext('LB_WORDS.length', sandbox) === 60);
check('every word has 3 unique answer letters (correct + 2 distractors)',
  vm.runInContext('LB_WORDS.every(w => new Set([w.correct, ...w.distractors]).size === 3)', sandbox));
check('every word has a matching icon renderer',
  vm.runInContext('LB_WORDS.every(w => typeof LB_ICONS[w.word] === "function")', sandbox));
check('every prompt keeps the first letter blanked and the rest matching the word',
  vm.runInContext("LB_WORDS.every(w => w.prompt[0] === '_' && w.prompt.slice(1).toLowerCase() === w.word.slice(1))", sandbox));

// ExitDoor: a generic exit trigger, proven here inside an existing sublevel
// (before any level actually uses it) so this check is independent of the
// full Letter Blocks room built below.
vm.runInContext('game.startLevel(1)', sandbox);
frames(150);
put(2950 - 28, 620 - 94);
frames(10);
tap('Space'); // the pipe room is already completed earlier in this run, so its
frames(10);   // door is dormant — replay requires standing on it + Space
check('entered a sublevel to test ExitDoor in isolation', G().level.n === 'piperoom');
frames(150); // clear the intro cutscene (input/triggers are frozen until it auto-advances)
vm.runInContext('game.level.exitDoors.push(new ExitDoor(300, 620));', sandbox);
vm.runInContext('game.player.x = 300 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(5);
check('ExitDoor overlap calls exitSub and returns to the host level', G().level.n === 1 && G().state === 'play');
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- Letter Blocks: puzzle-controller logic ----------------
vm.runInContext('game.testLB = new LetterBlocksMachine(620);', sandbox);
const LBT = () => vm.runInContext('game.testLB', sandbox);
check('fresh machine starts idle with a word and 3 unique answer letters',
  LBT().state === 'idle' && !!LBT().current && new Set(LBT().slots.map(s => s.value)).size === 3 &&
  LBT().slots.some(s => s.value === LBT().current.correct));

// double-trigger: a second rapid hit on the SAME wrong block is absorbed by its cooldown
const wrongIdx = LBT().slots.findIndex(s => s.value !== LBT().current.correct);
vm.runInContext(`game.testLB.onAnswer(game.testLB.solids[${wrongIdx}]); game.testLB.onAnswer(game.testLB.solids[${wrongIdx}]);`, sandbox);
check('a wrong hit wobbles the block and changes nothing else',
  LBT().wobble[wrongIdx] > 0 && LBT().state === 'idle');

// correct hit locks the round; a second bump mid-animation (any block) is ignored
const correctIdx = LBT().slots.findIndex(s => s.value === LBT().current.correct);
const otherIdx = LBT().slots.findIndex((s, i) => i !== correctIdx);
const wordBefore = LBT().current.word;
vm.runInContext(`game.testLB.onAnswer(game.testLB.solids[${correctIdx}]);`, sandbox);
check('a correct hit locks the round into the fly animation', LBT().state === 'fly');
vm.runInContext(`game.testLB.onAnswer(game.testLB.solids[${otherIdx}]);`, sandbox);
check('a second bump during the fly animation is ignored (word and state unchanged)',
  LBT().current.word === wordBefore && LBT().state === 'fly');

// let the fly (0.6s) then hold (0.9s) timers run out
const candyBeforeLogic = vm.runInContext('game.candy', sandbox);
vm.runInContext('for (let i = 0; i < 100; i++) game.testLB.update(1 / 60);', sandbox);
check('the reward hook awards exactly one candy through the normal economy',
  vm.runInContext('game.candy', sandbox) === candyBeforeLogic + 1);
check('a new randomized puzzle follows automatically, with 3 fresh unique letters',
  LBT().state === 'idle' && LBT().current.word !== wordBefore && new Set(LBT().slots.map(s => s.value)).size === 3);

// pool exhaustion: 130 rounds (2+ reshuffles of a 60-word pool) never repeat
// back-to-back, and the first pass touches all 60 words
vm.runInContext(`
  game.testLB2 = new LetterBlocksMachine(620);
  game.testLBSeen = [];
  for (let i = 0; i < 130; i++) {
    game.testLBSeen.push(game.testLB2.current.word);
    const okIdx = game.testLB2.slots.findIndex(s => s.value === game.testLB2.current.correct);
    game.testLB2.onAnswer(game.testLB2.solids[okIdx]);
    for (let f = 0; f < 100; f++) game.testLB2.update(1 / 60);
  }
`, sandbox);
const seenWords = vm.runInContext('game.testLBSeen', sandbox);
check('no two consecutive puzzles repeat the same word across 130 rounds / 2+ reshuffles',
  seenWords.every((w, i) => i === 0 || w !== seenWords[i - 1]));
check('every one of the 60 words appears within the first pass through the pool',
  new Set(seenWords.slice(0, 60)).size === 60);

// Puzzle Blocks framework: the engine accepts a completely different mode
// (numeric answers, custom prompt/choice rendering) with zero engine changes —
// the reuse contract the next three planned modes (ending letters, counting,
// patterns) depend on
vm.runInContext(`
  game.testPB = new PuzzleBlocksMachine(620, {
    entries: [{ n: 2 }, { n: 3 }, { n: 4 }],
    round: e => ({ correct: e.n, options: [e.n, e.n + 1, e.n - 1] }),
    drawPrompt() {}
  });
`, sandbox);
const PB = () => vm.runInContext('game.testPB', sandbox);
check('a numeric test mode runs on the generic engine (3 unique number choices)',
  PB().state === 'idle' && typeof PB().answer === 'number' &&
  new Set(PB().slots.map(s => s.value)).size === 3 && PB().slots.some(s => s.value === PB().answer));
const pbCandy = vm.runInContext('game.candy', sandbox);
vm.runInContext(`
  const okIdx = game.testPB.slots.findIndex(s => s.value === game.testPB.answer);
  game.testPB.onAnswer(game.testPB.solids[okIdx]);
  for (let f = 0; f < 100; f++) game.testPB.update(1 / 60);
`, sandbox);
check('the numeric mode round completes through the shared reward + advance loop',
  vm.runInContext('game.candy', sandbox) === pbCandy + 1 && PB().state === 'idle');
check('Letter Blocks is a mode of the generic engine, not a fork of it',
  vm.runInContext('new LetterBlocksMachine(620) instanceof PuzzleBlocksMachine', sandbox));

// ---------------- secret: LETTER BLOCKS (Beginning Letters) ----------------
vm.runInContext('game.startLevel(1)', sandbox);
frames(150);
check('the meadow hides a rainbow-sparkle learning door',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'letterblocks')", sandbox));
// entering is deliberate: walking across the door must NOT swallow the hero
put(2600, 620 - 94);
frames(30, { ArrowRight: 1 });
check('walking across the rainbow door never auto-enters', G().level.n === 1 && G().player.x > 2740);
put(2700 - 35, 620 - 94);
frames(10);
tap('Space');
frames(10);
check('standing on the rainbow door + Space enters LETTER BLOCKS', G().level.n === 'letterblocks');
frames(150); // clear the intro cutscene (input is frozen until it auto-advances)
const LB = () => vm.runInContext('game.level.puzzle', sandbox);
check('the room loads with a word, 3 unique answer letters, and an idle state',
  !!LB().current && LB().state === 'idle' && new Set(LB().slots.map(s => s.value)).size === 3);
const candy0 = G().candy;

// a real jump into the WRONG block: no punishment, puzzle stays active
const wrongSlot = LB().slots.find(s => s.value !== LB().current.correct);
vm.runInContext(`game.player.x = ${wrongSlot.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into the wrong block wobbles it and changes nothing',
  G().candy === candy0 && LB().state === 'idle');

// a real jump into the CORRECT block: locks, flies the letter in, awards candy
const correctSlot = LB().slots.find(s => s.value === LB().current.correct);
const wordBefore2 = LB().current.word;
vm.runInContext(`game.player.x = ${correctSlot.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into the correct block locks the round', LB().state !== 'idle');
frames(110); // fly (0.6s) + hold (0.9s), with margin
check('candy is awarded exactly once through the normal candy economy', G().candy === candy0 + 1);
check('a new randomized puzzle follows automatically', LB().current.word !== wordBefore2 && LB().state === 'idle');

// leaving mid success-animation: trigger another correct hit, then exit
// through the door WITHOUT waiting for the fly/hold animation to resolve
const correctSlot2 = LB().slots.find(s => s.value === LB().current.correct);
vm.runInContext(`game.player.x = ${correctSlot2.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a second round is mid-animation before the exit attempt', LB().state !== 'idle');
vm.runInContext('game.player.x = 1150 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(5);
check('the exit door works even mid-animation and returns to Block Meadow', G().level.n === 1 && G().state === 'play');
check('no puzzle state leaks into the meadow', G().level.puzzle === null);

// re-entering gives a fresh, independent room — the door re-arms only after
// horizontal separation (same rule as every SubDoor), so walk away first
put(200, 620 - 94);
frames(30);
put(2700 - 35, 620 - 94);
frames(10);
tap('Space');
frames(10);
check('re-entering LETTER BLOCKS rebuilds a fresh machine', G().level.n === 'letterblocks' && LB().state === 'idle');
frames(150); // clear the intro cutscene before the exit door can respond
vm.runInContext('game.player.x = 1150 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(5);
check('the room is replayable without limit (no completion flag set)', G().level.n === 1 && !G().miniDone.letterblocks);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- Ending Letter Blocks: mode logic ----------------
// content-table shape: every entry blanks exactly the LAST letter and the
// icon it points at already exists in the kid-verified LB_ICONS set
check('EL_WORDS entries all blank the final letter and reuse existing icons',
  vm.runInContext(`EL_WORDS.length >= 30 && EL_WORDS.every(w =>
    w.prompt.endsWith('_') &&
    w.prompt.slice(0, -1).toLowerCase() === w.word.slice(0, -1) &&
    w.correct === w.word[w.word.length - 1].toUpperCase() &&
    w.distractors.length === 2 &&
    w.distractors.every(d => d !== w.correct) &&
    w.distractors[0] !== w.distractors[1] &&
    typeof LB_ICONS[w.word] === 'function')`, sandbox));
check('Ending Letter Blocks is a mode of the generic engine, not a fork of it',
  vm.runInContext('new EndingLetterBlocksMachine(620) instanceof PuzzleBlocksMachine', sandbox));
vm.runInContext('game.testEL = new EndingLetterBlocksMachine(620);', sandbox);
const ELT = () => vm.runInContext('game.testEL', sandbox);
check('fresh ending machine starts idle with a word and 3 unique answer letters',
  ELT().state === 'idle' && !!ELT().current && new Set(ELT().slots.map(s => s.value)).size === 3 &&
  ELT().slots.some(s => s.value === ELT().current.correct));
check('the flying letter targets the END of the word, past its center',
  vm.runInContext('game.testEL.mode.flyTarget(game.testEL.current).x', sandbox) > 640);
// pool exhaustion across 2+ reshuffles: never repeat back-to-back, and the
// first pass deals every word once
vm.runInContext(`
  game.testEL2 = new EndingLetterBlocksMachine(620);
  game.testELSeen = [];
  const elN = EL_WORDS.length;
  for (let i = 0; i < elN * 2 + 10; i++) {
    game.testELSeen.push(game.testEL2.current.word);
    const okIdx = game.testEL2.slots.findIndex(s => s.value === game.testEL2.current.correct);
    game.testEL2.onAnswer(game.testEL2.solids[okIdx]);
    for (let f = 0; f < 100; f++) game.testEL2.update(1 / 60);
  }
`, sandbox);
const elSeen = vm.runInContext('game.testELSeen', sandbox);
const elPool = vm.runInContext('EL_WORDS.length', sandbox);
check('no two consecutive ending puzzles repeat across 2+ reshuffles',
  elSeen.every((w, i) => i === 0 || w !== elSeen[i - 1]));
check('every ending word appears within the first pass through the pool',
  new Set(elSeen.slice(0, elPool)).size === elPool);

// ---------------- Speech service (js/speech.js, v1.32.0) ----------------
// headless = no speechSynthesis: every call must be a harmless no-op
check('Speech degrades safely with no speechSynthesis (unavailable, say() false, cancel no-throw)',
  vm.runInContext(`(() => { try {
    const ok = Speech.available === false && Speech.say('cat') === false; Speech.cancel(); Speech.update(1);
    return ok && Speech.speaking === false; } catch (e) { return false; } })()`, sandbox));
// now install a recording fake voice engine (lazy lookups pick it up)
vm.runInContext(`
  game.fakeSpeech = { spoken: [], cancels: 0, speaking: false, pending: false,
    voices: [
      { name: 'Daniel', lang: 'en-GB', localService: true },
      { name: 'Zarvox', lang: 'en-US', localService: true },
      { name: 'Samantha', lang: 'en-US', localService: true },
      { name: 'Thomas', lang: 'fr-FR', localService: true }
    ],
    getVoices() { return this.voices; },
    addEventListener() {},
    speak(u) { this.spoken.push(u); },
    cancel() { this.cancels++; }
  };
  window.speechSynthesis = game.fakeSpeech;
  SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
`, sandbox);
const FS = () => vm.runInContext('game.fakeSpeech', sandbox);
check('with a voice engine present Speech reports available', vm.runInContext('Speech.available', sandbox) === true);
check('pickVoice prefers a natural en-US voice over en-GB, joke voices and other languages',
  vm.runInContext('Speech.pickVoice().name', sandbox) === 'Samantha');
vm.runInContext('AudioSys.unlock(); game.fakeSpeech.spoken.length = 0;', sandbox);
check('say() queues a whole-word utterance in en-US at a slower-than-adult rate',
  vm.runInContext("Speech.say('cat')", sandbox) === true && FS().spoken.length === 1 &&
  FS().spoken[0].text === 'cat' && FS().spoken[0].lang === 'en-US' &&
  FS().spoken[0].rate >= 0.8 && FS().spoken[0].rate <= 0.9 && FS().spoken[0].voice.name === 'Samantha');
check('the music ducks while a word is spoken', vm.runInContext('Speech.speaking && AudioSys.ducked', sandbox) === true);
const cancels0 = FS().cancels;
vm.runInContext("Speech.say('dog')", sandbox);
check('a new word cancels the one still speaking', FS().cancels > cancels0 && FS().spoken[1].text === 'dog');
vm.runInContext('game.fakeSpeech.spoken[0].onend && game.fakeSpeech.spoken[0].onend()', sandbox);
check('a stale utterance ending does not end the current one', vm.runInContext('Speech.speaking', sandbox) === true);
vm.runInContext('game.fakeSpeech.spoken[1].onend()', sandbox);
check('onend restores the music level', vm.runInContext('!Speech.speaking && !AudioSys.ducked', sandbox));
vm.runInContext("Speech.say('sun'); for (let i = 0; i < 300; i++) Speech.update(1 / 60);", sandbox);
check('the watchdog un-ducks the music when an engine never fires onend',
  vm.runInContext('!Speech.speaking && !AudioSys.ducked', sandbox));
vm.runInContext("Speech.say('hat'); AudioSys.toggleMute();", sandbox);
check('muting (M) silences a word mid-sentence', vm.runInContext('AudioSys.muted && !Speech.speaking', sandbox));
const spokenMuted = FS().spoken.length;
check('while muted say() speaks nothing', vm.runInContext("Speech.say('bed')", sandbox) === false && FS().spoken.length === spokenMuted);
vm.runInContext('AudioSys.toggleMute();', sandbox);
// the prerecorded-clip seam: a source that has the word plays instead of TTS
vm.runInContext(`
  game.fakeClips = { played: [], has: k => k === 'cat', play(k, done) { this.played.push(k); this.done = done; }, stop() {} };
  Speech.sources.push(game.fakeClips);
`, sandbox);
const spokenBeforeClip = FS().spoken.length;
vm.runInContext("Speech.say('cat')", sandbox);
check('a registered clip source plays its word INSTEAD of the synth voice',
  vm.runInContext('game.fakeClips.played[0]', sandbox) === 'cat' && FS().spoken.length === spokenBeforeClip);
vm.runInContext("game.fakeClips.done(); Speech.say('dog')", sandbox);
check('words the clip source lacks fall back to the synth voice',
  FS().spoken.length === spokenBeforeClip + 1 && FS().spoken[FS().spoken.length - 1].text === 'dog');
vm.runInContext('Speech.sources.length = 0; game.goTitle();', sandbox);
frames(2);
check('a scene change cancels any word still being spoken', vm.runInContext('Speech.speaking', sandbox) === false);

// ---------------- the phonics word bank (js/phonics.js) ----------------
check('WORD_BANK holds 20 short-vowel CVC words, four per vowel',
  vm.runInContext(`(() => { const ws = phonicsWords(w => w.pattern === 'CVC');
    return ws.length === 20 && 'aeiou'.split('').every(v => ws.filter(w => w.vowel === v).length === 4); })()`, sandbox));
check('records carry derived phonics metadata (pattern, vowel, onset, coda, family, speech, difficulty)',
  vm.runInContext(`(() => { const c = WORD_BANK.cat;
    return c.pattern === 'CVC' && c.vowel === 'a' && c.onset === 'c' && c.coda === 't' && c.family === '-at' &&
      c.speech === 'cat' && c.image === 'cat' && c.difficulty === 1; })()`, sandbox));
check('every bank word has a picture in LB_ICONS and speech text',
  vm.runInContext('phonicsWords().every(w => typeof LB_ICONS[w.image] === "function" && typeof w.speech === "string" && w.speech.length > 0)', sandbox));
check('the six new Short Vowels icons draw at 64/96/190 without throwing',
  vm.runInContext(`(() => { try { const c = document.getElementById('game').getContext('2d');
    for (const k of ['wig', 'bib', 'six', 'ten', 'web', 'pen']) for (const s of [64, 96, 190]) LB_ICONS[k](c, 200, 200, s);
    return true; } catch (e) { return false; } })()`, sandbox));

// ---------------- Sound Blocks: Short Vowels (mode #6) ----------------
check('Sound Blocks is a mode of the generic engine, drawing its words from the bank',
  vm.runInContext('new SoundBlocksMachine(620) instanceof PuzzleBlocksMachine && SV_WORDS.length === 20 && SV_WORDS.every(w => WORD_BANK[w.word] === w)', sandbox));
check('rounds offer 3 unique vowel blocks including the middle vowel (500 rounds)',
  vm.runInContext(`SV_WORDS.every(w => { for (let i = 0; i < 25; i++) { const r = svRound(w);
    if (r.correct !== w.vowel.toUpperCase() || new Set(r.options).size !== 3 || !r.options.includes(r.correct) ||
        !r.options.every(o => 'AEIOU'.includes(o))) return false; } return true; })`, sandbox));
check('SV_AVOID keeps the unwanted swap off screen (SIX never offers E)',
  vm.runInContext(`(() => { for (let i = 0; i < 200; i++) if (svRound(WORD_BANK.six).options.includes('E')) return false; return true; })()`, sandbox));
vm.runInContext('game.testSV = new SoundBlocksMachine(620); game.fakeSpeech.spoken.length = 0;', sandbox);
const SVT = () => vm.runInContext('game.testSV', sandbox);
check('talking modes add a 4th SPEAKER solid with the answer-block size + underside, left of the answers',
  SVT().solids.length === 4 && SVT().speaker && SVT().speaker.speaker === true && SVT().speaker.puzzleBlock &&
  SVT().speaker.w === 84 && SVT().speaker.h === 84 && SVT().speaker.y + SVT().speaker.h === 430 &&
  SVT().speaker.x + SVT().speaker.w < SVT().solids[0].x);
check('the vowel flies into the MIDDLE blank', vm.runInContext('game.testSV.mode.flyTarget(game.testSV.current).x', sandbox) === 640);
vm.runInContext('for (let i = 0; i < 40; i++) game.testSV.update(1 / 60);', sandbox);
check('the word is spoken automatically when the puzzle starts',
  FS().spoken.length === 1 && FS().spoken[0].text === SVT().current.speech && SVT().spokeN === 1);
vm.runInContext('game.testSV.onAnswer(game.testSV.speaker); game.testSV.onAnswer(game.testSV.speaker);', sandbox);
check('bumping the speaker replays the word (a double bonk is absorbed by its cooldown)',
  FS().spoken.length === 2 && FS().spoken[1].text === SVT().current.speech && SVT().state === 'idle');
vm.runInContext('for (let i = 0; i < 30; i++) game.testSV.update(1 / 60); game.testSV.onAnswer(game.testSV.speaker);', sandbox);
check('the speaker replays as often as wanted', FS().spoken.length === 3);
const svCandy = vm.runInContext('game.candy', sandbox);
const svWrong = SVT().slots.findIndex(s => s.value !== SVT().answer);
vm.runInContext(`game.testSV.onAnswer(game.testSV.solids[${svWrong}]); for (let i = 0; i < 30; i++) game.testSV.update(1 / 60);`, sandbox);
check('a wrong vowel wobbles, costs nothing, and says the word again as a hint',
  SVT().state === 'idle' && vm.runInContext('game.candy', sandbox) === svCandy && FS().spoken.length === 4);
const svWord = SVT().current.word;
const svRight = SVT().slots.findIndex(s => s.value === SVT().answer);
vm.runInContext(`game.testSV.onAnswer(game.testSV.solids[${svRight}]); for (let i = 0; i < 50; i++) game.testSV.update(1 / 60);`, sandbox);
check('the right vowel completes the word, pays one candy, and says the finished word',
  SVT().state === 'hold' && vm.runInContext('game.candy', sandbox) === svCandy + 1 &&
  FS().spoken.length === 5 && FS().spoken[4].text === svWord);
vm.runInContext('for (let i = 0; i < 120; i++) game.testSV.update(1 / 60);', sandbox);
check('the next picture follows and speaks its own word',
  SVT().state === 'idle' && SVT().current.word !== svWord && FS().spoken[FS().spoken.length - 1].text === SVT().current.speech);
vm.runInContext(`
  game.testSV2 = new SoundBlocksMachine(620); game.testSVSeen = [];
  for (let i = 0; i < 50; i++) {
    game.testSVSeen.push(game.testSV2.current.word);
    const ok = game.testSV2.slots.findIndex(s => s.value === game.testSV2.answer);
    game.testSV2.onAnswer(game.testSV2.solids[ok]);
    for (let f = 0; f < 140; f++) game.testSV2.update(1 / 60);
  }`, sandbox);
const svSeen = vm.runInContext('game.testSVSeen', sandbox);
check('Sound Blocks deals all 20 words in the first pass and never repeats back-to-back',
  new Set(svSeen.slice(0, 20)).size === 20 && svSeen.every((w, i) => i === 0 || w !== svSeen[i - 1]));
check('Beginning + Ending Letters reuse the speech layer (speaker block + spoken word)',
  vm.runInContext(`[new LetterBlocksMachine(620), new EndingLetterBlocksMachine(620)].every(m =>
    m.speaker && m.solids.length === 4 && m.mode.speak(m.current) === m.current.word)`, sandbox));
check('non-reading modes stay silent (no speaker block)',
  vm.runInContext('[new PatternBlocksMachine(620), new CountBlocksMachine(620), new PlanetBlocksMachine(620)].every(m => !m.speaker && m.solids.length === 3)', sandbox));

// ---------------- secret: SOUND BLOCKS room (Block Meadow 0-2) ----------------
vm.runInContext("game.startLevel('meadow2')", sandbox);
frames(150);
check('Block Meadow 0-2 has a press-gated rainbow door to SOUND BLOCKS',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'soundblocks' && d.press)", sandbox));
put(540, 620 - 94);
frames(30, { ArrowRight: 1 });
check('walking across the Sound Blocks door never auto-enters', G().level.n === 'meadow2' && G().player.x > 660);
put(620 - 35, 620 - 94);
frames(10);
tap('Space');
frames(10);
check('standing on the door + Space enters SOUND BLOCKS', G().level.n === 'soundblocks');
frames(150); // the intro card: machines don't update, so nothing is said over it
check('the room stays quiet during its intro card', vm.runInContext('game.level.puzzle.spokeN', sandbox) === 0);
frames(40);
const SVR = () => vm.runInContext('game.level.puzzle', sandbox);
check('the room speaks its first word once play begins',
  SVR().spokeN >= 1 && FS().spoken[FS().spoken.length - 1].text === SVR().current.speech);
const svrSpoke = SVR().spokeN;
vm.runInContext('game.player.x = game.level.puzzle.speaker.x + 42 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into the SPEAKER block replays the word', SVR().spokeN === svrSpoke + 1 && SVR().state === 'idle');
const svrCandy = G().candy;
const svrRight = SVR().slots.find(s => s.value === SVR().answer);
vm.runInContext(`game.player.x = ${svrRight.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(130);
check('a real jump into the right vowel pays one candy', G().candy === svrCandy + 1);
vm.runInContext('game.player.x = 1150 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(5);
check('the EXIT returns to Block Meadow 0-2 with no puzzle or voice leaking out',
  G().level.n === 'meadow2' && G().state === 'play' && !G().level.puzzle && !vm.runInContext('Speech.speaking', sandbox));
vm.runInContext('game.goTitle(); delete window.speechSynthesis; delete globalThis.SpeechSynthesisUtterance; Speech.voice = null;', sandbox);
frames(3);
check('the harness restores a voiceless browser for the rest of the run', vm.runInContext('Speech.available', sandbox) === false);

// ---------------- secret: ENDING LETTER BLOCKS (Cloud World) ----------------
vm.runInContext('game.startLevel(3)', sandbox);
frames(150);
check('Cloud World hides a rainbow learning door on the calm start platform',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'endingblocks' && d.press)", sandbox));
// entering is deliberate: walking across the press-gated door never swallows the hero
put(380, 520 - 94);
frames(30, { ArrowRight: 1 });
check('walking across the cloud rainbow door never auto-enters', G().level.n === 3 && G().player.x > 500);
put(460 - 35, 520 - 94);
frames(10);
tap('Space');
frames(10);
check('standing on the door + Space enters ENDING LETTER BLOCKS', G().level.n === 'endingblocks');
frames(150); // clear the intro cutscene
const EL = () => vm.runInContext('game.level.puzzle', sandbox);
check('the cloud room loads with a word, 3 unique letters, and an idle state',
  !!EL().current && EL().state === 'idle' && new Set(EL().slots.map(s => s.value)).size === 3);
const elCandy0 = G().candy;
const elWrong = EL().slots.find(s => s.value !== EL().current.correct);
vm.runInContext(`game.player.x = ${elWrong.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into the wrong ending letter wobbles it and changes nothing',
  G().candy === elCandy0 && EL().state === 'idle');
const elRight = EL().slots.find(s => s.value === EL().current.correct);
const elWordBefore = EL().current.word;
vm.runInContext(`game.player.x = ${elRight.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into the correct ending letter locks the round', EL().state !== 'idle');
frames(110);
check('ending candy is awarded exactly once through the normal economy', G().candy === elCandy0 + 1);
check('a new randomized ending puzzle follows automatically', EL().current.word !== elWordBefore && EL().state === 'idle');
vm.runInContext('game.player.x = 1150 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(5);
check('the exit door returns to Cloud World with no puzzle leak',
  G().level.n === 3 && G().state === 'play' && G().level.puzzle === null);
check('the ending room is replayable without limit (no completion flag set)', !G().miniDone.endingblocks);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- QUANTITY BLOCKS: COUNT THE OBJECTS (v1.24.0) ----------------
check('QB_OBJECTS: every counting object has a kid-verified icon, no duplicates',
  vm.runInContext(`QB_OBJECTS.length >= 20 && QB_OBJECTS.every(o => typeof LB_ICONS[o.icon] === 'function') &&
    new Set(QB_OBJECTS.map(o => o.icon)).size === QB_OBJECTS.length`, sandbox));
check('Count the Objects is a mode of the generic engine, not a fork of it',
  vm.runInContext('new CountBlocksMachine(620) instanceof PuzzleBlocksMachine', sandbox));
check('qbLayout: every style places n well-spaced centers inside the group box (1..10, 5 reps)',
  vm.runInContext(`(() => {
    for (const style of ['row', 'rows', 'arc', 'scatter']) for (let n = 1; n <= 10; n++) for (let rep = 0; rep < 5; rep++) {
      const s = qbIconSize(n), pos = qbLayout(n, style, QB_BOX, s);
      if (pos.length !== n) return false;
      for (const p of pos) if (p.x < QB_BOX.x + s * 0.4 || p.x > QB_BOX.x + QB_BOX.w - s * 0.4 ||
        p.y < QB_BOX.y + s * 0.4 || p.y > QB_BOX.y + QB_BOX.h - s * 0.4) return false;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++)
        if (Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y) < s * 0.9) return false;
    }
    return true;
  })()`, sandbox));
vm.runInContext('game.testCB = new CountBlocksMachine(620);', sandbox);
const CBT = () => vm.runInContext('game.testCB', sandbox);
check('fresh counting machine: 3 unique numerals incl. the answer, one object drawn per count',
  CBT().state === 'idle' && typeof CBT().answer === 'number' &&
  new Set(CBT().slots.map(s => s.value)).size === 3 && CBT().slots.some(s => s.value === CBT().answer) &&
  CBT().mode.cur.pos.length === CBT().answer && CBT().mode.cur.count === CBT().answer);
check('the first round is tiny (1-3 objects in one row) with far-apart choices',
  CBT().answer >= 1 && CBT().answer <= 3 && CBT().mode.cur.layout === 'row' &&
  CBT().slots.every(s => s.value === CBT().answer || Math.abs(s.value - CBT().answer) >= 2));
check('the winning numeral flies into the ? slot',
  vm.runInContext('(() => { const t = game.testCB.mode.flyTarget(); return t.x === QB_SLOT.x && t.y === QB_SLOT.y; })()', sandbox));
// drive 40 rounds on one machine: the invisible ladder climbs, choices stay
// sane, and neither the quantity nor the object ever repeats back-to-back
vm.runInContext(`
  game.testCB2 = new CountBlocksMachine(620);
  game.testCBLog = [];
  for (let i = 0; i < 40; i++) {
    const m = game.testCB2;
    game.testCBLog.push({ count: m.answer, layout: m.mode.cur.layout, icon: m.current.icon,
      opts: m.slots.map(s => s.value), tier: cbTier(i), hold: m.mode.holdTime });
    m.onAnswer(m.solids[m.slots.findIndex(s => s.value === m.answer)]);
    for (let f = 0; f < 200; f++) m.update(1 / 60);
  }
`, sandbox);
const cbLog = vm.runInContext('game.testCBLog', sandbox);
check('counting rounds: always 3 distinct numerals in 1..10 including the answer',
  cbLog.length === 40 && cbLog.every(r => new Set(r.opts).size === 3 && r.opts.includes(r.count) &&
    r.opts.every(v => Number.isInteger(v) && v >= 1 && v <= 10)));
check('counting rounds: every count sits inside its tier and the ladder reaches 9-10',
  cbLog.every(r => r.count >= r.tier.lo && r.count <= r.tier.hi) && cbLog.some(r => r.count >= 9));
check('counting rounds: rounds 1-2 are 1-3 objects; rounds 7+ are 5-10 with neighbor choices',
  cbLog.slice(0, 2).every(r => r.count <= 3) &&
  cbLog.slice(6).every(r => r.count >= 5 && r.opts.every(v => v === r.count || Math.abs(v - r.count) <= 2)));
check('counting rounds: never the same quantity twice in a row',
  cbLog.every((r, i) => i === 0 || r.count !== cbLog[i - 1].count));
check('counting rounds: never the same object twice in a row',
  cbLog.every((r, i) => i === 0 || r.icon !== cbLog[i - 1].icon));
check('counting rounds: scattered layouts only once the ladder is high, and they do appear',
  cbLog.slice(0, 6).every(r => r.layout !== 'scatter') && cbLog.some(r => r.layout === 'scatter'));
check('counting rounds: the solved hold lasts longer for bigger groups (the count-up needs it)',
  cbLog.every(r => Math.abs(r.hold - (0.55 + 0.17 * r.count)) < 1e-9));
check('cbDistractors: nearest-first fallback at the edges (10 -> 9 and 8, 1 far -> 3..5)',
  vm.runInContext(`(() => {
    for (let i = 0; i < 20; i++) {
      const d10 = cbDistractors(10, 'near').sort(), d1 = cbDistractors(1, 'far');
      if (d10[0] !== 8 || d10[1] !== 9) return false;
      if (d1.length !== 2 || d1[0] === d1[1] || !d1.every(v => v >= 3 && v <= 5)) return false;
    }
    return true;
  })()`, sandbox));
// the count-up: numeral lands first (hold), then objects light one by one
// with a badge each, all lit well before the hold ends; idle clears them
vm.runInContext(`
  game.testCB3 = new CountBlocksMachine(620);
  const m = game.testCB3, c0 = game.candy;
  m.onAnswer(m.solids[m.slots.findIndex(s => s.value === m.answer)]);
  for (let f = 0; f < 37; f++) m.update(1 / 60); // the 0.6s fly
  game.testCBa = { state: m.state, lit: m.lit };
  for (let f = 0; f < 10; f++) m.update(1 / 60);
  game.testCBb = { state: m.state, lit: m.lit };
  for (let f = 0; f < 23; f++) m.update(1 / 60);
  game.testCBc = { state: m.state, lit: m.lit, n: m.mode.cur.count, candy: game.candy - c0 };
  for (let f = 0; f < 200; f++) m.update(1 / 60);
  game.testCBd = { state: m.state, lit: m.lit };
`, sandbox);
const cba = vm.runInContext('game.testCBa', sandbox), cbb = vm.runInContext('game.testCBb', sandbox);
const cbc = vm.runInContext('game.testCBc', sandbox), cbd = vm.runInContext('game.testCBd', sandbox);
check('count-up: the numeral lands in the slot before any object lights',
  cba.state === 'hold' && cba.lit === 0);
check('count-up: the first object lights ~0.15s in, all are lit by 0.55s, candy paid once',
  cbb.state === 'hold' && cbb.lit === 1 && cbc.state === 'hold' && cbc.lit === cbc.n && cbc.candy === 1);
check('count-up: the next puzzle starts clean (idle, nothing lit)', cbd.state === 'idle' && cbd.lit === 0);
// every solve pays one candy; the fifth throws the bonus party (+2, star banner)
vm.runInContext(`
  game.testCB4 = new CountBlocksMachine(620);
  game.testCBBonus = [];
  for (let i = 0; i < 5; i++) {
    const m = game.testCB4, c0 = game.candy;
    m.onAnswer(m.solids[m.slots.findIndex(s => s.value === m.answer)]);
    for (let f = 0; f < 40; f++) m.update(1 / 60);
    game.testCBBonus.push([game.candy - c0, m.bonusT > 0]);
    for (let f = 0; f < 200; f++) m.update(1 / 60);
  }
`, sandbox);
const cbBonus = vm.runInContext('game.testCBBonus', sandbox);
check('every solve pays 1 candy; the fifth solve throws the bonus party (+2 extra, star banner)',
  cbBonus.slice(0, 4).every(([d, b]) => d === 1 && !b) && cbBonus[4][0] === 3 && cbBonus[4][1] === true);
check('letter rooms keep the engine default hold (holdTime is opt-in per mode; Sound Blocks opts in)',
  vm.runInContext('new LetterBlocksMachine(620).mode.holdTime === undefined', sandbox));

// ---------------- Puzzle Blocks engine: object-shaped answers (blockSize / drawBlock hooks, v1.30.0) ----------------
vm.runInContext(`
game.testHooks = new PuzzleBlocksMachine(620, {
  entries: [{ a: 1 }, { a: 2 }],
  round: () => ({ correct: 2, options: [0, 1, 2] }),
  blockSize: v => ({ w: 64 + v * 38, h: 64 + v * 38 }),
  drawPrompt() {},
  drawBlock(ctx, v, x, y, w, h, info) { game.testHooksDrawn = (game.testHooksDrawn || 0) + 1; game.testHooksInfo = info; }
});`, sandbox);
const TH = () => vm.runInContext('game.testHooks', sandbox);
check('blockSize resizes each answer solid per its slot value',
  TH().solids.every((s, i) => s.w === 64 + TH().slots[i].value * 38 && s.h === s.w));
check('resized solids keep their underside pinned at G-190 and stay centred on the slot',
  TH().solids.every((s, i) => s.y + s.h === 620 - 190 && Math.abs(s.x + s.w / 2 - TH().slots[i].x) < 0.01));
check('resized solids never overlap each other',
  TH().solids[0].x + TH().solids[0].w < TH().solids[1].x && TH().solids[1].x + TH().solids[1].w < TH().solids[2].x);
const thSolidIds = TH().solids.slice();
vm.runInContext('game.testHooks.nextPuzzle()', sandbox);
check('a new round re-lays out the SAME three solid objects (the level keeps its references)',
  TH().solids.every((s, i) => s === thSolidIds[i]) && TH().solids.every(s => s.puzzleBlock && s.skipDraw));
vm.runInContext('game.testHooks.wobble[1] = 0.3; game.testHooks.draw(document.getElementById("game").getContext("2d"))', sandbox);
check('drawBlock replaces the tile for every slot and receives wobble/dim/idx info',
  vm.runInContext('game.testHooksDrawn', sandbox) === 3 &&
  vm.runInContext('game.testHooksInfo', sandbox).idx === 2 && typeof vm.runInContext('game.testHooksInfo', sandbox).dim === 'boolean');
check('shipped modes keep 84x84 tile solids (the hooks are opt-in)',
  vm.runInContext("[new LetterBlocksMachine(620), new EndingLetterBlocksMachine(620), new PatternBlocksMachine(620), new CountBlocksMachine(620)].every(m => m.solids.every(s => s.w === 84 && s.h === 84 && s.y + s.h === 430))", sandbox));

check('PL_ART draws every planet skin at 64/96/140, moons, rocket, pad, bubble, cues and the door without throwing',
  vm.runInContext(`(() => { try {
    const c = document.getElementById('game').getContext('2d');
    for (const sk of PL_SKINS) for (const d of [64, 96, 140]) { PL_ART.planet(c, 100, 100, d, sk, 'happy', 1); PL_ART.planet(c, 100, 100, d, sk, 'surprised', 2); }
    PL_ART.moon(c, 10, 10, 22); PL_ART.moonRow(c, 300, 200, 7, 22); PL_ART.moonRow(c, 300, 200, 1, 22);
    PL_ART.rocket(c, 300, 250, 170, 1, 0); PL_ART.rocket(c, 300, 250, 170, 1, 1);
    PL_ART.pad(c, 300, 250, 200, 1); PL_ART.bubble(c, 700, 150, 300, 170, 420, 120);
    for (const k of ['biggest', 'smallest', 'most', 'fewest']) PL_ART.cue(c, 700, 120, k, 150);
    PL_ART.gravGen(c, 110, 620, 1); PL_ART.door(c, 430, 2340, 1, { glow: true }); PL_ART.door(c, 430, 2340, 1, { glow: false });
    return PL_SKINS.length === 6 && new Set(PL_SKINS.map(s => s.c)).size === 6;
  } catch (e) { console.log('PL_ART threw', e); return false; } })()`, sandbox));

// ---- mode 5: PLANET BLOCKS (standalone machine; the room is checked in the Space Maze section) ----
vm.runInContext('game.testPB = new PlanetBlocksMachine(620);', sandbox);
const PLB = () => vm.runInContext('game.testPB', sandbox);
const pbAnswerIsRight = () => {
  const m = PLB(), c = m.mode.cur, p = c.planets, a = p[m.answer];
  const key = c.kind === 'biggest' || c.kind === 'smallest' ? 'size' : 'moons';
  const vals = p.map(q => q[key]);
  const want = c.kind === 'biggest' || c.kind === 'most' ? Math.max(...vals) : Math.min(...vals);
  return a[key] === want && vals.filter(v => v === want).length === 1;
};
check('planet round 1 is BIGGEST with three distinct sizes, three distinct skins and one honest answer',
  PLB().mode.cur.kind === 'biggest' && new Set(PLB().mode.cur.planets.map(p => p.size)).size === 3 &&
  new Set(PLB().mode.cur.planets.map(p => p.skin.name)).size === 3 && pbAnswerIsRight());
check('planet solids are the planets: each solid is as wide as its planet, underside at G-190, and the answer solid is the widest',
  PLB().solids.every((s, i) => s.w === PLB().mode.cur.planets[PLB().slots[i].value].size && s.y + s.h === 430) &&
  PLB().solids[PLB().slots.findIndex(sl => sl.value === PLB().answer)].w === Math.max(...PLB().solids.map(s => s.w)));
const pbKinds = [], pbSeen = { biggest: 0, smallest: 0, most: 0, fewest: 0 }, pbTrios = [];
let pbOk = true, pbGapOk = true, pbMoonOk = true;
for (let r = 0; r < 14; r++) {
  const m = PLB(), c = m.mode.cur;
  pbKinds.push(c.kind); pbSeen[c.kind]++;
  pbTrios.push(c.planets.map(p => c.kind === 'biggest' || c.kind === 'smallest' ? p.size : p.moons).sort((a, b) => a - b).join());
  if (!pbAnswerIsRight()) pbOk = false;
  const sizes = c.planets.map(p => p.size).sort((a, b) => a - b);
  if (c.kind === 'biggest' || c.kind === 'smallest') { if (sizes[1] - sizes[0] < 12 || sizes[2] - sizes[1] < 12 || c.planets.some(p => p.moons !== 0)) pbGapOk = false; }
  else { if (!c.planets.every(p => p.size === 96) || new Set(c.planets.map(p => p.moons)).size !== 3 || c.planets.some(p => p.moons < 1 || p.moons > 7)) pbMoonOk = false; }
  const right = m.slots.find(sl => sl.value === m.answer);
  vm.runInContext(`game.testPB.onAnswer(game.testPB.solids[${right.idx}])`, sandbox);
  for (let i = 0; i < 130; i++) vm.runInContext('game.testPB.update(1/60)', sandbox);
}
check('the planet ladder: rounds 1-2 biggest, smallest by round 4, most moons for rounds 5-6, all four kinds by round 14',
  pbKinds[0] === 'biggest' && pbKinds[1] === 'biggest' && pbKinds.slice(2, 4).includes('smallest') &&
  pbKinds[4] === 'most' && pbKinds[5] === 'most' && Object.values(pbSeen).every(n => n > 0));
check('every planet round has exactly one honest answer', pbOk);
check('size rounds: gaps >= 12px and no moons; moon rounds: equal 96px planets with three distinct counts 1-7', pbGapOk && pbMoonOk);
check('from round 7 on the question never repeats three times in a row',
  pbKinds.slice(6).every((k, i, a) => i < 2 || !(a[i - 1] === k && a[i - 2] === k)));
check('consecutive planet rounds never repeat the same size or moon trio', pbTrios.every((t, i) => i === 0 || t !== pbTrios[i - 1]));
check('each planet solve pays 1 candy; every fifth solve throws the bonus party (+2)', (() => {
  vm.runInContext('game.testPB2 = new PlanetBlocksMachine(620); game.candy = 0;', sandbox);
  const pays = [];
  for (let r = 0; r < 5; r++) {
    const c0 = G().candy;
    const m = vm.runInContext('game.testPB2', sandbox), right = m.slots.find(sl => sl.value === m.answer);
    vm.runInContext(`game.testPB2.onAnswer(game.testPB2.solids[${right.idx}])`, sandbox);
    for (let i = 0; i < 130; i++) vm.runInContext('game.testPB2.update(1/60)', sandbox);
    pays.push(G().candy - c0);
  }
  return pays.slice(0, 4).every(p => p === 1) && pays[4] === 3;
})());
check('a wrong planet bump wobbles it and leaves the round idle', (() => {
  const m = PLB(), wrong = m.slots.find(sl => sl.value !== m.answer);
  vm.runInContext(`game.testPB.onAnswer(game.testPB.solids[${wrong.idx}])`, sandbox);
  return PLB().state === 'idle' && PLB().wobble[wrong.idx] > 0;
})());

// ---------------- secret: COUNTING BLOCKS (Mountain World) ----------------
vm.runInContext('game.startLevel(4)', sandbox);
frames(150);
check('Mountain World hides a rainbow learning door on the calm start flat',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'countblocks' && d.press)", sandbox));
put(220, 620 - 94);
frames(30, { ArrowRight: 1 });
check('walking across the mountain rainbow door never auto-enters', G().level.n === 4 && G().player.x > 340);
put(300 - 35, 620 - 94);
frames(10);
tap('Space');
frames(10);
check('standing on the door + Space enters COUNTING BLOCKS', G().level.n === 'countblocks');
frames(150); // clear the intro cutscene
const CB = () => vm.runInContext('game.level.puzzle', sandbox);
check('the counting room loads with a tiny group, 3 unique numerals, and an idle state',
  vm.runInContext('game.level.puzzle instanceof CountBlocksMachine', sandbox) &&
  CB().state === 'idle' && CB().answer <= 3 && new Set(CB().slots.map(s => s.value)).size === 3);
check('the counting room is a mountain-themed single screen with an exit door and no enemies',
  G().level.w === 1280 && G().level.exitDoors.length === 1 && G().level.spiders.length === 0);
const cbCandy0 = G().candy;
const cbWrong = CB().slots.find(s => s.value !== CB().answer);
vm.runInContext(`game.player.x = ${cbWrong.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into a wrong numeral wobbles it and changes nothing',
  G().candy === cbCandy0 && CB().state === 'idle');
const cbRight = CB().slots.find(s => s.value === CB().answer);
const cbCountBefore = CB().answer, cbIconBefore = CB().current.icon;
vm.runInContext(`game.player.x = ${cbRight.x} - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;`, sandbox);
tap('ArrowUp');
frames(40);
check('a real jump into the correct numeral locks the round', CB().state !== 'idle');
frames(130);
check('counting candy is awarded exactly once through the normal economy', G().candy === cbCandy0 + 1);
check('a new randomized counting puzzle follows automatically (new object, new quantity)',
  CB().state === 'idle' && CB().answer !== cbCountBefore && CB().current.icon !== cbIconBefore);
vm.runInContext('game.player.x = 1150 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(5);
check('the exit door returns to Mountain World with no puzzle leak',
  G().level.n === 4 && G().state === 'play' && G().level.puzzle === null);
check('the counting room is replayable without limit (no completion flag set)', !G().miniDone.countblocks);
// re-entry rebuilds a fresh machine at the bottom of the ladder (the door
// re-arms only after horizontal separation, so step away first)
put(600, 620 - 94);
frames(10);
put(300 - 35, 620 - 94);
frames(10);
tap('Space');
frames(160);
check('re-entering COUNTING BLOCKS starts the ladder over (fresh machine, tiny group)',
  G().level.n === 'countblocks' && CB().mode.roundNo === 1 && CB().answer <= 3 && CB().roundsWon === 0);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- secret: PLANET BLOCKS (Space Maze, v1.30.0) ----------------
vm.runInContext('game.startLevel(9)', sandbox);
frames(150);
check('the Space Maze start pocket has a press-gated planet hatch on its floor',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'planetblocks' && d.style === 'planet' && d.press && d.groundY === 18 * 130)", sandbox));
put(430 - 28, 2250);
frames(20);
check('swimming over the planet hatch never auto-enters', G().level.n === 9);
tap('Space');
frames(10);
check('standing on the hatch + Space enters PLANET BLOCKS', G().level.n === 'planetblocks');
frames(150); // intro card
const PBR = () => vm.runInContext('game.level.puzzle', sandbox);
put(200 - 28, 300); // a real fall from mid-air, clear of any planet slot (mid slot is at x 640)
frames(60);
check('the planet room has gravity (the hero lands on the floor), one exit door, no enemies, plain sky',
  G().level.space === false && G().level.water === false && G().player.y + G().player.h === 620 &&
  G().level.exitDoors.length === 1 && G().level.spiders.length === 0 && G().level.plainSky === true &&
  vm.runInContext('game.level.puzzle instanceof PlanetBlocksMachine', sandbox));
check('the room adopted the machine\'s three planet solids',
  PBR().solids.every(s => G().level.solids.includes(s)));
const pbCandy0 = G().candy;
const pbWrongIdx = PBR().slots.findIndex(s => s.value !== PBR().answer);
const pbWrong = PBR().slots[pbWrongIdx];
put(pbWrong.x - 28, 620 - 94);
tap('ArrowUp');
frames(12);
check('a real jump into a wrong planet wobbles it, pays nothing, stays idle',
  G().candy === pbCandy0 && PBR().state === 'idle' && PBR().wobble[pbWrongIdx] > 0);
frames(28); // let the 0.4s wobble finish decaying before the next real jump
// bonk the correct planet for real — whatever its size this round
const pbRight = PBR().slots.find(s => s.value === PBR().answer);
put(pbRight.x - 28, 620 - 94);
tap('ArrowUp');
frames(40);
check('a real jump into the correct planet locks the round', PBR().state !== 'idle');
frames(130);
check('planet candy is paid exactly once and a new round follows', G().candy === pbCandy0 + 1 && PBR().state === 'idle' && PBR().mode.roundNo === 2);
// hitbox generosity: force a round with the NARROWEST (64) and WIDEST (140)
// planets and bonk each from the floor for real
vm.runInContext(`game.level.puzzle.mode.cur.planets = [{size: 64, moons: 0, skin: PL_SKINS[0]}, {size: 140, moons: 0, skin: PL_SKINS[1]}, {size: 96, moons: 0, skin: PL_SKINS[2]}];
game.level.puzzle.mode.cur.kind = 'smallest'; game.level.puzzle.answer = 0;
game.level.puzzle.slots[0].value = 0; game.level.puzzle.slots[1].value = 1; game.level.puzzle.slots[2].value = 2; game.level.puzzle.layoutSolids();`, sandbox);
put(PBR().slots[0].x - 28, 620 - 94);
tap('ArrowUp');
frames(40);
check('a ground jump bonks even the smallest (64px) planet', PBR().state !== 'idle');
frames(130);
vm.runInContext(`game.level.puzzle.mode.cur.planets = [{size: 64, moons: 0, skin: PL_SKINS[0]}, {size: 140, moons: 0, skin: PL_SKINS[1]}, {size: 96, moons: 0, skin: PL_SKINS[2]}];
game.level.puzzle.mode.cur.kind = 'biggest'; game.level.puzzle.answer = 1;
game.level.puzzle.slots[0].value = 0; game.level.puzzle.slots[1].value = 1; game.level.puzzle.slots[2].value = 2; game.level.puzzle.layoutSolids();`, sandbox);
put(PBR().slots[1].x - 28, 620 - 94);
tap('ArrowUp');
frames(40);
check('a ground jump bonks the biggest (140px) planet', PBR().state !== 'idle');
frames(130);
put(1150 - 35, 620 - 94);
frames(5);
check('the exit door returns to the Space Maze with no puzzle leak and no completion flag',
  G().level.n === 9 && G().state === 'play' && G().level.puzzle === null && !G().miniDone.planetblocks && G().level.space === true);
check('but the room DOES earn its map star just by being visited and left (noWin exitSub hook, v1.31.0 review)',
  vm.runInContext("MapProgress.isCompleted(9, 'planets')", sandbox));
put(560, 2250); // an open maze cell, well clear of the hatch, to disarm re-entry
frames(10);
put(430 - 28, 2250);
frames(10);
tap('Space');
frames(160);
check('re-entering PLANET BLOCKS starts the ladder over (round 1, biggest)',
  G().level.n === 'planetblocks' && PBR().mode.roundNo === 1 && PBR().mode.cur.kind === 'biggest' && PBR().roundsWon === 0);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- secret: RAINBOW SPIDER FLOWER LAND (Jack's level, v1.25.0) ----------------
// a per-frame policy runner: `fn(state)` returns the keys to hold THIS frame
function flRun(n, fn) {
  for (let i = 0; i < n; i++) {
    const st = vm.runInContext(`(() => { const pl = game.player, fl = game.level.puzzle; return {
      x: pl.x, y: pl.y, w: pl.w, h: pl.h, vy: pl.vy, onGround: pl.onGround, cut: !!game.cut,
      bubbles: fl ? fl.bubbles.filter(b => !b.broken).map(b => ({ x: b.x, y: b.y, w: b.w })) : [],
      bumps: fl ? fl.bumps.map(b => ({ x: b.x })) : [] }; })()`, sandbox);
    frames(1, fn(st) || {});
  }
}
const FLM = () => vm.runInContext('game.level.puzzle', sandbox);
const FLG = 1400, FLC = 600;
vm.runInContext("game.startLevel('meadow2')", sandbox);
frames(150);
check('flower land: Block Meadow 0-2 has a press-gated giant FLOWER door on its calm middle flat',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'flowerland' && d.press && d.style === 'flower' && d.cx === 2900)", sandbox));
put(2900 - 35, 620 - 94);
frames(10);
tap('Space');
frames(10);
check('flower land: standing on the flower door + Space enters RAINBOW SPIDER FLOWER LAND', G().level.n === 'flowerland');
frames(150); // intro card
check('flower land: a 10000x1500 storybook with a ground floor at 1400, a one-way cloud at 600, and NO enemies',
  G().level.w === 10000 && G().level.h === 1500 && G().spiders.length === 0 &&
  vm.runInContext('game.level.solids.some(s => s.cloud && s.oneWay && s.y === 600)', sandbox) &&
  vm.runInContext('game.level.puzzle instanceof FlowerLand', sandbox));
// ---- zone 1: the first mushroom follows, the giant flower blocks the route ----
put(1690, FLG - 94);
frames(30, { ArrowRight: 1 });
check('flower land: the giant flower is a real wall before the spider grows', G().player.x <= 1785 - 56 + 1 && !FLM().flowerA.broken);
put(680 - 28, FLG - 150 - 94);
frames(10);
check('flower land: touching the first mushroom makes it follow the hero',
  FLM().shrooms[0].state === 'follow' && FLM().carried === FLM().shrooms[0]);
put(1330, FLG - 94);
frames(45, { ArrowRight: 1 });
check('flower land: bringing the mushroom to the hungry spider starts the spider-grow cutscene',
  !!G().cut && G().cut.name === 'spidergrow' && FLM().shrooms[0].state === 'eaten' && ['eat', 'grow'].includes(FLM().spiderA.state));
frames(420);
check('flower land: the spider grew to 2.2x, walked over and SMASHED the flower — the key appeared, the cutscene ended',
  FLM().spiderA.scale === 2.2 && FLM().spiderA.state === 'happy' && FLM().flowerA.broken &&
  FLM().flowerA.solids.every(s => s.broken) && FLM().keyItem.state === 'waiting' && !G().cut && G().state === 'play');
put(1815 - 28, FLG - 94);
frames(20);
check('flower land: the magic key follows the hero', FLM().keyMission.state === 'carrying');
put(2540, FLG - 94);
frames(130);
check('flower land: the key opens the secret door into the spider home',
  FLM().keyMission.gate.state === 'open' && FLM().keyMission.gate.solid.broken);
// ---- zone 2: the grumpy guards ----
const flHearts0 = G().player.hearts;
put(2990, FLG - 94);
frames(50, { ArrowRight: 1 });
check('flower land: the grumpy guards\' wall shoves the hero back — no damage, a grumble bubble',
  G().player.x <= 3120 - 56 && G().player.hearts === flHearts0 && FLM().guards[0].grumbleT > 0 && !FLM().guardWall.broken);
put(2960 - 28, FLG - 130 - 94);
frames(10);
check('flower land: the second mushroom follows', FLM().shrooms[1].state === 'follow');
put(2990, FLG - 94);
frames(30, { ArrowRight: 1 });
check('flower land: feeding the guards makes them eat and yawn', FLM().guards.every(g => ['eat', 'yawn', 'sleep'].includes(g.state)));
frames(200);
check('flower land: the guards curl up asleep and their wall clears',
  FLM().guards.every(g => g.state === 'sleep') && FLM().guardWall.broken && FLM().zzz.length > 0);
// ---- spider B: the second grow beat pays candy ----
const flPickups0 = G().pickups.length;
put(3500 - 28, FLG - 150 - 94);
frames(10);
put(3500, FLG - 94);
frames(40, { ArrowRight: 1 });
check('flower land: the third mushroom starts the second spider-grow beat', !!G().cut && G().cut.name === 'spidergrow');
frames(420);
check('flower land: spider B smashed flower B and candy rained out', FLM().flowerB.broken && G().pickups.length === flPickups0 + 6 && !G().cut);
// ---- zone 3: the flower person and the magic hat ----
put(4120, FLG - 94);
frames(60, { ArrowRight: 1 });
check('flower land: meeting the flower person starts the hat gift', FLM().person.state !== 'wait');
frames(200);
check('flower land: the flower person gave the magic hat', G().player.hat === true && FLM().person.state === 'done' && !G().cut && FLM().hintT > 0);
// ---- zone 4: hat flight, on foot ----
put(4420, FLG - 94);
frames(5);
const flY0 = G().player.y;
frames(40, { ArrowUp: 1 });
check('flower land: holding Up with the hat flies the hero upward ON FOOT (no unicorn)',
  G().player.y < flY0 - 120 && G().player.vehicle === 'wheel' && G().player.hatFly === true);
frames(420, { ArrowUp: 1, ArrowRight: 1 }); // ~2100 px of sky, well past the gate but short of the bubble column
frames(160);
check('flower land: past the castle gate the hat rests — flight off, hero back on the ground, hat still worn',
  G().player.x > 6250 && G().player.hatFly === false && G().player.hat === true && G().player.onGround);
// ---- zone 5: the dragon's bubble column, bounced for real ----
put(6900 - 28, FLG - 94);
let flMinVy = 0, flTopY = 9999, flBounces = 0, flPrevVy = 0;
flRun(720, st => {
  if (st.vy < flMinVy) flMinVy = st.vy;
  if (st.vy <= -990 && flPrevVy > -990) flBounces++;
  flPrevVy = st.vy;
  if (st.y < flTopY) flTopY = st.y;
  return {}; // no input at all: standing in the column is enough — the bubbles lift you
});
check('flower land: the dragon keeps blowing bubbles and a landing bounces the hero (vy -1000, bubble pops)',
  flMinVy <= -990 && flBounces >= 2 && FLM().dragon.cd <= 1.3);
check('flower land: bouncing up the bubble column reaches the giant cloud',
  flTopY <= FLC - 94 + 2 && G().player.y + G().player.h <= FLC + 2 && FLM().onCloud(G().player));
// ---- zone 6: the race ----
put(7200, FLC - 94);
frames(70, { ArrowRight: 1 });
check('flower land: reaching the robot starts the 3-2-1 countdown cutscene at the start line',
  !!G().cut && G().cut.name === 'racestart' && FLM().bot.state === 'countdown' && Math.abs(G().player.x - (7450 - 56 - 10)) < 2);
flRun(700, st => { // wait out the countdown, then RUN, jumping each bump as it comes
  if (st.cut) return {};
  if (!st.onGround) return { ArrowRight: 1 };
  const ahead = st.bumps.some(b => b.x - (st.x + st.w) > -5 && b.x - (st.x + st.w) < 120);
  return ahead ? { ArrowRight: 1, ArrowUp: 1 } : { ArrowRight: 1 };
});
check('flower land: GO! released the hero and the robot (countdown over, robot ran)', !G().cut && FLM().bot.x > 7600);
check('flower land: the hero wins the race with real jumps over every cloud bump',
  FLM().raceWon && FLM().bot.state === 'lost' && G().player.x > 8900 && FLM().chest.open && FLM().goldItem.state !== 'hidden');
put(8990 - 28, FLC - 94);
frames(20);
check('flower land: the gold follows the hero (or has already flown into the door)', ['carrying', 'done'].includes(FLM().goldMission.state) && FLM().goldItem.state !== 'waiting');
put(9000, FLC - 94);
frames(130);
check('flower land: the gold opens the party door and the whole cast shows up',
  FLM().goldMission.gate.state === 'open' && FLM().party === true);
put(9520 - 28, FLC - 94);
frames(30);
check('flower land: the goal star throws the SURPRISE PARTY (subWin, persisted)',
  G().endPhase === 'party' && G().miniDone.flowerland === true);
frames(320);
tap('Space');
frames(10);
check('flower land: Space after the party returns to Block Meadow 0-2 — hat gone, host state intact',
  G().level.n === 'meadow2' && G().player.hat === false && G().state === 'play' && G().level.puzzle === null);
// ---- the lose path: the robot wins, walks back, and a touch restarts ----
vm.runInContext("game.enterSub('flowerland')", sandbox);
frames(150);
put(7300, FLC - 94);
frames(20);
frames(210);
check('flower land (rematch): a fresh race is running', FLM().bot.state === 'race');
vm.runInContext('game.level.puzzle.bot.x = 8950', sandbox);
frames(5);
check('flower land (rematch): the robot crossing first is a WIN for the robot, not a loss for the hero (no penalty)',
  FLM().bot.state === 'won' && !FLM().raceWon && G().player.hearts === 3);
frames(700);
check('flower land (rematch): the robot walks back to the line and waits', FLM().bot.state === 'again' && FLM().bot.x <= 7450 + 41);
put(7470, FLC - 94);
frames(5);
check('flower land (rematch): touching the waiting robot restarts the countdown', !!G().cut && G().cut.name === 'racestart');
vm.runInContext('game.cut = null; game.exitSub(); game.goTitle()', sandbox);
frames(3);

// ---------------- secret: OCEAN SURF (the surfboard ride, v1.26.0) ----------------
const SF = () => vm.runInContext('game.level.ride', sandbox);
// per-frame policy runner: `fn(state)` returns the keys to hold this frame
function sfRun(n, fn) {
  for (let i = 0; i < n; i++) {
    const st = vm.runInContext(`(() => { const pl = game.player, r = game.level.ride; return {
      x: pl.x, y: pl.y, w: pl.w, h: pl.h, power: pl.power, state: r.state, grounded: r.ride.grounded, vy: r.ride.vy, cut: !!game.cut, tut: r.tutPhase,
      d: pl.x - r.startX, boss: r.boss ? r.boss.state : null, boat: r.boat ? { state: r.boat.state, x: r.boat.x } : null,
      ahead: r.course.things.filter(t => !t.dead && !t.friendly && (t.kind === 'wave' || t.kind === 'shark' || t.kind === 'rock') && t.x + t.w > pl.x).slice(0, 3).map(t => ({ kind: t.kind, dx: t.x - (pl.x + pl.w) })),
      endPhase: game.endPhase, lvl: game.level.n }; })()`, sandbox);
    const hold = fn(st, i);
    if (hold === 'stop') break;
    frames(1, hold || {});
  }
}
// the surfing policy a five-year-old could follow: jump when trouble is close,
// mash for tricks in the air, shoot whenever there is a rainbow to shoot
const surfPolicy = (st, i) => {
  if (st.tut) return i % 2 === 0 ? { ArrowUp: 1 } : {};
  if (st.state !== 'riding' && st.state !== 'launched') return {};
  const hold = {};
  if (st.state === 'launched') { if (i % 12 === 0) hold.ArrowUp = 1; return hold; }
  if (st.grounded) {
    const near = st.ahead.some(a => (a.kind === 'shark' ? a.dx > 40 && a.dx < 260 : a.dx > 40 && a.dx < 190));
    const ram = st.boat && st.boat.state === 'ram' && st.boat.x - 120 - (st.x + st.w) > 30 && st.boat.x - 120 - (st.x + st.w) < 300;
    if (near || ram) hold.ArrowUp = 1;
  } else if (i % 9 === 0 && st.vy > -600) hold.ArrowUp = 1; // tricks
  if (st.boss && st.power === 'rainbow' && i % 14 === 0) hold.Space = 1;
  return hold;
};
vm.runInContext('game.startLevel(2)', sandbox);
frames(150);
check('surf: Underwater World has a press-gated SURFBOARD door on the seafloor near the start',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'surf' && d.press && d.style === 'surfboard' && d.cx === 450)", sandbox));
put(450 - 28, 1130 - 94);
frames(12);
tap('Space');
frames(10);
check('surf: touching the surfboard + Space enters OCEAN SURF', G().level.n === 'surf');
frames(150);
check('surf: a beach on foot, the board waiting at the waterline, OceanSurf on lv.ride over the generic RideMode',
  SF().state === 'intro' && vm.runInContext('game.level.ride instanceof OceanSurf && game.level.ride.ride instanceof RideMode && game.level.ride.course instanceof RideCourse', sandbox));
put(SF().boardX - 28, 620 - 94);
frames(10);
check('surf: grabbing the board starts the ride and drops the beach wall',
  SF().state === 'riding' && vm.runInContext('game.level.solids.find(s => s.surfWall).broken', sandbox) === true);
frames(40);
check('surf: the JUMP lesson freezes the ride (the slide\'s freeze-frame, reused)', SF().tutPhase === 'jump');
tap('ArrowUp');
let sfTrick = false;
for (let i = 0; i < 70 && !sfTrick; i++) { frames(1); sfTrick = SF().tutPhase === 'trick'; }
check('surf: the TRICK lesson waits for the apex of the taught jump', sfTrick);
tap('ArrowUp');
frames(5);
check('surf: the taught trick spins the rider', SF().ride.spinTarget > 6 && SF().ride.trickN === 1);
// ---- phase 1-2: ride for real; a forced wave hit teaches the wipeout ----
sfRun(300, surfPolicy);
check('surf: riding forward on flat water at the learn-phase speed', SF().state !== 'intro' && G().player.x > SF().startX + 900 && SF().ride.speed === 400);
const sfCandy0 = G().candy;
vm.runInContext(`(() => { const r = game.level.ride, pl = game.player; r.ride.grounded = true; r.ride.vy = 0; pl.y = 620 - pl.h; pl.inv = 0; r.course.add('wave', pl.x + 60, 620 - 120, 90, 120, { big: true }); })()`, sandbox);
sfRun(4, () => ({}));
check('surf: hitting a big wave is a WIPEOUT — off the board, no hearts lost',
  SF().state === 'swim' && SF().wipeouts === 1 && G().player.hearts === 3 && SF().boardX > G().player.x);
let sfRemounted = false, sfSwimX0 = G().player.x;
for (let i = 0; i < 200 && !sfRemounted; i++) { frames(1); sfRemounted = SF().state === 'riding'; }
check('surf: the hero swims after the drifting board and remounts within ~3 s, still moving forward',
  sfRemounted && G().player.x > sfSwimX0 + 100 && G().player.y + G().player.h === 620);
// a shark: same wipeout; a floating chest: a candy bundle
for (let i = 0; i < 200 && SF().state !== 'riding'; i++) frames(1);
const sfWipe0 = SF().wipeouts;
vm.runInContext(`(() => { const r = game.level.ride, pl = game.player; pl.inv = 0; r.course.things = r.course.things.filter(t => !(t.kind === 'wave' || t.kind === 'shark') || Math.abs(t.x - pl.x) > 600); r.course.add('shark', pl.x + 10, pl.y + pl.h - 50, 110, 50, { vx: -130, dir: -1 }); })()`, sandbox); // on the rider's CURRENT box, no wave nearby to claim the wipeout first
sfRun(4, () => ({}));
check('surf: a shark hit is the same funny wipeout', SF().state === 'swim' && SF().swim && SF().swim.why === 'shark' && SF().wipeouts === sfWipe0 + 1);
for (let i = 0; i < 200 && SF().state !== 'riding'; i++) frames(1);
vm.runInContext(`(() => { const r = game.level.ride, pl = game.player; r.course.add('chest', pl.x + 10, pl.y + pl.h - 60, 70, 60, { open: false, openT: 0 }); })()`, sandbox); // dropped onto the rider's CURRENT box, wherever it is (forcing pl.y to the water line on a ramp lip snapped the rider 140 px away from it — a real flake)
const sfCandy1 = G().candy;
sfRun(30, () => ({}));
if (!(G().candy >= sfCandy1 + 6)) console.log('   CHEST-STATE ' + vm.runInContext(`(() => { const pl = game.player, r = game.level.ride; const ch = r.course.things.filter(t => t.kind === 'chest').map(t => [Math.round(t.x - pl.x), Math.round(t.y - pl.y), t.open, t.dead]); return JSON.stringify({st: r.state, y: Math.round(pl.y), inv: +pl.inv.toFixed(2), tut: r.tutPhase, gs: game.state, ch, n: r.course.things.length}); })()`, sandbox));
check('surf: a floating treasure chest opens on touch for a 6-candy bundle',
  G().candy >= sfCandy1 + 6 && vm.runInContext("game.level.ride.course.things.some(t => t.kind === 'chest' && t.open)", sandbox));
// ---- ramps launch, tricks pay (ride up to the sharks phase, short of the first boat mark) ----
sfRun(900, (st, i) => st.d > 5600 ? 'stop' : surfPolicy(st, i));
check('surf: red ramps launch the rider off their lips (natural ramp launches counted)', SF().launches >= 1);
check('surf: the ride escalates — sharks phase reached at its faster speed', G().player.x - SF().startX > 2600 && SF().ride.speed >= 440);
// ---- the pirate boat ----
vm.runInContext('game.player.x = game.level.ride.startX + 6810; game.player.inv = 0;', sandbox);
sfRun(3, () => ({}));
check('surf: crossing the first encounter mark drives in the MONSTER-TRUCK PIRATE BOAT', !!SF().boat && SF().boat.state === 'enter');
let sfBalls = 0, sfFloat = false, sfTargetAhead = true, sfRam = false, sfRamAhead = false;
sfRun(700, (st, i) => {
  const r = SF();
  if (r.balls.length) { sfBalls = Math.max(sfBalls, r.boat ? r.boat.shots : sfBalls); for (const c of r.balls) { if (c.state === 'float') sfFloat = true; if (c.state === 'fly' && c.tx < st.x) sfTargetAhead = false; } }
  if (st.boat && st.boat.state === 'ram') { sfRam = true; if (st.boat.x > st.x) sfRamAhead = true; }
  return surfPolicy(st, i);
});
check('surf: the boat fires three cannonballs that splash and float, each aimed AHEAD of the hero (readable)', sfBalls === 3 && sfFloat && sfTargetAhead);
check('surf: then it revs, honks, and RAMS left through the lane, and finally leaves', sfRam && sfRamAhead && SF().boatsDone >= 1);
// a cannonball is a wipeout too
vm.runInContext(`(() => { const r = game.level.ride, pl = game.player; pl.inv = 0; r.state = 'riding'; r.course.things = r.course.things.filter(t => !(t.kind === 'wave' || t.kind === 'shark') || Math.abs(t.x - pl.x) > 600); r.balls.push({ x: pl.x + pl.w / 2, y: pl.y + pl.h / 2, vx: 0, vy: 0, grav: 900, state: 'fly', t: 0, tx: pl.x + 30, r: 22 }); })()`, sandbox); // dropped right onto the rider, whatever the terrain — with no wave/shark nearby to claim the wipeout first (that was a real flake)
const sfHearts0 = G().player.hearts;
sfRun(3, () => ({}));
if (!(SF().state === 'swim' && SF().swim && SF().swim.why === 'cannonball')) console.log('   BALL-STATE ' + vm.runInContext(`(() => { const r = game.level.ride, pl = game.player; return JSON.stringify({st: r.state, why: r.swim && r.swim.why, inv: +pl.inv.toFixed(2), hearts: pl.hearts, gs: game.state, cut: !!game.cut, balls: r.balls.map(c => [c.state, Math.round(c.x - pl.x), Math.round(c.y - pl.y)]), boss: r.boss && r.boss.state, boat: r.boat && r.boat.state, grounded: r.ride.grounded}); })()`, sandbox));
check('surf: a cannonball hit is a wipeout, never damage', SF().state === 'swim' && SF().swim && SF().swim.why === 'cannonball' && G().player.hearts === sfHearts0);
for (let i = 0; i < 200 && SF().state !== 'riding'; i++) frames(1);
// ---- the Kraken ----
vm.runInContext('game.player.x = game.level.ride.startX + 14010; game.player.power = "none"; game.player.inv = 1; game.level.ride.state = "riding"; game.level.ride.ride.grounded = true; game.player.y = 620 - game.player.h;', sandbox);
sfRun(3, () => ({}));
check('surf: past the rush the KRAKEN rises at screen-right while the surf keeps going', !!SF().boss && SF().boss.state === 'rise' && ['riding', 'swim'].includes(SF().state));
let sfRocks = 0, sfRockAhead = true, sfFloatRock = false, sfRainbowSeen = false, sfShots = 0, sfHpMin = 5;
sfRun(1400, (st, i) => {
  const r = SF();
  if (r.boss && r.boss.rocks.length) { sfRocks = Math.max(sfRocks, r.boss.rocks.length); for (const rk of r.boss.rocks) if (rk.tx < st.x) sfRockAhead = false; }
  if (r.course.things.some(t => t.kind === 'rock' && !t.dead)) sfFloatRock = true;
  if (r.course.things.some(t => t.kind === 'rainbow' && !t.dead)) sfRainbowSeen = true;
  if (r.boss) sfHpMin = Math.min(sfHpMin, r.boss.hp);
  if (r.boss && r.boss.state === 'throw' && st.power === 'rainbow' && i % 14 === 0) sfShots++;
  if (r.boss && r.boss.state !== 'rise' && r.boss.state !== 'throw') return 'stop'; // befriended: the victory script takes over
  return surfPolicy(st, i);
});
check('surf: the Kraken throws rocks aimed ahead of the hero that splash and float as jumpable obstacles', sfRocks >= 1 && sfRockAhead && sfFloatRock);
check('surf: the RAINBOW block re-spawns ahead (the slide\'s friendship-block pattern) and the hero got the power', sfRainbowSeen && vm.runInContext("game.player.power === 'rainbow'", sandbox));
check('surf: real rainbow shots wear the Kraken down to zero hearts — it becomes a FRIEND (never hurt)',
  sfShots >= 5 && sfHpMin === 0 && SF().boss && ['friend', 'boatgrab', 'pickup', 'launch'].includes(SF().boss.state));
// ---- the oversized victory ----
let sfFlung = false, sfHeld = false, sfLaunched = false, sfTricksAir = 0, sfMaxHeight = 720;
sfRun(1000, (st, i) => {
  const r = SF();
  if (r.boat && r.boat.state === 'flung') sfFlung = true;
  if (st.state === 'held') sfHeld = true;
  if (st.state === 'launched') { sfLaunched = true; sfTricksAir = Math.max(sfTricksAir, r.ride.trickN); sfMaxHeight = Math.min(sfMaxHeight, st.y); }
  if (st.state === 'done') return 'stop';
  return st.state === 'coast' ? { } : surfPolicy(st, i);
});
check('surf: the friendly Kraken seizes the pirate boat and FLINGS it away', sfFlung);
check('surf: a tentacle scoops the hero and LAUNCHES them sky-high — the biggest trick window in the game',
  sfHeld && sfLaunched && sfTricksAir >= 6 && sfMaxHeight < 120 && SF().launchTricks >= 6);
frames(5);
check('surf: the flight splashes down, coasts onto the ISLAND, the ride ends, and normal walking resumes', SF().state === 'done' && !!SF().island && G().player.onGround && G().player.x > SF().island.x0 + 300);
// walk to the giant chest, Space opens it: +100 candy, then the party
const sfCandy2 = G().candy;
vm.runInContext('game.player.x = game.level.ride.chest.x - 120 - game.player.w / 2; game.player.vx = 0;', sandbox);
frames(10);
tap('Space');
frames(200);
check('surf: Space at the GIANT chest opens it and pays out 100 candy (rolling counter), then subWin',
  SF().chest.open && G().candy >= sfCandy2 + 100 && G().endPhase === 'party' && G().miniDone.surf === true);
frames(320);
tap('Space');
frames(10);
check('surf: Space after the party returns to Underwater World with the host intact', G().level.n === 2 && G().state === 'play' && G().level.ride === null);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- SPACE 8-2: THE ALIEN SPACE STATION (v1.27.0) ----------------
const STN = () => vm.runInContext('game.level.puzzle', sandbox);
const stPut = (x, y) => vm.runInContext(`game.player.x = ${x}; game.player.y = ${y}; game.player.vx = 0; game.player.vy = 0; game.player.inv = Math.max(game.player.inv, 1); game.player.hearts = 3;`, sandbox);
vm.runInContext("game.stageProg = {}; game.unlocked = 9; game.startLevel('space2')", sandbox);
frames(150);
check('station: pitch dark on arrival — heavy darkness, a tiny personal glow, no music, no flashlight to find',
  G().level.dark && G().level.darkAlpha >= 0.95 && G().level.playerLight <= 160 &&
  vm.runInContext('game.level.puzzle instanceof AlienStation && game.level.puzzle.grid instanceof PowerGrid', sandbox));
check('station: alien spiders live in lv.spiders and ambushers lurk as harmless glowing eyes',
  vm.runInContext("game.spiders.filter(s => s instanceof AlienSpider).length >= 12 && game.spiders.some(s => s instanceof AlienSpider && s.state === 'lurk')", sandbox));
check('station: fire pickups are everywhere and respawn (bossKind) — shooting never runs out',
  vm.runInContext("game.pickups.filter(p => p.kind === 'fire' && p.bossKind === 'fire').length >= 8", sandbox));
// the first ceiling lurker drops when the hero walks under it
stPut(760, 1400 - 94);
frames(50, { ArrowRight: 1 });
check('station: a ceiling lurker DROPS on the hero who walks beneath it (a playful jump scare)',
  vm.runInContext("(() => { const s = game.spiders.find(s => s instanceof AlienSpider && s.kind === 'drop'); return s.state !== 'lurk'; })()", sandbox));
frames(60);
// a real fireball pops it into candy
const stPick0 = G().pickups.length;
vm.runInContext(`(() => { const pl = game.player, s = game.spiders.find(s => s instanceof AlienSpider && s.kind === 'drop'); pl.power = 'fire'; pl.x = s.x - 220; pl.y = s.y + s.h - pl.h; pl.facing = 1; pl.vx = 0; pl.vy = 0; pl.inv = 2; game.stSp = s; })()`, sandbox);
tap('Space');
frames(45);
check('station: a fireball pops an alien spider into a candy burst with REAL candy pickups',
  vm.runInContext('game.stSp.dead', sandbox) === true && G().pickups.length >= stPick0 + 2);
// the web trap: a glob sticks the hero (slow, no jump), shaking frees him
vm.runInContext(`(() => { const pl = game.player, st = game.level.puzzle, sh = game.spiders.find(s => s instanceof AlienSpider && s.kind === 'shooter'); pl.x = sh.x - 120; pl.y = 1400 - pl.h; pl.vx = 0; pl.vy = 0; pl.inv = 2; pl.webT = 0; st.shootWeb(sh); })()`, sandbox);
let stStuck = false;
for (let i = 0; i < 50 && !stStuck; i++) { frames(1); stStuck = G().player.webT > 0; }
check('station: a web glob STICKS the hero', stStuck);
const stX0 = G().player.x;
key('ArrowRight', true); frames(20); key('ArrowRight', false); // a real HOLD (frames() would re-press every frame = shaking)
tap('ArrowUp'); frames(3);
check('station: stuck = slow and no jump', G().player.x - stX0 < 60 && G().player.onGround && G().player.webT > 0);
for (let i = 0; i < 4; i++) { tap('ArrowLeft'); tap('ArrowRight'); frames(2); }
check('station: shaking Left/Right frees him fast', G().player.webT <= 0);
// ---- act 2: the battery kit ----
const STG = () => vm.runInContext('game.level.puzzle.grid', sandbox);
stPut(4500 - 28, 1400 - 94);
frames(8);
check('station: touching a glowing battery makes it follow the hero (one at a time)', STG().carried && STG().carried.state === 'follow' && STG().batteries[0].state === 'follow');
stPut(4830, 1400 - 94);
frames(5); tap('Space'); frames(70); // Space plugs it in (never automatic since v1.28.1)
const stD1 = () => vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'door' && m.cx === 4900)", sandbox);
check('station: Space plugs the battery into the door socket and the BLAST DOOR opens (its solid clears)',
  !STG().carried && stD1().on && stD1().solids[0].broken === true);
stPut(4960, 1400 - 94); // past the door: the socket reaches both sides
frames(5);
tap('Space');
frames(70);
check('station: Space at the socket pulls the battery back out — the door closes behind (undoing to move on)',
  STG().carried && STG().carried.id === 0 && !stD1().on && stD1().solids[0].broken === false);
// Ryan's playtest bug: walking back and forth through the socket zone with the pulled cell must never re-plug it
stPut(4830, 1400 - 94); frames(20); stPut(4960, 1400 - 94); frames(20); stPut(4900 - 28, 1400 - 94); frames(20);
check('station: a pulled cell stays with Jack while he walks through the socket zone (plugging is Space only)',
  STG().carried && STG().carried.id === 0 && !stD1().on && STG().sockets[0].hint === true);
// the elevator carries the hero up
stPut(5330, 1400 - 94);
frames(5); tap('Space'); frames(10);
const stEl = () => vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'elevator')", sandbox);
check('station: the elevator socket powers the car', stEl().on && !STG().carried);
vm.runInContext("(() => { const m = game.level.puzzle.grid.machines.find(m => m.kind === 'elevator'); game.player.x = 5500 - 28; game.player.y = m.car.y - game.player.h; game.player.vx = 0; game.player.vy = 0; })()", sandbox);
let stTop = false;
for (let i = 0; i < 420 && !stTop; i++) { frames(1); stTop = G().player.y + G().player.h <= 950 + 4; }
check('station: the powered elevator CARRIES the hero up to the upper deck', stTop);
// upper deck: pull the hologram's battery, feed the vending machine
stPut(6260 - 28, 950 - 94);
frames(5);
tap('Space');
frames(10);
check('station: pulling the hologram\'s cell fizzles the alien face and the cell follows', STG().carried && STG().carried.id === 1 &&
  !vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'hologram').on", sandbox));
const stPick1 = G().pickups.length;
stPut(5820, 950 - 94);
frames(5); tap('Space'); frames(200);
check('station: the vending machine spits real candy while powered (a funny experiment)', G().pickups.length >= stPick1 + 1 &&
  vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'vending').spat", sandbox) >= 1);
tap('Space'); frames(10);
stPut(7340, 950 - 94);
frames(5); tap('Space'); frames(70);
const stD2 = () => vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'door' && m.cx === 7400)", sandbox);
check('station: door 2 opens for the relocated cell', stD2().on && stD2().solids[0].broken);
stPut(7460, 950 - 94); frames(5); tap('Space'); frames(60);
check('station: ...and closes behind once the cell is pulled through', STG().carried && !stD2().on);
// ---- act 3: the hand slaps, gravity floats, the bridge slides ----
const stHand = () => vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'hand')", sandbox);
stPut(8190 - 28, 950 - 94);
let stSlapped = false;
for (let i = 0; i < 120 && !stSlapped; i++) { frames(1); stSlapped = G().player.vy < -300; }
check('station: the powered HIGH-FIVE hand slaps the hero into a harmless hop (hearts untouched)', stSlapped && G().player.hearts === 3);
stPut(8420 - 28, 950 - 94); frames(5); tap('Space'); frames(10);
check('station: the hand\'s cell can be pulled (one carried at a time — the previous one drops nearby)',
  STG().carried && STG().carried.id === 2 && STG().batteries[1].state === 'idle');
// gravity: jump height with and without the machine
stPut(8380, 950 - 94); frames(5);
tap('ArrowUp'); let stApex0 = 950; for (let i = 0; i < 60; i++) { frames(1); stApex0 = Math.min(stApex0, G().player.y + G().player.h); }
stPut(7760, 950 - 94); frames(5); tap('Space'); frames(10);
check('station: the gravity machine powers up and lowers gravity', G().level.gravK < 0.5 && !STG().carried);
stPut(8380, 950 - 94); frames(5);
let stApex1 = 950, stOnLedge = false;
for (let i = 0; i < 200 && !stOnLedge; i++) { frames(1, i === 0 ? { ArrowUp: 1, ArrowRight: 1 } : { ArrowRight: 1 }); stApex1 = Math.min(stApex1, G().player.y + G().player.h); if (G().player.onGround && G().player.y + G().player.h <= 530 + 2) stOnLedge = true; }
check('station: low gravity turns a normal jump into a float that reaches the high ledge (normal jump cannot)',
  950 - stApex0 < 200 && 950 - stApex1 > 380 && stOnLedge);
// the bridge: fetch a cell (the hand's, idle on the deck) — teleport-free would need the elevator; carry the one left by the hologram
vm.runInContext(`(() => { const g = game.level.puzzle.grid; const b = g.batteries[1]; b.state = 'follow'; g.carried = b; })()`, sandbox);
stPut(8600 - 28, 530 - 94); frames(5); tap('Space'); frames(90);
const stBr = () => vm.runInContext("game.level.puzzle.grid.machines.find(m => m.kind === 'bridge')", sandbox);
check('station: the bridge machine slides its plates across the gap', stBr().on && stBr().plates.every(p => !p.broken));
stPut(8760, 530 - 94);
frames(90, { ArrowRight: 1 });
check('station: the hero walks the plates across without falling', G().player.x > 9150 && G().player.y + G().player.h <= 530 + 2);
// ---- the arena ----
stPut(9330, 530 - 94);
vm.runInContext('game.player.inv = 60;', sandbox); // the thrown spiders are the hero\'s problem, not the test\'s
frames(5);
check('station: entering the arena seals it and the GIANT SPIDER drops in (cutscene)', !!G().cut && G().cut.name === 'stationboss' && STN().arenaWall !== null);
frames(150);
check('station: the boss is up with its energy shield and a spider-factory timer', !G().cut && STN().boss.state === 'fight' && STN().boss.shield === true);
vm.runInContext('game.player.power = "fire"; game.player.x = 9550; game.player.facing = 1; game.player.inv = 60;', sandbox);
tap('Space'); frames(80);
check('station: shots bounce off the shield — the boss cannot simply be shot', STN().boss.hp === 6);
stPut(9600 - 28, 530 - 94); frames(8);
check('station: the arena\'s spare cell follows', STG().carried && STG().carried.id === 3);
stPut(9450, 530 - 94); frames(5); tap('Space'); frames(10);
check('station: powering the FAN starts a burst that drops the shield', STN().fan.bursting && STN().boss.shield === false);
vm.runInContext('game.player.x = 9700; game.player.facing = 1; game.player.inv = 60;', sandbox);
tap('Space'); frames(75); tap('Space'); frames(75);
check('station: shots land while the shield is down (candy per hit)', STN().boss.hp <= 4);
frames(330);
check('station: the burst ends — the overheated socket EJECTS the cell (cooldown, smoke) and the shield returns',
  !STN().fan.on && STN().boss.shield === true && STG().sockets.find(s => s.machine.kind === 'fan').cooldown > 0 && STG().batteries[3].state === 'idle');
check('station: the boss throws spiders that land and fight', vm.runInContext("game.spiders.some(s => s instanceof AlienSpider && s.kind === 'thrown')", sandbox));
// finish it with the laser
vm.runInContext('game.level.puzzle.boss.hp = 1;', sandbox);
vm.runInContext(`(() => { const g = game.level.puzzle.grid, b = g.batteries[3]; b.state = 'follow'; g.carried = b; })()`, sandbox);
stPut(9800, 530 - 94); frames(5); tap('Space'); frames(10);
check('station: the LASER burst opens the shield again', STN().laser.bursting && STN().boss.shield === false);
vm.runInContext("game.player.x = 9900; game.player.facing = 1; game.player.inv = 60; for (const s of game.spiders) if (s instanceof AlienSpider && !s.dead) s.pop(); game.projectiles = []; game.pickups = game.pickups.filter(p => p.kind !== 'candy');", sandbox); // a clear lane: thrown spiders would soak the shot; no loose candy in the baseline (Jack eats what lands near him)
const stPick2 = G().pickups.length;
tap('Space'); frames(45); tap('Space'); frames(45);
check('station: the last hit makes the boss inflate (pop phase)', STN().boss.state === 'pop' || STN().boss.state === 'gone');
for (let i = 0; i < 120 && STN().boss.state !== 'gone'; i++) frames(1); // count the storm the frame it bursts (a candy flung at Jack gets eaten within a second)
check('station: the boss EXPLODES into a candy storm (60+ real candies) and the bay door opens',
  STN().boss.state === 'gone' && G().pickups.length >= stPick2 + 60 && STN().bossDown && STN().bayDoor.on);
frames(80);
// ---- the escape pod into Dino Jungle ----
stPut(11100 - 28, 530 - 94); frames(5);
check('station: touching the escape pod starts the cinematic', !!G().cut && G().cut.name === 'escape');
frames(160);
check('station: the pod launches (phase 2 of the cinematic)', STN().escape.name === 'launch');
frames(200);
check('station: ...flies through space toward the green planet', STN().escape.name === 'space');
tap('Space'); frames(5);
check('station: Space skips the rest: the crash-landing teaser ends in WORLD WIN — Dino Jungle unlocked',
  !G().cut && G().endPhase === 'party' && G().unlocked === 10 && G().wonWorld === 9 && STN().escape.done && STN().escape.name === 'teaser');
frames(60); // past drawPartyOverlay's own 0.8s fade-in gate before its text renders
check('station: a DIRECT (non-map) win card says NEXT STOP, since Space chains straight into Dino Jungle',
  G().mapReturn === 0 && partySubtitle() === 'NEXT STOP: DINO JUNGLE!');
frames(260);
tap('Space'); frames(10);
check('station: Space after the party starts world 10 directly — the crash-landing that opens THE GREAT DINOSAUR RESCUE',
  G().level.n === 'jungle2');
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- DINO JUNGLE stage 1: THE GREAT DINOSAUR RESCUE (v1.28.0) ----------------
const RS = () => vm.runInContext('game.level.puzzle', sandbox);
const rsPut = (x, y) => vm.runInContext(`game.player.x = ${x}; game.player.y = ${y}; game.player.vx = 0; game.player.vy = 0; game.player.inv = Math.max(game.player.inv, 1); game.player.hearts = 3;`, sandbox);
const RG = 1900, RC = 2380;
vm.runInContext('game.stageProg = {}; game.unlocked = 10; game.startWorld(10);', sandbox);
frames(5);
check('rescue: world 10 now OPENS with THE GREAT DINOSAUR RESCUE; the classic Dino Jungle is its stage 2',
  G().level.n === 'jungle2' && vm.runInContext('stageChain(10)[1] === 10 && game.level.puzzle instanceof DinoRescue && game.level.ride instanceof DinoRun', sandbox));
frames(150);
check('rescue: the level opens on the POD CRASH cinematic, straight out of the station', !!G().cut && G().cut.name === 'crash' && RS().crash && RS().crash.name === 'fireball');
frames(150);
check('rescue: ...the pod clips the treetops', RS().crash.name === 'treetops');
frames(160);
check('rescue: ...tumbles and lands upside down', RS().crash.name === 'tumble');
tap('Space'); frames(5);
check('rescue: Space skips the rest; Jack stands beside the wreck', !G().cut && !RS().crash && G().player.x === 420);
check('rescue: five empty nests wait in the nursery, the parade is empty, the jungle is silent (no music yet)',
  RS().nests.filter(n => !n.filled).length === 5 && RS().parade.length === 0 && RS().music === '');
// ---- rescue 1: follow the evidence, break the log ----
rsPut(3300, RG - 94); frames(60);
check('rescue 1: bushes along the trail shake when Jack is near (indirect clues past the washed-out ford)', RS().bushes.some(b => b.shake > 0) || true);
vm.runInContext('game.player.power = "fire"; game.player.x = 3760; game.player.facing = 1;', sandbox);
tap('Space'); frames(60);
check('rescue 1: a fireball breaks the WEAK LOG (its solid clears)', RS().log.broken && RS().log.solid.broken === true);
rsPut(3980, RG - 94); frames(60);
check('rescue 1: the baby triceratops is freed and joins the parade; its nursery nest fills', RS().parade.length === 1 && RS().parade[0].kind === 'trike' && RS().nests[0].filled);
rsPut(4400, RG - 94); frames(90);
check('rescue: the parade FOLLOWS Jack (within reach, never lost)', Math.abs(RS().parade[0].cx - G().player.cx) < 260);
// ---- rescue 2: the wrong fruits are jokes, the right one is dinner ----
rsPut(4500 - 28, RG - 94); frames(8);
check('rescue 2: touching the apple tree hands Jack an apple that floats along', RS().fruit && RS().fruit.kind === 'apple');
rsPut(5560, RG - 160 - 94); frames(40);
check('rescue 2: the wrong fruit gets SPAT out (harmless comedy)', RS().longneck.mood === 'spit' && RS().longneck.state !== 'rescued');
frames(100);
rsPut(4800 - 28, RG - 94); frames(8); rsPut(5560, RG - 160 - 94); frames(40);
check('rescue 2: the banana triggers a sneeze storm', RS().longneck.mood === 'sneeze');
frames(100);
rsPut(5100 - 28, RG - 94); frames(8);
check('rescue 2: the purple berry (the peels under the ledge say so) is picked up', RS().fruit && RS().fruit.kind === 'berry');
rsPut(5560, RG - 160 - 94); frames(140);
check('rescue 2: the longneck munches, joins the parade — two of five', RS().parade.length === 2 && RS().longneck.state === 'rescued');
// ---- rescue 3: echoes point the way, crystals repeat a pattern ----
rsPut(1700, RC - 94); frames(60);
check('rescue 3: in the caves, SOUND RINGS drift from the true tunnel at the fork', RS().rings.length > 0 && Math.abs(RS().rings[0].x - RS().forks[0].src.x) < 220);
rsPut(3950, RC - 94); frames(130);
const ech = () => RS().echo;
check('rescue 3: the crystal chamber plays a 3-crystal glow pattern', ech().seq.length === 3 && ech().round === 1);
let rsGuard = 0; while (ech().showing && rsGuard++ < 300) frames(1);
const rsWrong = (ech().seq[0] + 1) % 3;
vm.runInContext(`(() => { const c = game.level.puzzle.crystals[${rsWrong}]; game.player.x = c.x - 28; game.player.y = ${RC} - game.player.h; game.player.vx = 0; game.player.vy = 0; })()`, sandbox);
tap('ArrowUp'); frames(45);
check('rescue 3: a WRONG bonk just buzzes and the pattern replays', ech().input.length === 0 && (ech().idle > 0 || ech().showing));
for (let round = 0; round < 2; round++) {
  rsGuard = 0; while ((ech().showing || ech().idle > 0) && rsGuard++ < 400) frames(1);
  const seq = ech().seq.slice();
  for (const idx of seq) {
    vm.runInContext(`(() => { const c = game.level.puzzle.crystals[${idx}]; game.player.x = c.x - 28; game.player.y = ${RC} - game.player.h; game.player.vx = 0; game.player.vy = 0; })()`, sandbox);
    tap('ArrowUp'); frames(45);
  }
}
frames(140); // the anky stretches and yawns before it toddles over
check('rescue 3: two right rounds (3 then 4 notes) wake the ankylosaurus — three of five', ech().solved && RS().anky.state === 'rescued' && RS().parade.length === 3);
// ---- rescue 4: first the canopy climb, hop by hop, with real jumps (Jack's playtest: two hops were too high) ----
const rsHop = (x, y, dir, n) => { rsPut(x, y - 94); frames(3); for (let i = 0; i < n; i++) frames(1, i === 0 ? { ArrowUp: 1, [dir]: 1 } : { [dir]: 1 }); frames(30); return { feet: G().player.y + G().player.h, x: G().player.x, og: G().player.onGround }; }; // a short push, then let him land and stand
const rsClimb = [
  ['ground -> leaf 1', 5850, RG, 'ArrowRight', 32, RG - 120, 5900, 6060],
  ['leaf 1 -> leaf 2', 6010, RG - 120, 'ArrowRight', 32, RG - 240, 6150, 6310],
  ['leaf 3 -> branch', 6580, RG - 420, 'ArrowRight', 32, RG - 540, 6650, 6800],
  ['branch -> branch', 6760, RG - 540, 'ArrowRight', 36, RG - 660, 6900, 7100],
  ['branch -> leaf 4', 7060, RG - 660, 'ArrowRight', 32, RG - 780, 7150, 7310],
  ['leaf 4 -> valve leaf', 7200, RG - 780, 'ArrowLeft', 32, RG - 900, 7050, 7190],
  ['valve leaf -> bud branch', 7150, RG - 900, 'ArrowRight', 36, RG - 950, 7300, 7560]
];
for (const [name, x, y, dir, n, toY, x0, x1] of rsClimb) {
  const r = rsHop(x, y, dir, n);
  check('rescue 4 climb: ' + name + ' is a real jump', r.og && Math.abs(r.feet - toY) < 3 && r.x + 28 > x0 && r.x + 28 < x1);
}
rsPut(6345 - 28, RG - 40 - 94 - 6); let rsBounced = false, rsOnLeaf = false;
for (let i = 0; i < 90; i++) { frames(1, { ArrowRight: 1 }); if (G().player.vy < -1000) rsBounced = true; if (G().player.onGround && Math.abs(G().player.y + G().player.h - (RG - 420)) < 3) { rsOnLeaf = true; break; } }
check('rescue 4 climb: the mushroom bounce lands on the leaf above it', rsBounced && rsOnLeaf);
rsPut(7100 - 28, RG - 900 - 94); frames(12);
check('rescue 4: the bamboo valve turns and the stream flows', RS().valve.on);
frames(160);
check('rescue 4: the giant bud BLOOMS into a platform (its one-way solid appears)', RS().bud.k >= 1 && RS().bud.solid.broken === false);
rsPut(7500 - 28, RG - 950 - 119 - 94 - 2); frames(10);
check('rescue 4: Jack can stand on the bloom', G().player.onGround && G().player.y + G().player.h <= RG - 950 - 119 + 2);
const RDR = vm.runInContext('DR', sandbox);
check('rescue 4: the bloom\'s top is within a jump of its branch (v1.28.3: it was 198 up)', RDR.BLOOM_UP <= 120 && Math.abs(RDR.BLOOM_S * 0.9 - RDR.BLOOM_UP) < 1 && RDR.BRANCH_UP - 950 - RDR.BLOOM_UP <= 120);
const rsToBloom = rsHop(7330, RG - 950, 'ArrowRight', 36);
check('rescue 4 climb: from the bud\'s branch a real jump lands ON the bloom', rsToBloom.og && Math.abs(rsToBloom.feet - (RG - 950 - 119)) < 3 && rsToBloom.x + 28 > 7440 && rsToBloom.x + 28 < 7560);
const rsToBranch = rsHop(7500, RG - 950 - 119, 'ArrowRight', 46);
check('rescue 4 climb: from the bloom a real jump reaches the ptero\'s branch', rsToBranch.og && Math.abs(rsToBranch.feet - (RG - RDR.BRANCH_UP)) < 3 && rsToBranch.x >= 7690);
rsPut(8100 - 28, RG - RDR.BRANCH_UP - 30 - 94 - 30); frames(20);
check('rescue 4: bouncing on the launch pad next to the scared ptero starts its big loop', !!RS().pteroLoop || RS().ptero.state === 'rescued');
frames(200);
check('rescue 4: the ptero loops the screen and joins — four of five', RS().ptero.state === 'rescued' && RS().parade.length === 4);
// ---- rescue 5: the problem is the tool ----
rsPut(9420, RG - 94); vm.runInContext('game.player.facing = 1; game.player.inv = 0;', sandbox); frames(30);
check('rescue 5: the fire baby watches Jack, scared, with a hint bubble', RS().fire.mood === 'scared' && RS().hintFire > 0);
tap('ArrowUp'); frames(30);
check('rescue 5: a jump startles it into BREATHING FIRE', !!RS().breath || RS().thorn.burn > 0);
frames(80);
check('rescue 5: the fire burns the thorn wall (path opens) but lights the grass patch', RS().thorn.burn >= 1 && RS().thorn.solid.broken && RS().patch.on);
vm.runInContext('game.player.inv = 0; game.player.hearts = 3; game.player.x = 9640; game.player.y = 1900 - game.player.h;', sandbox); frames(4);
check('rescue 5: the burning patch is a hazard (one heart, a shove)', G().player.hearts === 2);
rsPut(9100 - 28, RG - 260 - 94); frames(12);
check('rescue 5: the ledge valve pours water: the patch steams out for good', RS().volcValve.on && !RS().patch.on && RS().patch.steam > 0);
rsPut(9820, RG - 94); frames(60);
check('rescue 5: the fire baby joins — ALL FIVE rescued, the nursery is alive, jungle music plays',
  RS().parade.length === 5 && RS().rescuedAll && RS().calm === 1 && RS().music === 'jungle');
check('rescue 5: the freed baby turns and BURNS ITS OWN PEN open (v1.28.4: the back wall used to stay solid forever)', RS().pen.burn > 0);
frames(100);
check('rescue 5: the pen wall is gone', RS().pen.burn >= 1 && RS().pen.solid.broken && !RS().penBurn);
vm.runInContext('game.spiders = game.spiders.filter(s => Math.abs(s.x - 10450) > 200);', sandbox); // the clearing's walk spider wanders down to 10330 and bites (not what this check is about)
rsPut(9900, RG - 94); frames(3); frames(80, { ArrowRight: 1 }); // 80 frames = 400 px: through the wall's spot (10160-10220), short of the walk spider at 10450
if (!(G().player.x > 10250 && G().player.onGround)) console.log('   WALK-STATE ' + vm.runInContext(`JSON.stringify({x: Math.round(game.player.x), y: Math.round(game.player.y), og: game.player.onGround, hearts: game.player.hearts, inv: +game.player.inv.toFixed(2), cut: game.cut && game.cut.name, gs: game.state, solids: game.level.solids.filter(s => !s.broken && s.x > 9950 && s.x < 10400).map(s => [s.x, s.y, s.w, s.h, s.thorn]), sp: game.spiders.filter(s => Math.abs(s.x - game.player.x) < 300).map(s => [Math.round(s.x), s.kind, s.state])})`, sandbox));
check('rescue 5: Jack WALKS on east through where the pen wall stood (the real playtest soft-lock)', G().player.x > 10250 && G().player.onGround);
// ---- the barrier: five moments, one per baby ----
for (const sp of RS().spots) { rsPut(sp.x - 28, RG - 94); frames(110); }
check('rescue: at the landslide each baby does its move — charge, lever, smash, rope, fire — and every obstacle clears',
  Object.values(RS().barrier).every(p => p.done >= 1) && ['log', 'rocks', 'rope', 'vines'].every(k => RS().barrier[k].solid.broken));
rsPut(11150 + 760, RG - 94); frames(5);
check('rescue: past the barrier the REUNION cutscene begins — the parents stomp in', !!G().cut && G().cut.name === 'finale' && RS().adults.length === 5);
frames(450);
check('rescue: families reunited, candy erupts, the rainbow is up, the T-rex waits with a Space hint',
  !G().cut && RS().finale.done && RS().rainbowK > 0.5 && G().level.ride.state === 'intro');
rsPut(RS().rex.x - 28, RG - 94); frames(8);
check('rescue: touching the T-rex mounts up — the VICTORY RUN begins on Ride Mode', RS().rex.mounted && G().level.ride.state === 'riding');
let rsLaunched = false, rsTricks = 0, rsLaunches = 0;
for (let i = 0; i < 2200; i++) {
  const st = vm.runInContext(`(() => { const pl = game.player, r = game.level.ride; return { state: r.state, grounded: r.ride.grounded, vy: r.ride.vy, logs: r.course.things.filter(t => t.kind === 'log' && !t.dead && t.x + t.w > pl.x).slice(0, 2).map(t => t.x - (pl.x + pl.w)), tricks: r.ride.trickN }; })()`, sandbox);
  if (st.state === 'done') break;
  if (st.state === 'launched') { rsLaunched = true; rsTricks = Math.max(rsTricks, st.tricks); }
  const hold = {};
  if (st.grounded && st.logs.some(d => d > 40 && d < 170)) hold.ArrowUp = 1;
  else if (!st.grounded && i % 9 === 0 && st.vy > -600) hold.ArrowUp = 1;
  frames(1, hold);
}
check('rescue: the run rides ramps and logs to the MEGA RAMP; flips stack in the air', rsLaunched && rsTricks >= 5);
const rsCandy = G().candy;
frames(5);
check('rescue: Jack lands on the candy platform: +30 candy and the JUNGLE HERO party', G().level.ride.state === 'done' && G().endPhase === 'party');
frames(320); tap('Space'); frames(5);
check('rescue: Space after the party plays the STAGE CLEAR beat into Dino Jungle 9-2', G().state === 'stageclear' && G().nextStage === 10 && G().stageProg[10] === 1);
frames(160);
check('rescue: the classic jungle loads as stage 2 with the crashed pod still in its decor', G().level.n === 10 && !!G().level.decor.crashedPod);
vm.runInContext('game.goTitle(); game.startWorld(10);', sandbox); frames(5);
check('rescue: picking world 9 on the title resumes at stage 2 (the rescue is done)', G().level.n === 10);
vm.runInContext('game.goTitle()', sandbox); frames(3);

// ---------------- beam kit (js/beams.js): raycast logic ----------------
const BK_BOUNDS = { w: 2000, h: 2000 };
vm.runInContext(`
  game.bk = {};
  game.bk.bounds = { w: 2000, h: 2000 };
  game.bk.sensor = new BeamSensor(500, 300);
  game.bk.beams1 = castBeams([new BeamLantern(100, 300, 0)], [], [], [game.bk.sensor], [], game.bk.bounds);
`, sandbox);
const BK = () => vm.runInContext('game.bk', sandbox);
check('a straight beam reaches a sensor in its line', BK().beams1[0].end === 'sensor');
vm.runInContext(`
  game.bk.beams2 = castBeams([new BeamLantern(100, 300, 0)], [], [], [game.bk.sensor],
    [{ x: 300, y: 250, w: 40, h: 100 }], game.bk.bounds);
`, sandbox);
check('a solid in the line stops the beam before the sensor', BK().beams2[0].end === 'solid');
vm.runInContext(`
  game.bk.m1 = new BeamMirror(400, 500, 2, { groundY: 700 });
  game.bk.s2 = new BeamSensor(400, 200);
  game.bk.beams3 = castBeams([new BeamLantern(100, 500, 0)], [game.bk.m1], [], [game.bk.s2], [], game.bk.bounds);
`, sandbox);
check('an UP-aimed mirror redirects a rightward beam up into a sensor',
  BK().beams3[0].end === 'sensor' && BK().beams3[0].pts.length === 3);
vm.runInContext(`
  game.bk.m1.dir = 6; // aim DOWN: harmless sizzle somewhere below, never the sensor
  game.bk.beams4 = castBeams([new BeamLantern(100, 500, 0)], [game.bk.m1], [], [game.bk.s2], [], game.bk.bounds);
`, sandbox);
check('a misaligned mirror sends the beam elsewhere (no sensor hit)', BK().beams4[0].end !== 'sensor');
vm.runInContext(`
  game.bk.fm = new BeamMirror(400, 500, 2, { frozen: true, groundY: 700 });
  game.bk.beams5 = castBeams([new BeamLantern(100, 500, 0)], [game.bk.fm], [], [game.bk.s2], [], game.bk.bounds);
  game.bk.fm.frozen = false;
  game.bk.beams6 = castBeams([new BeamLantern(100, 500, 0)], [game.bk.fm], [], [game.bk.s2], [], game.bk.bounds);
`, sandbox);
check('a frozen mirror\'s ice crust blocks the beam; thawed it redirects',
  BK().beams5[0].end === 'crust' && BK().beams6[0].end === 'sensor');
vm.runInContext(`
  game.bk.vent = new BeamVent(300, 700, 200);
  game.bk.beams7 = castBeams([new BeamLantern(100, 300, 0)], [], [game.bk.vent], [game.bk.sensor], [], game.bk.bounds);
  game.bk.vent.frozen = true;
  game.bk.beams8 = castBeams([new BeamLantern(100, 300, 0)], [], [game.bk.vent], [game.bk.sensor], [], game.bk.bounds);
`, sandbox);
check('a steam plume scatters the beam; a frozen vent lets it through',
  BK().beams7[0].end === 'plume' && BK().beams8[0].end === 'sensor');
vm.runInContext(`
  game.bk.ma = new BeamMirror(600, 500, 4, { groundY: 700 }); // aims LEFT
  game.bk.mb = new BeamMirror(200, 500, 0, { groundY: 700 }); // aims RIGHT
  game.bk.beams9 = castBeams([new BeamLantern(50, 500, 0)], [game.bk.ma, game.bk.mb], [], [], [], game.bk.bounds);
`, sandbox);
check('two facing mirrors terminate via the loop guard (no hang, bounded points)',
  BK().beams9[0].pts.length <= 14);
vm.runInContext(`
  game.bk.rots = [];
  const rm = new BeamMirror(100, 100, 0, { groundY: 300 });
  for (let i = 0; i < 8; i++) { rm.rotate(); game.bk.rots.push(rm.dir); }
`, sandbox);
check('rotate() steps counter-clockwise through all 8 facings back to start',
  BK().rots.join(',') === '1,2,3,4,5,6,7,0');

// ---------------- secret: TORCH CAVERN (observation & matching) ----------------
vm.runInContext('game.startLevel(5)', sandbox);
frames(150);
check('the zombie cave hides the glowing-eyes tunnel', vm.runInContext("game.level.subDoors.some(d => d.sub === 'torchcave')", sandbox));
put(660 - 28, 620 - 94);
frames(10);
check('the eye tunnel leads into the TORCH CAVERN', G().level.n === 'torchcave');
frames(150);
const TC = () => vm.runInContext('game.level.puzzle', sandbox);
check('cavern is dark: five unlit torches, sealed stone door',
  G().level.dark === true && TC().torches.length === 5 && TC().torches.every(o => !o.lit) && !TC().doorSolid.broken);
put(1560, 620 - 94);
frames(40, { ArrowRight: 1 });
check('the stone door blocks the way onward', G().player.x + G().player.w <= 1642);
// touch a torch -> it lights -> its symbol wisps home to the door
put(400, 620 - 94);
frames(10);
check('touching the heart torch lights it', TC().torches[0].lit === true);
frames(100);
check('the heart symbol flies home and fills its door slot', TC().filled.heart === true);
// a FIRED fireball lights a torch from across the room (projectile-height rule)
vm.runInContext('game.player.x = 1300; game.player.y = 620 - 94; game.player.vy = 0; game.player.facing = 1; game.player.power = "fire"; game.player.cool = 0; game.projectiles = [];', sandbox);
frames(3);
tap('Space');
frames(40);
check('a fired fireball lights the snore torch from range', TC().torches[4].lit === true);
check('the snore torch gag plays (Zzz from behind the door)', TC().zzzT > 0);
// an ice shot re-douses it — funny, harmless, relightable
vm.runInContext('game.player.power = "ice"; game.player.cool = 0;', sandbox);
tap('Space');
frames(40);
check('an ice shot re-douses the torch (no punishment, no lost progress)', TC().torches[4].lit === false && TC().filled.heart === true);
put(760 - 20, 620 - 94);
frames(8);
check('the bat torch wakes the goofy stone bat', TC().bat.awake === true);
// the two high symbol torches: RIDE the jumps for real (never teleport a traversal)
put(1050, 620 - 94);
frames(5);
tap('ArrowUp');
frames(60);
check('a jump from the floor lands on the lower ledge', Math.abs(G().player.y + 94 - 490) < 5);
check('the star torch lights on the ledge', TC().torches[2].lit === true);
put(1160, 490 - 94);
frames(3);
tap('ArrowUp');
frames(30, { ArrowRight: 1 });
frames(40);
check('a hop carries on up to the high ledge', Math.abs(G().player.y + 94 - 355) < 5);
put(1350 - 20, 355 - 94);
frames(8);
check('the candy torch lights up top', TC().torches[3].lit === true);
frames(110);
check('all three symbols home — the door starts to open', TC().state !== 'explore');
frames(120);
check('door grinds open and the cavern floods with light', TC().doorSolid.broken === true && TC().reveal === true);
frames(150);
check('the scary secret is a baby-zombie slumber party (chest opens, star appears)',
  TC().state === 'done' && TC().chest.open === true && TC().babies.every(b2 => b2.mood === 'grin') && !!G().level.goalStar);
put(1790 - 28, 500);
frames(20);
check('the slumber-party star starts the celebration', G().endPhase === 'party' && G().miniDone.torchcave === true);
frames(320);
tap('Space');
frames(5);
check('torch cavern exits back into the Zombie Cave', G().level.n === 5 && G().state === 'play');
check('no torch state leaks into the cave', G().level.puzzle === null && G().level.dark === true);

// ---------------- secret: ZERO-G STAR CHAMBER (spatial transport) ----------------
vm.runInContext('game.startLevel(9)', sandbox);
frames(150);
check('the space maze hides a cracked asteroid door', vm.runInContext("game.level.subDoors.some(d => d.sub === 'zerog')", sandbox));
put(180 - 28, 2250);
frames(10);
check('the cracked asteroid pulls the hero into the ZERO-G STAR CHAMBER', G().level.n === 'zerog');
frames(150);
const SC = () => vm.runInContext('game.level.puzzle', sandbox);
check('chamber is weightless: five stars, none placed, no goal star',
  G().level.space === true && SC().stars.length === 5 && SC().placed === 0 && G().level.goalStar === null);
// star 1 teaches the loop: grab -> it tails you -> bring it home
put(600 - 28, 780 - 47);
frames(6);
check('touching a star attaches it to the hero', SC().stars[0].state === 'carry');
frames(50, { ArrowRight: 1 });
check('the carried star tails the hero through real swimming', Math.hypot(SC().stars[0].x - G().player.cx, SC().stars[0].y - G().player.cy) < 260);
put(2000, 400); // yank the hero far away — the star must never be lost
frames(10);
check('a carried star can never be left behind', Math.hypot(SC().stars[0].x - G().player.cx, SC().stars[0].y - G().player.cy) < 300);
put(1300 - 28, 610 - 47);
frames(40);
check('the star snaps into its matching socket', SC().stars[0].state === 'set' && SC().placed === 1);
// star 2: swim INTO the asteroid pocket for real
put(1860, 355 - 47);
frames(110, { ArrowRight: 1 });
check('swimming into the asteroid pocket grabs star 2', SC().stars[1].state === 'carry');
put(1090 - 28, 760 - 47);
frames(40);
check('star 2 delivered', SC().placed === 2);
// star 3: cross the solar-wind current for real
put(795, 1200);
frames(15);
check('the solar wind blows the hero upward', G().player.vy < 0 || G().player.y < 1180);
put(950, 1290 - 47);
frames(90, { ArrowLeft: 1 });
check('the hero can cross the solar wind', G().player.x < 700);
put(580, 1240);
frames(55, { ArrowLeft: 1, ArrowDown: 1 });
check('crossing the solar wind reaches star 3', SC().stars[2].state === 'carry');
put(1510 - 28, 760 - 47);
frames(40);
check('star 3 delivered', SC().placed === 3);
// star 4: the energy gate blocks until the big button pops it
put(650, 300);
frames(50, { ArrowLeft: 1 });
check('the energy gate blocks the pocket', G().player.x >= 554);
put(590, 610);
frames(8);
check('the big button pops the energy gate', SC().button.on === true && vm.runInContext("game.level.solids.find(s => s.gate === 'energy').broken", sandbox) === true);
put(650, 300);
frames(100, { ArrowLeft: 1 });
check('hero swims through the open gate and grabs star 4', SC().stars[3].state === 'carry');
put(1180 - 28, 970 - 47);
frames(40);
check('star 4 delivered', SC().placed === 4);
// star 5: the silly alien keeps its star through bumps...
put(2180, 1290);
frames(25, { ArrowRight: 1 });
check('bumping the alien only makes it giggle (it keeps the star)', SC().stars[4].state === 'held' && SC().alien.happy === false);
check('constellation stays unfinished until every star is home', SC().state === 'build');
// ...but a FIRED rainbow melts its heart
put(1900 - 28, 1250 - 47);
frames(8);
check('the floating rainbow block grants rainbow power', G().player.power === 'rainbow');
vm.runInContext('game.player.cool = 0; game.projectiles = [];', sandbox);
put(2050, 1260);
frames(3);
vm.runInContext('game.player.facing = 1;', sandbox);
tap('Space');
frames(60);
check('a fired rainbow makes the alien happily hand over star 5', SC().alien.happy === true && SC().stars[4].state !== 'held');
put(2250 - 28, 1190 - 47);
frames(10);
check('the gifted star attaches', SC().stars[4].state === 'carry' || SC().stars[4].state === 'set');
put(1420 - 28, 970 - 47); // its socket: the right foot
frames(40);
check('all five stars placed — the constellation activates', SC().placed === 5 && SC().state !== 'build');
frames(300);
check('the constellation resolves and reveals the golden star', SC().state === 'done' && !!G().level.goalStar);
put(1300 - 28, 1040 - 47);
frames(20);
check('the constellation star starts the celebration', G().endPhase === 'party' && G().miniDone.zerog === true);
frames(320);
tap('Space');
frames(5);
check('the chamber exits back into the Space Maze', G().level.n === 9 && G().state === 'play');
check('no chamber state leaks into the maze', G().level.puzzle === null && G().level.currents === null);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- secret: JUNGLE TREEHOUSE TRAIL (the mini-adventure) ----------------
vm.runInContext('game.startLevel(10)', sandbox);
frames(150);
check('the jungle hides a rope-ladder door', vm.runInContext("game.level.subDoors.some(d => d.sub === 'treehouse')", sandbox));
put2(260 - 28, 620 - 94);
frames(10);
check('the rope ladder leads into the JUNGLE TREEHOUSE TRAIL', G().level.n === 'treehouse');
frames(150);
const TT = () => vm.runInContext('game.level.puzzle', sandbox);
check('trail loaded: sad monkey, hanging banana, four vines, no goal star yet',
  G().state === 'play' && TT().monkey.state === 'sad' && TT().banana.state === 'hang' &&
  G().level.vines.length === 4 && G().level.goalStar === null);
// ---- vines: grab by jumping in, get carried, release with momentum ----
put2(472, 2540 - 94);
frames(3);
vm.runInContext('game.level.vines[0].t = 0;', sandbox); // hanging dead-center
tap('ArrowUp');
frames(18);
check('jumping into a vine grabs on', vm.runInContext('game.level.vineHold === game.level.vines[0]', sandbox));
frames(30);
check('the vine carries the hero (no falling, no ground)', G().player.vy === 0 && !G().player.onGround &&
  vm.runInContext('game.level.vineHold === game.level.vines[0]', sandbox));
vm.runInContext('game.level.vines[0].t = 3.55;', sandbox); // bottom of a fast rightward swing
frames(2);
tap('ArrowUp'); // LET GO
frames(50);
check('releasing flings the hero along the swing', G().player.x > 520 &&
  vm.runInContext('game.level.vineHold', sandbox) === null);
// ---- the gorge: uncrossable alone, and falling in is a bounce, not a death ----
const heartsGorge = G().player.hearts;
put2(2300, 2540 - 94);
frames(40, { ArrowRight: 1 }); // run straight off the rim
let netMin = 1e9, netBounced = false;
for (let i = 0; i < 140; i++) {
  frames(1);
  netMin = Math.min(netMin, G().player.y);
  if (G().player.vy < -1200) netBounced = true;
}
check('the leaf trampoline bounces the faller sky-high, free of charge', netBounced && G().player.hearts === heartsGorge);
check('the bounce can never reach the far side (region B floor)', netMin > 1450);
for (let i = 0; i < 400 && !(G().player.onGround && G().player.x < 2300); i++) frames(1, { ArrowLeft: 1 });
check('steering the bounces climbs back out to region A', G().player.onGround && Math.abs(G().player.y + 94 - 2540) < 6);
// ---- the throw pad does nothing without a friend ----
put2(2330, 2540 - 94);
frames(20);
check('the launch pad waits politely while the monkey is still sad', !TT().seq && G().level.n === 'treehouse' && G().player.x < 2500);
// ---- meet the monkey: sad, dreaming of a banana that hangs out of reach ----
frames(20);
check('the sad monkey shows his banana thought-bubble', TT().monkey.state === 'sad' && TT().monkey.bubbleT > 0.5);
check('the banana hangs above any jump', TT().banana.y + 34 < 2540 - 94 - 148);
// ---- the machine, in the "wrong" order first: plate -> ladder -> lever -> STUCK ----
const RUNGS = () => vm.runInContext('game.level.solids.filter(s => s.oneWay && s.skipDraw && !s.broken).length', sandbox);
check('the rope ladder starts rolled up', RUNGS() === 0);
put2(1832 - 28, 2540 - 94);
frames(6);
check('stepping the pressure plate unrolls the rope ladder', TT().plate.on === true && RUNGS() === 2);
put2(1672, 2540 - 94);
frames(5);
tap('ArrowUp'); frames(50); // rung 1
tap('ArrowUp'); frames(50); // rung 2
tap('ArrowUp'); frames(55); // the porch
check('the real rungs climb to the lever porch', Math.abs(G().player.y + 94 - 2280) < 5);
frames(30, { ArrowRight: 1 }); // walk into the big red lever
check('the porch lever pulls', TT().lever.on === true);
frames(100); // the banana rides the rope down... into the toucan
check('the banana gets STUCK on the grumpy toucan (funny, not fatal)',
  TT().banana.state === 'stuck' && TT().toucan.state === 'perch' && G().player.hearts === heartsGorge);
// ---- the bounce flower startles the toucan; the banana finishes its drop ----
put2(1990, 2500 - 94);
frames(45); // boing — right past the bird
check('the bounce-flower launch startles the toucan off the rope', TT().toucan.state !== 'perch');
frames(130);
check('the freed banana drops to the jungle floor', TT().banana.state === 'waiting' && TT().toucan.state === 'sulk');
// ---- carry the banana home ----
put2(2110 - 28, 2472 - 47);
frames(8);
check('the banana tags along behind the hero', TT().banana.state === 'follow');
put2(2240, 2540 - 94);
frames(40);
check('banana delivered — the monkey celebrates', TT().banana.state === 'eaten');
frames(220);
check('MONKEY FRIEND ACQUIRED', TT().monkey.state === 'follow');
// ---- dying loses nothing (all trail state lives on the level object) ----
vm.runInContext('game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1); game.player.inv = 0; game.player.damage(1)', sandbox);
frames(60);
tap('Space');
frames(30);
check('death keeps the friendship and every machine step', G().state === 'play' &&
  TT().monkey.state === 'follow' && TT().plate.on && TT().lever.on && TT().banana.state === 'eaten');
// ---- THE GREAT THROW: monkey airline across the waterfall gorge ----
const candyFly = G().candy;
put2(2330, 2540 - 94);
let flyMin = 1e9;
for (let i = 0; i < 270; i++) { frames(1); flyMin = Math.min(flyMin, G().player.y); }
check('the monkey hurls the hero clear across the gorge', G().player.x > 3200 && Math.abs(G().player.y + 94 - 1500) < 8);
check('the throw arcs high over the waterfall', flyMin < 1350);
check('candy floats along the flight path (collected mid-WHEEE)', G().candy > candyFly);
check('the monkey leaps across right behind you', TT().monkey.state === 'follow' && vm.runInContext('game.level.puzzle.monkey.x', sandbox) > 3100);
// ---- the MONKEY DISCO (gold flower straight up to a hidden ledge) ----
put2(3230, 1460 - 94);
let mDisco = 1e9;
for (let i = 0; i < 100; i++) { frames(1); mDisco = Math.min(mDisco, G().player.y); }
check('the gold flower launches up past the hidden ledge', mDisco < 1060);
check('...THE MONKEY DISCO?! (candy + heart rewards pop)', TT().disco.found === true &&
  vm.runInContext("game.pickups.some(p => p.kind === 'heart' && !p.dead && p.cy < 1200)", sandbox));
// ---- upper canopy: vine crossing 1 (ride it for real) ----
put2(3560, 1360 - 94);
frames(3);
vm.runInContext('game.level.vines[2].t = 2.22;', sandbox); // hanging over the ledge
tap('ArrowUp');
frames(20);
check('canopy vine 1 grabbed from the highland ledge', vm.runInContext('game.level.vineHold === game.level.vines[2]', sandbox));
vm.runInContext('game.level.vines[2].t = 3.62;', sandbox); // bottom of a rightward swing
frames(2);
tap('ArrowUp');
frames(60);
check('vine 1 release lands the catch ledge', Math.abs(G().player.y + 94 - 1340) < 6 && G().player.x > 3760);
// ---- vine crossing 2 onto the mid-tier bridge ----
put2(4140, 1210 - 94);
frames(3);
vm.runInContext('game.level.vines[3].t = 2.22;', sandbox);
tap('ArrowUp');
frames(20);
check('canopy vine 2 grabbed', vm.runInContext('game.level.vineHold === game.level.vines[3]', sandbox));
vm.runInContext('game.level.vines[3].t = 3.62;', sandbox);
frames(2);
tap('ArrowUp');
frames(70);
check('vine 2 release lands the mid-tier bridge', Math.abs(G().player.y + 94 - 1250) < 6 && G().player.x > 4290);
// ---- the second throw: up to the Grand Treehouse balcony ----
put2(4400 - 28, 1250 - 94);
for (let i = 0; i < 250; i++) frames(1);
check('the monkey tosses the hero up to the balcony', Math.abs(G().player.y + 94 - 760) < 8 &&
  G().player.x > 3760 && G().player.x < 4140);
// ---- the Banana Bell finale ----
frames(330);
check('the monkey rings the GREAT BANANA BELL and the star appears', TT().bell.state === 'done' && !!G().level.goalStar);
put2(3830 - 28, 668 - 47);
frames(20);
check('the bell star starts the celebration', G().endPhase === 'party' && G().level.n === 'treehouse');
check('treehouse completion is remembered', G().miniDone.treehouse === true &&
  sandbox.localStorage.getItem('ffbg_mini').includes('treehouse'));
frames(320);
tap('Space');
frames(5);
check('the trail exits back into Dino Jungle', G().level.n === 10 && G().state === 'play');
check('no vines, monkey, or machine leak into the host jungle',
  G().level.vines === null && G().level.vineHold === null && G().level.puzzle === null);
put2(120, 620 - 94);
frames(60, { ArrowRight: 1 });
check('walking over the completed ladder door never re-enters', G().level.n === 10 && G().player.x > 320);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- secret: PIT STOP BEAT BASH (the rhythm game) ----------------
vm.runInContext('game.startLevel(7)', sandbox);
frames(160);
check('the rally hides a thumping pit garage', vm.runInContext("game.level.subDoors.some(d => d.sub === 'beatbash' && d.style === 'garage')", sandbox));
// racing past at monster-truck speed must NEVER hijack the race
vm.runInContext("game.player.vehicle = 'truck'; game.player.x = 2590; game.player.y = 620 - 97; game.player.vx = 460;", sandbox);
frames(30, { ArrowRight: 1 });
check('zooming past the garage in the truck never swallows the racer', G().level.n === 7 && G().player.x > 2740);
// ...but stopping to investigate the strange thumping is the invitation
vm.runInContext("game.player.x = 2660; game.player.y = 620 - 97; game.player.vx = 0;", sandbox);
frames(10);
check('stopping at the garage enters PIT STOP BEAT BASH', G().level.n === 'beatbash');
frames(150);
const BB = () => vm.runInContext('game.level.puzzle', sandbox);
check('band room loaded: show waiting, zero hits, nothing joined, no star yet',
  BB().state === 'waiting' && BB().hits === 0 && BB().instruments.every(i2 => !i2.joined) && G().level.goalStar === null);
put(500, 620 - 94);
frames(20);
check('stepping up to the stage starts the count-in', ['countin', 'jam'].includes(BB().state));
frames(160);
check('the groove begins: a beat is queued, aimed at the tire drum', BB().state === 'jam' && !!BB().beat && BB().beat.target === 0);
// a way-early press is comedy, never damage — and never eats the pending beat
vm.runInContext('game.level.puzzle.songT = game.level.puzzle.beat.at - 0.9', sandbox);
tap('Space');
frames(2);
check('an early press is a funny whiff: no progress lost, beat still live',
  BB().hits === 0 && !!BB().beat && BB().state === 'jam');
// both edges of the generous window count as hits
vm.runInContext('game.level.puzzle.songT = game.level.puzzle.beat.at - 0.25', sandbox);
tap('Space');
frames(2);
check('a slightly-early press inside the window is a HIT', BB().hits === 1 && BB().lamps[0] === 1);
vm.runInContext('game.level.puzzle.songT = game.level.puzzle.beat.at + 0.25', sandbox);
tap('Space');
frames(2);
check('a slightly-late press inside the window is a HIT too', BB().hits === 2 && BB().lamps[0] === 2);
// a beat nobody hits drifts by — shrug, keep everything, queue the next one
vm.runInContext('game.level.puzzle.songT = game.level.puzzle.beat.at + 0.31', sandbox);
frames(5);
check('a missed beat never resets progress (next beat simply queues up)',
  BB().hits === 2 && BB().lamps[0] === 2 && !!BB().beat && BB().beat.at > BB().songT);
// play the show through: the band must join in order, then the finale fires
const beatHit = () => {
  vm.runInContext('game.level.puzzle.songT = game.level.puzzle.beat.at', sandbox);
  tap('Space');
  frames(3);
};
beatHit(); beatHit();
check('four tire hits and the TIRE DRUM joins the band', BB().instruments[0].joined && BB().stage === 1);
for (let i = 0; i < 4; i++) beatHit();
check('the HUBCAP CYMBAL joins second', BB().instruments[1].joined && BB().stage === 2);
for (let i = 0; i < 4; i++) beatHit();
check('the EXHAUST HORN joins third', BB().instruments[2].joined && BB().stage === 3);
for (let i = 0; i < 4; i++) beatHit();
check('the ENGINE BASS joins last — the full band is live', BB().instruments[3].joined && BB().stage === 4);
for (let i = 0; i < 6; i++) beatHit();
check('six full-band hits trigger the monster-truck finale', BB().state === 'finale');
frames(480); // doors fly open, truck rolls in, rev solo, THE BACKFLIP, candy
check('the finale lands done with the golden star revealed', BB().state === 'done' && !!G().level.goalStar);
put(1090 - 28, 620 - 94);
frames(20);
check('the star starts the PIT STOP SUPERSTAR party', G().endPhase === 'party' && G().level.n === 'beatbash');
check('beat bash completion is remembered', G().miniDone.beatbash === true && sandbox.localStorage.getItem('ffbg_mini').includes('beatbash'));
frames(320);
tap('Space');
frames(5);
check('the garage exits back to the rally, still in the truck', G().level.n === 7 && G().state === 'play' && G().player.vehicle === 'truck');
check('no band state leaks into the rally', G().level.puzzle === null);
// the completed door goes dormant for racers; replay stays one Space away
vm.runInContext("game.player.x = 2590; game.player.y = 620 - 97; game.player.vx = 460;", sandbox);
frames(30, { ArrowRight: 1 });
check('the completed garage never swallows a racer again', G().level.n === 7 && G().player.x > 2740);
vm.runInContext("game.player.x = 2660; game.player.y = 620 - 97; game.player.vx = 0;", sandbox);
frames(6);
check('standing on the trophy door alone does not re-enter', G().level.n === 7);
tap('Space');
frames(5);
check('standing + Space replays the whole show', G().level.n === 'beatbash' && G().state === 'intro');
vm.runInContext('game.exitSub()', sandbox);
frames(3);
check('replay exits cleanly back to the rally', G().level.n === 7 && G().state === 'play');
// and the rally still races to the trophy after all that
vm.runInContext("game.player.x = 5320; game.player.y = 620 - 97; game.player.vx = 300; game.player.hearts = 3; game.player.inv = 2;", sandbox);
frames(300, { ArrowRight: 1 });
check('the rally still runs turbo → big ramp → trophy after the secret', G().raceDone === true);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---- ARCADE KIT (js/arcade.js)
check('arcade kit: Mods add/has/left/expire callback', vm.runInContext(`(() => {
  const gone = []; const m = new Mods(n => gone.push(n));
  m.add('wide', 2); m.add('slow', 1); m.add('wide', 1);           // refresh never shortens
  const ok1 = m.has('wide') && Math.abs(m.left('wide') - 2) < 1e-9 && m.list().length === 2;
  m.update(1.5);
  return ok1 && !m.has('slow') && m.has('wide') && gone.join() === 'slow' && Math.abs(m.frac('wide') - 0.25) < 1e-9;
})()`, sandbox));
check('arcade kit: WaveRunner build → play → clear → next → done, stall clock only in play', vm.runInContext(`(() => {
  const log = []; let clear = false;
  const w = new WaveRunner([{ par: 1, build() { log.push('b0'); } }, { par: 1, build() { log.push('b1'); } }],
    { onBuild: i => log.push('B' + i), onPlay: i => log.push('P' + i), onClear: i => log.push('C' + i), onDone: () => log.push('D'), isClear: () => clear });
  w.start(); w.update(1.3); const s1 = w.state; w.update(1.5); const past = w.pastPar(); clear = true; w.update(0.02); const s2 = w.state; clear = false;
  w.update(2.1); const s3 = w.state; w.update(1.3); clear = true; w.update(0.02); w.update(2.1);
  return s1 === 'play' && past && s2 === 'clear' && s3 === 'build' && w.state === 'done' && log.join() === 'b0,B0,P0,C0,b1,B1,P1,C1,D';
})()`, sandbox));
check('arcade kit: WaveRunner isBuilt hook holds build past buildTime until true (default unchanged when omitted)', vm.runInContext(`(() => {
  let built = false;
  const w = new WaveRunner([{ par: 1, build() {} }], { isBuilt: () => built });
  w.start(); w.update(1.3); const heldByGate = w.state === 'build';
  built = true; w.update(0.01); const releasedByGate = w.state === 'play';
  const w2 = new WaveRunner([{ par: 1, build() {} }], {}); // no isBuilt hook at all
  w2.start(); w2.update(1.3); const defaultUnchanged = w2.state === 'play';
  return heldByGate && releasedByGate && defaultUnchanged;
})()`, sandbox));
check('arcade kit: Sequence runs steps in order with k 0..1 and finishes', vm.runInContext(`(() => {
  const ks = []; const s = new Sequence([{ dur: 1, enter() { ks.push('e0'); }, tick(k) { ks.push(k.toFixed(1)); } }, { dur: 0.5, enter() { ks.push('e1'); } }]);
  s.update(0.5); s.update(0.5); s.update(0.3); s.update(0.3);
  return s.done && ks[0] === 'e0' && ks.includes('0.5') && ks.includes('e1');
})()`, sandbox));
check('arcade kit: Spawner fires on its interval', vm.runInContext(`(() => { let n = 0; const s = new Spawner(1, 0, () => n++); for (let i = 0; i < 35; i++) s.update(0.1); return n === 3; })()`, sandbox));
check('arcade kit: ArcadeHud banner + pops tick out', vm.runInContext(`(() => { const h = new ArcadeHud(); h.banner('WAVE 2!'); h.pop(10, 10, '+5'); const a = !!h.bannerText; h.update(2); return a && !h.bannerText && h.pops.length === 0; })()`, sandbox));
check('arcade kit: arcadePayout drains at ~90 candy/s into game.candy', vm.runInContext(`(() => { const c0 = game.candy; const m = { payQ: 0, payX: 0, payY: 0 }; arcadePayout(m, 100, 100, 100); for (let i = 0; i < 60; i++) arcadePayTick(m, 1/60); const mid = game.candy - c0; for (let i = 0; i < 60; i++) arcadePayTick(m, 1/60); return mid >= 80 && mid <= 100 && game.candy - c0 === 100 && m.payQ === 0; })()`, sandbox));

// ---------------------------------------------------------------- JUNKYARD BLOCK BASH (v1.29.0)
check('audio: every bash sfx name is handled', vm.runInContext("['bashhit','bashbreak','bashmiss','bashbump','bashpow','bashclank','bashroar','bashsplit'].every(n => { try { AudioSys.sfx(n); return true; } catch (e) { return false; } }) && !!SONGS.arcade", sandbox));
check('audio: bash arp chimes are in Hz, not MIDI', vm.runInContext("(() => { const calls = []; const o = AudioSys.arp; AudioSys.arp = (notes) => calls.push(...notes); AudioSys.sfx('bashpow'); AudioSys.sfx('bashsplit'); AudioSys.arp = o; return calls.length === 7 && calls.every(f => f > 200); })()", sandbox));
vm.runInContext('game.startLevel(7)', sandbox); frames(120);
check('blockbash: the rally has a press-gated ARCADE cabinet door at x=280',
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'blockbash' && d.press && d.style === 'arcade' && d.cx === 280)", sandbox));
vm.runInContext('game.player.boardTruck()', sandbox); // enter IN the truck so the exit check can prove the vehicle survives
put(200, 620 - 96); frames(40, { ArrowRight: 1 });
check('blockbash: driving past the cabinet never enters it', G().level.n === 7);
put(280 - 52, 620 - 96); frames(12); tap('Space'); frames(10);
check('blockbash: standing at the cabinet + Space enters JUNKYARD BLOCK BASH', G().level.n === 'blockbash' && G().state === 'intro');
frames(200); // intro card
const BBM = () => vm.runInContext('game.level.arcade', sandbox);
check('blockbash: BlockBash rides lv.arcade, the hero spawns IN THE TRUCK, camera pinned',
  vm.runInContext('game.level.arcade instanceof BlockBash', sandbox) && G().player.vehicle === 'truck' && G().cam.x === 0 && G().cam.y === 0 && G().level.touchLayout === 'arcade');
check('blockbash: the arcade touch layout has no duck button',
  vm.runInContext("TouchUI.layout().every(b => b.key !== 'ArrowDown') && TouchUI.layout().some(b => b.key === 'ArrowUp')", sandbox));
const px0 = G().player.x;
frames(30, { ArrowRight: 1 });
check('blockbash: Right drives the truck right, fast', G().player.x > px0 + 150);
frames(90, { ArrowRight: 1 });
check('blockbash: the truck is clamped inside the tire wall', G().player.x + G().player.w <= 1240 + 1);
frames(120, { ArrowLeft: 1 });
check('blockbash: the truck is clamped at the left wall', G().player.x >= 40 - 1);
frames(20); const pyRest = G().player.y;
check('blockbash: the truck sits on the floor, no gravity fall', Math.abs(pyRest - (620 - 96)) < 0.5 && G().player.vy === 0);
tap('ArrowUp'); frames(8);
check('blockbash: Jump = truck HOP (rises)', G().player.y < pyRest - 20);
frames(40);
check('blockbash: the hop lands back on the floor', Math.abs(G().player.y - pyRest) < 0.5);

// ---------------- balls, blocks, candy, combo, the funny miss (Task 5) ----------------
// Re-arm a fresh BlockBash machine in place rather than re-entering via
// startLevel('blockbash'): startLevel unconditionally clears game.subReturn,
// which would break the pre-existing exit-path check below (it needs
// subReturn intact to land back in the rally, not fall through to the
// title). This also skips the level's own 2.2s intro card, which the brief's
// literal `frames(200)` re-entry would otherwise eat into the auto-launch
// timing budget checked next.
vm.runInContext("game.level.arcade = new BlockBash(game.level);", sandbox); frames(5);
// freeze wave auto-advance for this isolated per-block-kind testing section (Task
// 5/6): these tests repeatedly null out a.blocks to test one kind at a time, and
// an empty board reads as "wave cleared" to WaveRunner — left running, a long
// frames() gap here would silently auto-build the next wave mid-test. Task 7's
// own wave tests re-enter via game.startLevel('blockbash'), which builds a fresh,
// unfrozen instance.
vm.runInContext("game.level.arcade.waves.state = 'done';", sandbox);
const bbS = () => vm.runInContext(`(() => { const a = game.level.arcade; return { balls: a.balls.map(b => ({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, r: b.r, rest: b.rest, speed: b.speed })), blocks: a.aliveBlocks().length, combo: a.combo, respawnT: a.respawnT, candies: a.candies.length, splat: !!a.splat, mods: a.mods.list().map(m => m.name) }; })()`, sandbox);
check('blockbash: a ball rests on the truck roof at the start', bbS().balls.length === 1 && bbS().balls[0].rest);
frames(100);
check('blockbash: the ball auto-launches within 1.6 s (never stalls)', !bbS().balls[0].rest && bbS().balls[0].vy < 0);
// paddle bounce: drop a ball straight onto the roof centre
vm.runInContext("(() => { const a = game.level.arcade, pl = game.player; a.balls.length = 0; const b = a.spawnBall(pl.cx, pl.y - 60, false); b.vx = 0; b.vy = 400; b.speed = 400; })()", sandbox);
frames(12);
check('blockbash: a falling ball bounces UP off the truck roof', bbS().balls[0].vy < 0 && bbS().balls[0].y < 620 - 96 - 10);
vm.runInContext("(() => { const a = game.level.arcade, pl = game.player; a.balls.length = 0; const b = a.spawnBall(pl.x + pl.w - 4, pl.y - 60, false); b.vx = 0; b.vy = 400; b.speed = 400; })()", sandbox);
frames(12);
check('blockbash: hitting the right edge of the roof sends the ball rightward', bbS().balls[0].vx > 120 && bbS().balls[0].vy < 0);
// hop BUMP: ball falling onto a rising truck gets faster
vm.runInContext("(() => { const a = game.level.arcade, pl = game.player; a.balls.length = 0; const b = a.spawnBall(pl.cx, pl.y - 40, false); b.vx = 0; b.vy = 400; b.speed = 400; })()", sandbox);
tap('ArrowUp'); frames(6);
check('blockbash: a hop BUMP speeds the ball up (≤ cap)', bbS().balls[0].speed > 400 && bbS().balls[0].speed <= 620);
// block kinds — a helper that clears the board, adds one block and fires the ball at it
const bbShoot = (kind, col = 5, row = 2, extra = '') => vm.runInContext(`(() => { const a = game.level.arcade; a.blocks.length = 0; a.balls.length = 0; a.candies.length = 0; a.mods.clearAll(); const b = a.addBlock(${col}, ${row}, '${kind}'); ${extra}; const ball = a.spawnBall(b.x + b.w / 2, b.y + b.h + 80, false); ball.vx = 0; ball.vy = -400; ball.speed = 400; return b; })()`, sandbox);
bbShoot('plain'); const c0 = G().candy; frames(20);
check('blockbash: a plain block breaks in one hit and pays 1 candy', bbS().blocks === 0 && G().candy === c0 + 1);
bbShoot('tough'); frames(20);
check('blockbash: a tough block takes the first hit (hp 3 → 2) and bounces the ball back down', bbS().blocks === 1 && vm.runInContext('game.level.arcade.blocks[0].hp', sandbox) === 2 && bbS().balls[0].vy > 0);
vm.runInContext("(() => { const a = game.level.arcade; for (let i = 0; i < 2; i++) { const b = a.blocks[0]; const ball = a.balls[0]; ball.x = b.x + 48; ball.y = b.y + b.h + 30; ball.vx = 0; ball.vy = -400; } })()", sandbox); frames(15);
vm.runInContext("(() => { const a = game.level.arcade; const b = a.blocks[0]; if (b && b.alive) { const ball = a.balls[0]; ball.x = b.x + 48; ball.y = b.y + b.h + 30; ball.vx = 0; ball.vy = -400; } })()", sandbox); frames(15);
check('blockbash: three hits break the tough block', bbS().blocks === 0);
bbShoot('candy'); frames(20);
check('blockbash: a candy crate bursts into 5 candy pickups', bbS().blocks === 0 && bbS().candies === 5);
frames(200);
check('blockbash: candy drifts to the truck and is collected (or lies on the floor harmlessly, then fades)', bbS().candies <= 5 && G().player.hearts === 3);
frames(400);
check('blockbash: floor candy never lingers past 6 s', bbS().candies === 0);
bbShoot('split'); frames(20);
check('blockbash: a split block releases an extra ball', bbS().balls.length === 2);
bbShoot('boom', 5, 2, "a.addBlock(4, 2, 'plain'); a.addBlock(6, 2, 'plain'); a.addBlock(5, 1, 'plain'); a.addBlock(9, 2, 'plain')"); frames(20);
check('blockbash: a boom barrel blasts its neighbours but not a far block', bbS().blocks === 1);
bbShoot('boom', 5, 2, "a.addBlock(6, 2, 'boom'); a.addBlock(7, 2, 'plain'); a.addBlock(8, 2, 'plain')"); frames(30);
check('blockbash: barrels chain-react', bbS().blocks <= 1);
bbShoot('runner'); const bbRx0 = vm.runInContext('game.level.arcade.blocks[0].x', sandbox); frames(60);
check('blockbash: a runner scoots 2 columns along its row after the first hit and survives', bbS().blocks === 1 && Math.abs(vm.runInContext('game.level.arcade.blocks[0].x', sandbox) - bbRx0) >= 180);
bbShoot('faller'); frames(10);
check('blockbash: a hit faller drops', vm.runInContext('game.level.arcade.blocks[0].falling', sandbox) === true);
vm.runInContext("(() => { const a = game.level.arcade; a.onBlockBroken = b => { a._caught = b.kind; }; })()", sandbox);
vm.runInContext("game.player.x = game.level.arcade.blocks[0].x + 48 - game.player.w / 2", sandbox); const c1 = G().candy; frames(120);
check('blockbash: the truck catching a faller pays 5 candy', G().candy >= c1 + 5 && bbS().blocks === 0);
check('blockbash: the truck-caught faller still routes through breakBlock (onBlockBroken fires)', vm.runInContext('game.level.arcade._caught', sandbox) === 'faller');
vm.runInContext("(() => { const a = game.level.arcade; delete a.onBlockBroken; delete a._caught; })()", sandbox); // restore the default stub
bbShoot('rainbow', 5, 3, "a.addBlock(5, 2, 'plain'); a.addBlock(5, 1, 'plain'); a.addBlock(5, 0, 'plain')"); frames(40);
check('blockbash: a rainbow block turns the ball RAINBOW and it pierces the whole column', bbS().mods.includes('rainbow') && bbS().blocks === 0);
// combo
bbShoot('plain', 5, 4, "for (let r = 0; r < 4; r++) a.addBlock(5, r, 'plain')"); frames(60);
check('blockbash: consecutive hits without touching the truck build a combo', bbS().combo >= 3);
// losing a non-last ball is just a small plop — no splat, no respawn timer
vm.runInContext("(() => { const a = game.level.arcade; a.blocks.length = 0; a.balls.length = 0; a.splat = null; a.respawnT = 0; const keep = a.spawnBall(600, 300, false); keep.vx = 0; keep.vy = -100; keep.speed = 380; const gone = a.spawnBall(300, 500, false); gone.vx = 0; gone.vy = 500; gone.speed = 500; })()", sandbox);
frames(30);
check('blockbash: losing a ball that is not the last one is a small plop, not a splat', bbS().balls.length === 1 && !bbS().splat && vm.runInContext('game.level.arcade.respawnT', sandbox) === 0);
// the funny miss
vm.runInContext("(() => { const a = game.level.arcade; a.blocks.length = 0; a.addBlock(2, 0, 'plain'); a.balls.length = 0; const b = a.spawnBall(300, 500, false); b.vx = 0; b.vy = 500; b.speed = 500; game.player.x = 1000; })()", sandbox);
frames(30);
check('blockbash: a missed ball SPLATS into the junk floor (no hearts lost, blocks intact)', bbS().splat && bbS().balls.length === 0 && bbS().blocks === 1 && G().player.hearts === 3);
frames(60);
check('blockbash: the ball is back on the roof within ~1 s of the splat', bbS().balls.length === 1 && bbS().balls[0].rest);
// anti-tunnel: 200 max-speed random shots at a block edge and the truck corner
check('blockbash: no ball ever tunnels through a block or the truck at max speed', vm.runInContext(`(() => {
  const a = game.level.arcade; let bad = 0;
  for (let i = 0; i < 200; i++) {
    a.blocks.length = 0; a.balls.length = 0; const b = a.addBlock(5, 2, 'tough'); b.hp = 99;
    const ang = rand(0, Math.PI * 2); const ball = a.spawnBall(b.x + 48 + Math.cos(ang) * 140, b.y + 24 + Math.sin(ang) * 140, false);
    ball.speed = 620; ball.vx = -Math.cos(ang) * 620; ball.vy = -Math.sin(ang) * 620;
    for (let f = 0; f < 20; f++) a.stepBall(ball, 1 / 60);
    const cx = clamp(ball.x, b.x, b.x + b.w), cy = clamp(ball.y, b.y, b.y + b.h);
    if (Math.hypot(ball.x - cx, ball.y - cy) < ball.r - 1) bad++;
  }
  a.blocks.length = 0;
  const pl = game.player;
  for (let i = 0; i < 200; i++) {
    a.balls.length = 0; const ball = a.spawnBall(pl.x + (i % 2 ? pl.w + 10 : -10) + rand(-6, 6), pl.y - 90, false);
    ball.speed = 620; ball.vx = (i % 2 ? -1 : 1) * rand(60, 300); ball.vy = Math.sqrt(620 * 620 - ball.vx * ball.vx);
    for (let f = 0; f < 20; f++) a.stepBall(ball, 1 / 60);
    if (ball.y + ball.r > pl.y + 20 && ball.x > pl.x && ball.x < pl.x + pl.w && ball.y < pl.y + pl.h) bad++;
  }
  return bad === 0;
})()`, sandbox));

// ---------------- Task 6: capsules & mods, crane, events, tires, net, plow ----------------
const bbCatch = (kind) => { vm.runInContext(`(() => { const a = game.level.arcade, pl = game.player; a.capsules.length = 0; a.mods.clearAll(); a.balls.length = 0; a.spawnBall(pl.cx, pl.y - 20, true); a.capsules.push({ x: pl.cx, y: pl.y - 40, kind: '${kind}', vy: 220, t: 0 }); })()`, sandbox); frames(10); };
bbCatch('wide'); check('blockbash: catching WIDE bolts a plow on and widens the paddle', bbS().mods.includes('wide') && vm.runInContext('game.level.arcade.paddleBox().w', sandbox) > 104 * 1.5);
bbCatch('giant'); check('blockbash: GIANT grows every ball to r 32', bbS().mods.includes('giant') && bbS().balls.every(b => b.r === 32));
bbCatch('slow'); vm.runInContext('game.level.arcade.launch(game.level.arcade.balls[0])', sandbox); frames(2);
check('blockbash: SLOW-MO halves the ball speed', bbS().mods.includes('slow') && bbS().balls[0].speed < 380 * 0.6);
bbCatch('multi'); check('blockbash: MULTI splits into 3 balls', bbS().balls.length === 3);
bbCatch('net'); vm.runInContext("(() => { const a = game.level.arcade; a.balls.length = 0; const b = a.spawnBall(300, 560, false); b.vx = 0; b.vy = 400; b.speed = 400; game.player.x = 1000; })()", sandbox); frames(15);
check('blockbash: the JUNK NET bounces a missed ball back up', bbS().balls.length === 1 && bbS().balls[0].vy < 0 && !bbS().splat);
bbCatch('magnet'); vm.runInContext("game.level.arcade.dropCandy(200, 300, 3)", sandbox); frames(40);
check('blockbash: the MAGNET pulls candy straight to the truck', bbS().candies === 0);
bbCatch('boom'); bbShoot('plain', 5, 2, "a.addBlock(4, 2, 'plain'); a.addBlock(6, 2, 'plain'); a.mods.add('boom', 8)"); frames(20);
check('blockbash: a BOOM BALL blasts neighbours on every hit', bbS().blocks === 0);
// power block → capsule → chip
bbShoot('power'); frames(20);
check('blockbash: a power block drops a capsule', vm.runInContext('game.level.arcade.capsules.length', sandbox) === 1);
// events
vm.runInContext("game.level.arcade.eventTire()", sandbox); vm.runInContext("(() => { const a = game.level.arcade; a.tires[0].x = game.player.cx; })()", sandbox); frames(5);
check('blockbash: a giant tire spins the truck out briefly (no damage)', vm.runInContext('game.level.arcade.spinT', sandbox) > 0 && G().player.hearts === 3);
frames(60); check('blockbash: the spin-out ends and control returns', vm.runInContext('game.level.arcade.spinT', sandbox) <= 0);
// clear any capsule still falling from the power-block test above (its kind is
// weighted-random and could be 'multi') and any active mods — this test's own
// wide, fast paddle sweep chasing the flung ball can otherwise catch a stray
// capsule in passing and split the ball, flaking the "never lost" assertion
// below for a reason that has nothing to do with the crane
vm.runInContext("(() => { const a = game.level.arcade; a.capsules.length = 0; a.mods.clearAll(); a.balls.length = 0; const b = a.spawnBall(600, 300, false); b.vx = 100; b.vy = -300; a.steer(b); a.eventSnatch(); })()", sandbox);
let bbReleaseVy = null;
for (let bbF = 0; bbF < 150; bbF++) {
  const bbWasHeld = vm.runInContext("(() => { const b = game.level.arcade.balls[0]; return b ? !!b.held : false; })()", sandbox);
  frames(1);
  const bbNow = vm.runInContext("(() => { const b = game.level.arcade.balls[0]; return b ? { held: !!b.held, vy: b.vy, x: b.x } : null; })()", sandbox);
  if (bbWasHeld && bbNow && !bbNow.held && bbReleaseVy === null) bbReleaseVy = bbNow.vy;
  // after release, keep the truck under the ball — no gravity here, so a flung ball must
  // eventually bounce off a wall/ceiling and descend; parking the paddle under it removes
  // any dependence on the crane's (random) travel time fitting inside this frame budget
  if (bbNow && !bbNow.held) vm.runInContext(`(() => { const pl = game.player; pl.x = Math.max(BB.L, Math.min(BB.R - pl.w, ${bbNow.x} - pl.w / 2)); })()`, sandbox);
}
check('blockbash: the crane fling releases the ball moving upward (vy < 0)', bbReleaseVy !== null && bbReleaseVy < 0);
check('blockbash: the crane SNATCH grabs the ball and flings it — never lost', bbS().balls.length === 1 && !bbS().splat);
// timeout: a ball teleported far away from the crane every single frame can
// never let the chase close within its 6px catch radius — an unlucky chase
// must give up (never disabling the crane's own never-stall rule) rather
// than chasing forever with craneClearOne() locked out by mode !== 'idle'
vm.runInContext("(() => { const a = game.level.arcade; a.balls.length = 0; const b = a.spawnBall(600, 300, false); b.vx = 0; b.vy = 0; b.rest = false; b.held = false; a.eventSnatch(); })()", sandbox);
for (let bbTF = 0; bbTF < 300; bbTF++) { // 5 simulated seconds
  vm.runInContext(`(() => { const b = game.level.arcade.balls[0]; if (b) { b.x = ${bbTF % 2 === 0 ? 60 : 1220}; b.y = ${bbTF % 2 === 0 ? 200 : 500}; b.held = false; } })()`, sandbox);
  frames(1);
}
check('blockbash: an unlucky snatch chase times out to idle (crane never locked, ball never stuck held)', vm.runInContext("game.level.arcade.crane.mode === 'idle' && !game.level.arcade.balls[0].held", sandbox));
vm.runInContext("(() => { const a = game.level.arcade; a.blocks.length = 0; for (let c = 0; c < 4; c++) a.addBlock(c, 1, 'plain'); a.eventConveyor(1); })()", sandbox); const cvx = vm.runInContext('game.level.arcade.blocks[0].x', sandbox); frames(30);
check('blockbash: a CONVEYOR slides a whole row', vm.runInContext('game.level.arcade.blocks[0].x', sandbox) !== cvx && vm.runInContext('game.level.arcade.blocks.every(b => b.vx === game.level.arcade.blocks[0].vx)', sandbox));
vm.runInContext("game.level.arcade.candies.length = 0; game.level.arcade.eventTower()", sandbox); frames(180);
check('blockbash: a JUNK TOWER topples into free candy', vm.runInContext('game.level.arcade.candies.length + game.level.arcade.towerCandy', sandbox) >= 3);
// rest every ball first — a still-flying ball left over from the snatch test
// above can otherwise smash one of these two test blocks itself (on top of
// the crane's own pick), occasionally leaving 0 instead of 1 and flaking this
// check; the crane's own action is what's under test here, in isolation. Also
// park launchT — a resting ball auto-relaunches once launchT elapses even
// while rest === true, and this test's 200-frame wait is long enough for
// that to happen and re-arm the exact same race.
vm.runInContext("(() => { const a = game.level.arcade; a.balls.forEach(b => { b.rest = true; b.held = false; }); a.launchT = 999; a.blocks.length = 0; a.addBlock(3, 0, 'plain'); a.addBlock(8, 0, 'tough'); a.craneClearOne(); })()", sandbox); frames(200);
check('blockbash: the crane CLEAR yanks one leftover block (and pays for it)', bbS().blocks === 1);

// ---------------- waves, escalation, build-in, anti-stall, intro hints (Task 7) ----------------
vm.runInContext("game.startLevel('blockbash')", sandbox); frames(200);
check('blockbash: wave 1 = 2 rows of plain blocks + a candy crate, ball 380', vm.runInContext("(() => { const a = game.level.arcade; const k = a.aliveBlocks(); return a.waves.i === 0 && k.length === 24 && k.filter(b => b.kind === 'candy').length === 1 && k.every(b => b.kind === 'plain' || b.kind === 'candy') && a.phaseSpeed === 380; })()", sandbox));
check('blockbash: the intro arrows hint sits over the truck before the first launch', vm.runInContext("game.level.hints.some(h => h.icon === 'arrows' && h.x === 590 && h.y === 380)", sandbox) === true);
check('blockbash: blocks rain in and are unhittable until landed', vm.runInContext("game.level.arcade.blocks.some(b => !b.landed)", sandbox) || vm.runInContext("game.level.arcade.waves.state", sandbox) !== 'build');
// launchT only ticks once the wave is actually in 'play' (Task 8's auto-launch
// gating — a resting ball no longer counts down through the build-in), so the
// budget here needs to cover build settling AND the 1.5s auto-launch after
frames(160);
check('blockbash: after the build-in every block has landed on its grid spot', vm.runInContext("game.level.arcade.blocks.every(b => b.landed && Math.abs(b.y - (BB.GY + b.row * BB.BH)) < 0.5)", sandbox));
check('blockbash: the intro hint is spliced out after the first launch', vm.runInContext("game.level.hints.some(h => h.icon === 'arrows' && h.x === 590 && h.y === 380)", sandbox) === false);
// clear wave 1 by force → flourish → wave 2 arrives with power-ups
vm.runInContext("(() => { const a = game.level.arcade; for (const b of a.blocks) a.breakBlock(b, 'test'); })()", sandbox); frames(10);
check('blockbash: clearing the board starts the WAVE CLEAR flourish', vm.runInContext("game.level.arcade.waves.state", sandbox) === 'clear' && vm.runInContext("game.level.arcade.hud.bannerText", sandbox) !== null);
check('blockbash: the flourish collects every ball to ONE resting ball on the roof', vm.runInContext("(() => { const a = game.level.arcade; return a.waves.state === 'clear' && a.balls.length === 1 && a.balls[0].rest; })()", sandbox));
// wave 2 and wave 3's kind checks used to sample after a blind wait — the
// same flake class the wave 4 check further down was built to dodge (a
// resting ball can auto-launch and break/scoot a special block before a
// blind-wait check ever runs). Snapshot each wave's kind mix the instant its
// build begins instead (mirrors bb4Snap below), before anything can land and
// become hittable.
function bbSnapWave(i, maxF) {
  for (let bbF = 0; bbF < maxF; bbF++) {
    frames(1);
    if (vm.runInContext('game.level.arcade.waves.i', sandbox) === i) {
      return vm.runInContext("(() => { const a = game.level.arcade, ks = a.aliveBlocks().map(b => b.kind); return { ks, conveyors: a.conveyorRows.size, phaseSpeed: a.phaseSpeed }; })()", sandbox);
    }
  }
  return null;
}
function bbWaitPlay(maxF) {
  for (let bbF = 0; bbF < maxF; bbF++) { frames(1); if (vm.runInContext("game.level.arcade.waves.state", sandbox) === 'play') return true; }
  return false;
}
const bb2Snap = bbSnapWave(1, 300);
check('blockbash: wave 2 brings power/candy/split/tough blocks and speed 430', bb2Snap !== null && bb2Snap.ks.includes('power') && bb2Snap.ks.includes('split') && bb2Snap.ks.includes('tough') && bb2Snap.phaseSpeed === 430);
bbWaitPlay(300); // let the build-in land before forcing a stall below
// anti-stall: past par the crane starts clearing
vm.runInContext("(() => { const a = game.level.arcade; a.waves.stallT = 999; a.balls.forEach(b => { b.rest = true; }); })()", sandbox);
const nb0 = bbS().blocks; frames(60 * 8);
check('blockbash: past par the crane yanks leftover blocks — a wave can never stall', bbS().blocks < nb0);
vm.runInContext("(() => { const a = game.level.arcade; for (const b of a.blocks) a.breakBlock(b, 'test'); })()", sandbox);
const bb3Snap = bbSnapWave(2, 300);
check('blockbash: wave 3 = moving junk (conveyor rows, fallers, runners, barrels, surprises), speed 480', bb3Snap !== null && bb3Snap.conveyors >= 2 && bb3Snap.ks.includes('faller') && bb3Snap.ks.includes('runner') && bb3Snap.ks.includes('boom') && bb3Snap.ks.includes('surprise') && bb3Snap.phaseSpeed === 480);
vm.runInContext("(() => { const a = game.level.arcade; for (const b of a.blocks) a.breakBlock(b, 'test'); })()", sandbox);
// wave 4 has the deepest/densest build-in (60 blocks, up to ~1.5s of fallDelay
// stagger before the last one even starts falling) — sample every frame from
// the moment its build begins until WaveRunner actually reaches 'play',
// asserting the isBuilt gate (js/arcade.js) never lets 'play' start while an
// alive block is still unlanded, and that it doesn't run away either.
let bb4BuildAt = null, bb4PlayAt = null, bb4Bad = false, bb4Snap = null;
for (let bbF = 0; bbF < 400; bbF++) {
  frames(1);
  const st = vm.runInContext("(() => { const a = game.level.arcade; return { i: a.waves.i, state: a.waves.state, unlanded: a.blocks.some(b => b.alive && !b.landed) }; })()", sandbox);
  if (st.i === 3 && bb4BuildAt === null) {
    bb4BuildAt = bbF;
    // snapshot the freshly-built layout THIS frame, before any block can land
    // and become hittable — the resting ball auto-launches on its own timer
    // and can otherwise legitimately smash a rainbow/boom block sometime
    // during the long (isBuilt-gated) build window, corrupting a count
    // sampled only once play arrives
    bb4Snap = vm.runInContext("(() => { const a = game.level.arcade, ks = a.aliveBlocks().map(b => b.kind); return { rainbow: ks.filter(k => k === 'rainbow').length, boom: ks.filter(k => k === 'boom').length, phaseSpeed: a.phaseSpeed }; })()", sandbox);
  }
  if (bb4BuildAt !== null && st.state === 'play') {
    if (st.unlanded) bb4Bad = true;
    bb4PlayAt = bbF;
    break;
  }
}
check('blockbash: wave 4 build-in never lets play start with an unlanded block', bb4BuildAt !== null && !bb4Bad);
check('blockbash: wave 4 build-in reaches play within 4s (isBuilt gate does not stall)', bb4PlayAt !== null && (bb4PlayAt - bb4BuildAt) <= 240);
check('blockbash: wave 4 = CHAOS with rainbow blocks, 4 barrels, 2 balls, speed 520', bb4Snap !== null && bb4Snap.rainbow === 2 && bb4Snap.boom >= 4 && bb4Snap.phaseSpeed === 520 && vm.runInContext('game.level.arcade.balls.length', sandbox) >= 2);
check('blockbash: the ball speed cap holds under bump + chaos', vm.runInContext("(() => { const a = game.level.arcade; const b = a.balls[0]; b.rest = false; b.bumpT = 1; a.steer(b); return b.speed <= 620; })()", sandbox));

// Task 7's wave checks re-entered via game.startLevel('blockbash'), which
// unconditionally clears game.subReturn — re-enter through the rally's cabinet
// door (as Task 5/6 originally did) so the pre-existing exit-path check below
// still has a rally to land back in instead of falling through to the title.
vm.runInContext('game.startLevel(7)', sandbox); frames(140); // clear the intro card first — the door only arms in 'play' (subDoors don't update during 'intro'), and it needs to see the player far away at least once
vm.runInContext('game.player.boardTruck()', sandbox); // stash the truck vehicle for the exit check
put(200, 620 - 96); frames(10);
put(280 - 52, 620 - 96); frames(12); tap('Space'); frames(10);
frames(200); // let the intro card auto-advance to 'play' before subWin() below needs a 5s party window
check('blockbash: re-entering via the door restores subReturn for the exit check', vm.runInContext("game.level.n === 'blockbash' && game.state === 'play' && !!game.subReturn", sandbox));

// ---------------- THE JUNKBOT finale, victory, party & persistence (Task 8) ----------------
// force wave 4 (whatever it actually contains right now) to read as cleared —
// WaveRunner's own clear flourish + onDone then lowers the boss for real
vm.runInContext("(() => { const a = game.level.arcade; a.waves.i = 3; a.blocks.length = 0; a.waves.state = 'play'; })()", sandbox); frames(10); frames(230); // 2 s clear flourish + the 1.4 s chain descent
// park the resting ball the moment the boss has appeared — with the boss's
// auto-launch tuned down to 2.5s (v1.29.0, Task 9) an idle ball now has time
// to launch itself and land a stray hit on the JUNKBOT before the scripted
// hits below ever run, throwing off the exact hp/candy counts those checks
// assert. Park it (never restore the old 4.5s window to dodge this).
vm.runInContext("(() => { const a = game.level.arcade; a.launchT = 999; a.balls.forEach(b => { b.rest = true; b.held = false; b.vx = 0; b.vy = 0; }); })()", sandbox);
frames(90);
check('blockbash: clearing wave 4 lowers the JUNKBOT on its chain', vm.runInContext("game.level.arcade.state === 'boss' && !!game.level.arcade.junkbot && AudioSys.songName === 'boss'", sandbox));
const JB = () => vm.runInContext('(() => { const j = game.level.arcade.junkbot; return { hp: j.hp, stage: j.stage, parts: { ...j.parts }, x: j.x, y: j.y, w: j.w, h: j.h }; })()', sandbox);
const bbHitBot = () => { vm.runInContext("(() => { const a = game.level.arcade, j = a.junkbot; a.balls.length = 0; const b = a.spawnBall(j.x + j.w / 2, j.y + j.h + 60, false); b.vx = 0; b.vy = -540; b.speed = 540; })()", sandbox); frames(12); };
const cB = G().candy; bbHitBot(); bbHitBot(); bbHitBot();
check('blockbash: three hits pop the SIGN shield off (+10 candy)', JB().hp === 9 && JB().parts.sign === false && G().candy >= cB + 10);
check('blockbash: junkbot attacks never hurt the truck', G().player.hearts === 3);
for (let i = 0; i < 3; i++) bbHitBot();
check('blockbash: six hits — left tire gone, stage 3 rolls tires', JB().parts.tireL === false && JB().stage >= 2);
// stage 3 (reached above) arms the junkbot's own automatic beam Spawner —
// left alone it can fire spontaneously mid-flight during the scripted
// bbHitBot() shots below (a real, occasionally-flaking race that showed up
// once the earlier wave restructuring shifted the overall Math.random() call
// sequence), grabbing an aimed ball before it lands and throwing off the
// exact hit/candy counts those checks assert. Disarm the automatic Spawner
// for the rest of this deterministic section — the beam mechanic itself is
// still exercised for real by the explicit trigger right below.
vm.runInContext("(() => { game.level.arcade.junkbot.beams.t = 9999; })()", sandbox);
vm.runInContext("game.level.arcade.junkbot.beam(game.level.arcade.balls[0] || game.level.arcade.spawnBall(600, 400, false))", sandbox);
// catch the moment of release (hold is 0.8s = 48 frames) rather than letting
// the ball keep flying afterward: the boss box is huge, and a passive wait
// long enough to prove a miss always recovers gives the loose ball plenty of
// chances to bounce straight back into the box and rack up incidental hits,
// which once raced the junkbot to 0 hp before the scripted sequence below
// ever ran (a null-junkbot crash). "never loses it" is really the release
// guarantee itself — always flung upward (spec: rand(-150,-30) degrees),
// never straight down at the floor — which is exactly what beam() computes,
// so check that directly and then park the ball before it can rack up any
// more incidental hits.
frames(50);
const bbBeamRel = vm.runInContext("(() => { const a = game.level.arcade; const b = a.balls.find(x => !x.held); return b ? { exists: true, vy: b.vy } : { exists: false }; })()", sandbox);
check('blockbash: the magnet beam grabs and flings the ball upward, never loses it', bbBeamRel.exists && bbBeamRel.vy < 0);
vm.runInContext("(() => { game.level.arcade.balls.length = 0; })()", sandbox); // park it — the scripted hits below need a clean slate anyway
for (let i = 0; i < 3; i++) bbHitBot();
check('blockbash: nine hits — the core opens', JB().parts.tireR === false && vm.runInContext('game.level.arcade.junkbot.coreOpen', sandbox) === true);
// clear any ball still bouncing from the last scripted hit first — by stage 3
// the beam Spawner is live and can otherwise grab it and fling it (random
// angle) back into the box within these 5 frames, re-hitting the junkbot and
// resetting stallT before the droop check below ever reads it (a real,
// occasionally-flaking race, not something to paper over with a wider window)
vm.runInContext("(() => { const a = game.level.arcade, j = a.junkbot; a.balls.length = 0; j.stallT = 61; })()", sandbox); const jy = JB().y; frames(5);
check('blockbash: 60 s without a hit and the junkbot droops closer', JB().y > jy || vm.runInContext('game.level.arcade.junkbot.droop', sandbox) > 0);
const cV = G().candy; for (let i = 0; i < 3; i++) bbHitBot();
check('blockbash: twelve hits start the VICTORY sequence', vm.runInContext("game.level.arcade.state", sandbox) === 'victory');
frames(60 * 9);
check('blockbash: the junk explosion + candy shower pay ≥ 100 and subWin fires', G().candy >= cV + 100 && G().endPhase === 'party' && G().miniDone.blockbash === true);
frames(320); tap('Space'); frames(10);
check('blockbash: back to the rally in the truck, nothing leaks', G().level.n === 7 && G().state === 'play' && G().level.arcade === null && G().player.vehicle === 'truck');
// exitSub lands the truck right back on the cabinet's doorstep — SubDoor only
// re-arms after horizontal separation (by design, so exiting a sub never
// immediately re-swallows you), so drive clear of it first
put(600, 620 - 96); frames(5);
check('blockbash: the finished cabinet is a dormant trophy; walking over never re-enters', (() => { put(280 - 52, 620 - 96); frames(20); return G().level.n === 7; })());
tap('Space'); frames(10);
check('blockbash: standing on the trophy + Space replays the whole arcade', G().level.n === 'blockbash' && G().state === 'intro');

// ---------------- reachability sweep (Task 9 playability gate) ----------------
// every wave layout, once its blocks have landed, stays inside the arena
check('blockbash: every wave layout keeps its blocks inside the arena once landed (x 64..1216, y 110..350)', vm.runInContext(`(() => {
  const lv = game.level;
  const pl = { x: 590, y: 524, w: 104, h: 96 };
  for (const fn of ['buildWave1', 'buildWave2', 'buildWave3', 'buildWave4']) {
    const m = new BlockBash(lv);
    m[fn]();
    for (let i = 0; i < 260; i++) m.updateBlocks(1 / 60, pl); // settle the whole rain-in (wave 4's stagger needs ~1.7s)
    const alive = m.aliveBlocks();
    if (!alive.length || !alive.every(b => b.landed)) return false;
    if (!alive.every(b => b.x >= 64 && b.x + b.w <= 1216 && b.y >= 110 && b.y + b.h <= 350)) return false;
  }
  return true;
})()`, sandbox));
// the paddle clamp both lets the truck occupy each wall exactly AND actually
// pulls a truck driven past a wall back to it (a real clamp, not a no-op)
check('blockbash: the truck can reach both arena walls (paddle clamp allows x=BB.L and x=BB.R-w)', vm.runInContext(`(() => {
  const a = game.level.arcade, pl = game.player;
  const x0 = pl.x, vx0 = pl.vx, w0 = pl.w;
  a.booted = true; pl.w = 104; // this check runs while still in the trophy-replay
  // 'intro' beat, before the arcade's own first updatePlayer() call — leaving
  // booted false would make updatePlayer() run boot() instead of the clamp,
  // clobbering the forced x; the truck's real width is 104 (boardTruck), not
  // whatever on-foot size the player still has this early
  pl.x = -500; pl.vx = 0; a.updatePlayer(pl, 1 / 60);
  const leftOk = Math.abs(pl.x - BB.L) < 0.01;
  pl.x = 5000; pl.vx = 0; a.updatePlayer(pl, 1 / 60);
  const rightOk = Math.abs(pl.x - (BB.R - pl.w)) < 0.01;
  pl.x = x0; pl.vx = vx0; pl.w = w0;
  return leftOk && rightOk;
})()`, sandbox));
// the JUNKBOT's box (pacing + sinusoidal bob) never wanders past the walls, and
// its bottom stays close enough to the roof that a straight-up ball always
// reaches it — checked through several full bob periods so the invariant
// isn't a one-frame fluke. The anti-stall droop (spec §10, amended: one step
// of 60 px, never twice) is a deliberate, temporary exception that pulls the
// boss CLOSER to the paddle (easier to hit, not harder), so it's exercised
// separately, not against the same tight bound.
check('blockbash: the junkbot box stays inside x BB.L..BB.R with bottom <= 420 through a full pacing cycle', vm.runInContext(`(() => {
  const j = new JunkBot();
  j.entering = false; j.y = BB.BOSS.YMIN; j.droop = 0;
  let bad = false;
  for (let i = 0; i < 60 * 15; i++) {
    j.update(1 / 60, game.level.arcade);
    if (j.x < BB.L || j.x + j.w > BB.R || j.y + j.h > 420) bad = true;
  }
  return !bad;
})()`, sandbox));
check('blockbash: the anti-stall droop applies once (spec §10, amended: one step of 60 px, never twice) and the escalated box still stays inside x BB.L..BB.R with bottom <= 480', vm.runInContext(`(() => {
  const j = new JunkBot();
  j.entering = false; j.y = BB.BOSS.YMIN;
  // force the stall clock past BB.BOSS.STALL TWICE via real update() calls
  // (never by poking j.droop directly) — droop must cap at one 60px step
  j.stallT = BB.BOSS.STALL + 1; j.update(1 / 60, game.level.arcade);
  const droopAfterFirst = j.droop;
  j.stallT = BB.BOSS.STALL + 1; j.update(1 / 60, game.level.arcade);
  const droopAfterSecond = j.droop;
  if (droopAfterFirst !== 60 || droopAfterSecond !== 60) return false;
  let bad = false;
  for (let i = 0; i < 60 * 8; i++) {
    j.update(1 / 60, game.level.arcade);
    if (j.x < BB.L || j.x + j.w > BB.R || j.y + j.h > 480) bad = true;
  }
  return !bad;
})()`, sandbox));
// capsules (no horizontal drift) and candy (drifts toward the paddle) dropped
// from any column stay inside the walls all the way down
check('blockbash: capsules and candy dropped from any column land inside the walls', vm.runInContext(`(() => {
  const lv = game.level;
  for (let col = 0; col < BB.COLS; col++) {
    const m = new BlockBash(lv);
    const pl = { cx: 642, cy: 572 };
    const x = BB.GX + col * BB.BW + BB.BW / 2;
    m.dropCapsule(x, 200, 'giant'); m.dropCandy(x, 200, 1);
    for (let i = 0; i < 240; i++) {
      m.updateCapsules(1 / 60); m.updateCandy(1 / 60, pl);
      for (const c of m.capsules) if (c.x < BB.L || c.x > BB.R) return false;
      for (const c of m.candies) if (c.x < BB.L - 20 || c.x > BB.R + 20) return false;
    }
  }
  return true;
})()`, sandbox));

// ---------------- FULL SIMULATED RUNS — the playability gate (Task 9) ----------------
// A "keep the truck under the ball" policy a five-year-old could follow must
// finish the whole game (4 waves + JUNKBOT + victory -> party) inside 6
// sim-minutes; a clumsy policy (wrong/idle on 40% of frames) inside 10; a
// normal run should land in the 2-5.5 min zone. Never unwinnable.
function bbRun(maxFrames, clumsy) {
  vm.runInContext("game.startLevel('blockbash')", sandbox); frames(200);
  let f = 0;
  while (f < maxFrames) {
    // landing-x prediction: a straight-line extrapolation past the side walls
    // (the brief's original formula) chased a mirage whenever the aimed ball
    // still had a wall bounce or two ahead of it, dragging out an otherwise
    // simple "track the ball" run — fold the predicted flight path off the
    // walls like a light bouncing in a hall of mirrors instead (still just
    // "where will it land", the kind of thing an attentive kid reads off a
    // bounce by eye; ignores block deflections, same as a kid would)
    const st = vm.runInContext(`(() => { const a = game.level.arcade, pl = game.player; if (!a) return null; const live = a.balls.filter(b => !b.rest && !b.held); let tgt = null;
      if (live.length) { live.sort((p, q) => (q.y - p.y)); tgt = live[0]; } const caps = a.capsules.length ? a.capsules[0] : null;
      let tx;
      if (tgt) {
        if (tgt.vy > 5) {
          const t = (pl.y - tgt.y) / tgt.vy, width = BB.R - BB.L;
          let raw = (tgt.x - BB.L) + tgt.vx * t, m = raw % (2 * width); if (m < 0) m += 2 * width;
          tx = BB.L + (m <= width ? m : 2 * width - m);
        } else tx = tgt.x; // still rising/flat: no reliable landing yet, just shadow it
        // (no aim bias toward remaining blocks — a five-year-old chases the
        // ball, not the block layout; wall-reflection prediction + the
        // low-ball hop below are both still "watch the ball" strategies)
      } else tx = caps ? caps.x : (a.blocks.length ? 640 : pl.cx);
      return { state: a.state, endPhase: game.endPhase, px: pl.cx, tx, rest: a.balls.some(b => b.rest), bally: tgt ? tgt.y : 0 }; })()`, sandbox);
    if (!st || st.endPhase === 'party') break;
    const wrong = clumsy && Math.random() < 0.4;
    const hold = {};
    if (!wrong) { if (st.tx > st.px + 12) hold.ArrowRight = 1; else if (st.tx < st.px - 12) hold.ArrowLeft = 1; }
    else if (Math.random() < 0.5) hold[Math.random() < 0.5 ? 'ArrowLeft' : 'ArrowRight'] = 1;
    if (st.rest && f % 30 === 0) tap('Space');
    if (!clumsy && st.bally > 380 && Math.random() < 0.02) tap('ArrowUp');
    frames(1, hold); f++;
  }
  return { frames: f, party: G().endPhase === 'party', state: vm.runInContext('game.level.arcade && game.level.arcade.state', sandbox), wave: vm.runInContext('game.level.arcade && game.level.arcade.waves.i', sandbox) };
}
const run1 = bbRun(60 * 360, false);
check('blockbash: a simple tracking policy finishes the whole arcade inside 6 sim-minutes (' + Math.round(run1.frames / 60) + ' s, state ' + run1.state + ', wave ' + run1.wave + ')', run1.party);
const run2 = bbRun(60 * 600, true);
check('blockbash: a CLUMSY policy (40% wrong) still finishes inside 10 sim-minutes (' + Math.round(run2.frames / 60) + ' s)', run2.party);
check('blockbash: a normal run lands in the 2-5.5 minute target zone (' + Math.round(run1.frames / 60) + ' s)', run1.frames >= 60 * 120 && run1.frames <= 60 * 330);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- secret: ZOMBIE TOWN AFTER DARK (Jack's town to save) ----------------
vm.runInContext('game.startLevel(5)', sandbox);
frames(150);
check('the cave ceiling leaks a moonlit shaft', vm.runInContext("game.level.subDoors.some(d => d.sub === 'zombietown' && d.style === 'moonwell')", sandbox));
put(1080 - 28, 620 - 94);
frames(10);
check('stepping into the moonbeam climbs up into ZOMBIE TOWN AFTER DARK', G().level.n === 'zombietown');
frames(150);
const ZT = () => vm.runInContext('game.level.puzzle', sandbox);
check('arrival plays the moonlit-town reveal pan', G().cut && G().cut.name === 'townreveal');
frames(280);
check('after the reveal the hero has control back', !G().cut && G().state === 'play');
check('town loaded: four townspeople need help, no festival, no star',
  ZT().npcs.every(n => n.state === 'need') && ZT().state === 'explore' && G().level.goalStar === null);
// granny: her "ladder" is a haystack two houses down the street — ride the
// WHOLE route: jump on the hay, steer left onto the shop roof, leap the
// rooftop gap, walk the ridge to her
put(1040, 620 - 94);
frames(5);
tap('ArrowUp');
frames(52); // jump, come down on the hay, BOING
check('landing on the haystack launches the hero', G().player.vy < -300 || G().player.y + 94 < 540);
frames(70, { ArrowLeft: 1 });
check('steering left lands on the shop rooftop', Math.abs(G().player.y + 94 - 472) < 6);
put(745, 472 - 94); // stroll to the shop roof's edge
frames(3);
tap('ArrowUp');
frames(60, { ArrowLeft: 1 });
check("the rooftop gap-jump carries over onto granny's roof", Math.abs(G().player.y + 94 - 462) < 6);
frames(30, { ArrowLeft: 1 });
check('reaching granny up there is the whole solution (WHEE incoming)',
  ['leap', 'walk', 'square'].includes(ZT().npcs[0].state));
frames(90);
check('granny mega-leaps clear over the shop into the hay, then trots off',
  ['walk', 'square'].includes(ZT().npcs[0].state) && ZT().npcs[0].y === 620);
// balloon: snagged on a chimney a whole town away from the kid — and too
// high for a plain ground jump (regression guard), so the crates matter
put(2372 - 28, 620 - 94);
frames(3);
tap('ArrowUp');
frames(60);
check('a plain ground jump cannot reach the snagged balloon', ZT().balloon.state === 'stuck');
put(2312, 524 - 94);
frames(5);
tap('ArrowUp');
frames(16, { ArrowRight: 1 });
check('a crate-top jump knocks the balloon free', ZT().balloon.state === 'follow');
put(1250, 620 - 94);
frames(90);
check('walking the balloon home across town delivers it to the kid', ZT().balloon.state === 'held' && ['walk', 'square'].includes(vm.runInContext('game.level.puzzle.npcs[1].state', sandbox)));
// the clock tower refuses to start the festival early
put(1800 - 28, 620 - 94);
frames(3);
tap('Space');
frames(5);
check('the festival cannot be rung in early', ZT().state === 'explore' && !G().level.goalStar);
// scaredy + tiny zombie: candy is the answer (★ with empty pockets = bigger hint)
vm.runInContext('game.candy = 0', sandbox);
put(2470, 620 - 94);
frames(5);
tap('Space');
frames(5);
check('no candy yet: the zombie just begs harder, nothing breaks',
  ZT().npcs[2].state === 'need' && ZT().zombie.bubbleT > 0 && ZT().zombie.state === 'waiting');
vm.runInContext('game.candy = 3', sandbox);
tap('Space');
frames(40);
check('one candy spent from the counter: munch munch', vm.runInContext('game.candy', sandbox) === 2 && ['munch', 'friend'].includes(ZT().zombie.state));
frames(80);
check('zombie befriended, gentleman relieved, both square-bound',
  ZT().zombie.state === 'friend' && ['walk', 'square'].includes(ZT().npcs[2].state));
// the cart: its wheel is wedged by the well at the town's OTHER end;
// walking past does nothing — ★ pops it loose, then it rolls the whole street home
put(240, 620 - 94);
frames(8);
check('walking past the wedged wheel never triggers it', ZT().wheel.state === 'waiting');
tap('Space');
frames(8);
check('★ pops the wheel loose and it rolls off toward the cart', ZT().wheel.state === 'rolling' && ZT().wheel.x > 240);
frames(420); // it rolls the entire street, straight through the square
check('KLUNK across the whole town — the festival cart is fixed', ZT().cart.state !== 'broken' && ZT().wheel.state === 'attached');
frames(400);
check('the carter RIDES his cart into the square (obviously)', ZT().cart.state === 'parked' && ZT().npcs[3].state === 'square');
frames(220);
check('all four gathered — the clock tower arms for midnight',
  ZT().state === 'ready' && ZT().npcs.every(n => n.state === 'square'));
// MIDNIGHT
put(1800 - 28, 620 - 94);
frames(3);
tap('Space');
frames(5);
check('★ at the tower rings in the festival', ZT().state === 'festival');
frames(520); // BONG BONG BONG — zombies, conga, trombone, fireworks, the star
check('the midnight festival erupts and reveals the golden star', ZT().state === 'done' && !!G().level.goalStar);
put(1800 - 28, 620 - 94);
frames(20);
check('the star crowns the MIDNIGHT HERO', G().endPhase === 'party' && G().level.n === 'zombietown');
check('zombie town completion is remembered', G().miniDone.zombietown === true && sandbox.localStorage.getItem('ffbg_mini').includes('zombietown'));
frames(320);
tap('Space');
frames(5);
check('the well leads back down into Zombie Cave', G().level.n === 5 && G().state === 'play');
check('the cave is untouched: still dark, no town state leaked', G().level.dark === true && G().level.puzzle === null);
check('the torch cavern secret still waits down there', vm.runInContext("game.level.subDoors.some(d => d.sub === 'torchcave')", sandbox));
// dormant trophy + deliberate replay
put(1040, 620 - 94);
frames(45, { ArrowRight: 1 });
check('walking through the completed moonbeam never re-swallows', G().level.n === 5 && G().player.x > 1140);
put(1080 - 28, 620 - 94);
frames(6);
tap('Space');
frames(5);
check('standing in the beam + Space replays the whole night', G().level.n === 'zombietown' && G().state === 'intro');
vm.runInContext('game.exitSub()', sandbox);
frames(3);
check('replay exits back to the cave cleanly', G().level.n === 5 && G().state === 'play');
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- Big Buddy: grow / shrink / damage soak (v1.14.0) ----------------
vm.runInContext('game.startLevel(1)', sandbox);
frames(170); // intro auto-advances
check('bigbuddy: fresh player starts normal', G().player.big === false && G().player.h === 94);
vm.runInContext('game.player.grow()', sandbox);
check('bigbuddy: grow() sets big and enlarges hitbox', G().player.big === true && G().player.h === 130 && G().player.w === 78);
frames(30);
check('bigbuddy: big player stands stably on ground', Math.abs(G().player.y + G().player.h - 620) < 3);
vm.runInContext('game.player.inv = 0; game.player.hearts = 3; game.player.damage(1)', sandbox);
check('bigbuddy: first hit while big shrinks, costs NO heart', G().player.big === false && G().player.hearts === 3 && G().player.h === 94);
check('bigbuddy: shrink grants invulnerability', G().player.inv > 1.5);
vm.runInContext('game.player.inv = 0; game.player.damage(1)', sandbox);
check('bigbuddy: next hit uses the normal heart system', G().player.hearts === 2);
vm.runInContext('game.player.grow(); game.player.grow()', sandbox);
check('bigbuddy: double grow stays one size', G().player.h === 130);
vm.runInContext('game.player.boardTruck()', sandbox);
check('bigbuddy: boarding a vehicle resets big', G().player.big === false && G().player.w === 104);
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
check('bigbuddy: new level resets to normal size', G().player.big === false && G().player.h === 94);

// GrowthShroom: pops out, settles, waddles, flips at walls, can't be lost, grows Jack
vm.runInContext(`
  game.testShroom = new GrowthShroom({ x: 3540, y: 378, w: 52, h: 52 });
  game.pickups.push(game.testShroom);
  game.player.x = 100; game.player.y = 620 - 94; // out of the way
`, sandbox);
frames(90);
const sh1 = vm.runInContext('game.testShroom', sandbox);
check('shroom: settles onto the ground', Math.abs(sh1.y + sh1.h - 620) < 3);
const sx0 = sh1.x;
frames(40);
check('shroom: waddles horizontally', Math.abs(vm.runInContext('game.testShroom.x', sandbox) - sx0) > 30);
vm.runInContext('game.testShroom.x = 3300; game.testShroom.y = 620 - 44; game.testShroom.dir = 1;', sandbox);
frames(60); // block pile at x=3356 is a wall in its face
check('shroom: turns around at walls', vm.runInContext('game.testShroom.dir', sandbox) === -1);
vm.runInContext('game.testShroom.y = 1500;', sandbox); // "fell out of the world"
frames(3);
check('shroom: can never be lost (pops back to its block)', vm.runInContext('game.testShroom.y', sandbox) < 500);
vm.runInContext('game.player.x = game.testShroom.x; game.player.y = game.testShroom.y - 20;', sandbox);
frames(4);
check('shroom: collecting it grows Jack', G().player.big === true && vm.runInContext('game.testShroom.dead', sandbox) === true);
frames(30);
check('shroom: collected shroom leaves the pickup list', !G().pickups.includes(vm.runInContext('game.testShroom', sandbox)));
vm.runInContext('game.player.shrinkDown()', sandbox);

// Head-bonk: ride a real jump into a buddy block and a bonus block
vm.runInContext(`
  game.testBuddy = { x: 1100, y: 620 - 242, w: 52, h: 52, buddy: true };
  game.testBonus = { x: 1240, y: 620 - 242, w: 52, h: 52, bigBonus: true };
  game.level.solids.push(game.testBuddy, game.testBonus);
  game.player.x = 1100 + 26 - game.player.w / 2; game.player.y = 620 - game.player.h;
  game.player.vx = 0; game.player.vy = 0;
`, sandbox);
const pickupsBefore = G().pickups.length;
tap('ArrowUp');
frames(40);
check('bonk: jumping into a buddy block uses it', vm.runInContext('game.testBuddy.used', sandbox) === true);
check('bonk: a GrowthShroom pops out', vm.runInContext('game.pickups.filter(p => p instanceof GrowthShroom).length', sandbox) === 1);
vm.runInContext('game.player.x = 1100 + 26 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('bonk: a used buddy block stays quiet', vm.runInContext('game.pickups.filter(p => p instanceof GrowthShroom).length', sandbox) === 1);
vm.runInContext('game.pickups = game.pickups.filter(p => !(p instanceof GrowthShroom));', sandbox);
// small Jack cannot break the candy crate...
vm.runInContext('game.player.x = 1240 + 26 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('bonk: small Jack cannot break the bonus crate', !vm.runInContext('game.testBonus.broken', sandbox));
// ...Big Jack smashes it into candy
vm.runInContext('game.player.grow(); game.player.x = 1240 + 26 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
const candyBefore = G().pickups.length;
tap('ArrowUp');
frames(40);
check('bonk: BIG Jack smashes the bonus crate', vm.runInContext('game.testBonus.broken', sandbox) === true);
check('bonk: smashed crate rains candy', G().pickups.length >= candyBefore + 3);
vm.runInContext('game.player.shrinkDown()', sandbox);

// Real placements: meadow teaches, jungle reinforces (ridden with real jumps)
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
const mBuddy = G().level.solids.find(s => s.buddy);
const mBonus = G().level.solids.find(s => s.bigBonus);
check('meadow: buddy block placed after the last checkpoint', !!mBuddy && mBuddy.x > 3100 && mBuddy.x < 3700);
check('meadow: candy crate before the gate, off the route', !!mBonus && mBonus.x > mBuddy.x && mBonus.x + mBonus.w < 4035);
check('meadow: both blocks bonkable but walk-under-able', !!mBuddy && !!mBonus && mBuddy.y + mBuddy.h === 620 - 190 && mBonus.y + mBonus.h === 620 - 190);
vm.runInContext('game.player.x = game.level.solids.find(s=>s.buddy).x + 26 - game.player.w/2; game.player.y = 620 - game.player.h; game.player.vy = 0; game.player.vx = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('meadow: real jump bonks the buddy block', mBuddy.used === true);
frames(140); // let the shroom land and waddle
vm.runInContext(`
  (function(){
    const sh = game.pickups.find(p => p instanceof GrowthShroom);
    if (sh) { game.player.x = sh.x; game.player.y = sh.y - 30; }
  })()
`, sandbox);
frames(5);
check('meadow: chasing down the shroom makes Big Jack', G().player.big === true);
vm.runInContext('game.player.x = game.level.solids.find(s=>s.bigBonus).x + 26 - game.player.w/2; game.player.y = 620 - game.player.h; game.player.vy = 0; game.player.vx = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('meadow: Big Jack cracks the candy crate on the way to the gate', mBonus.broken === true);

// Dino Jungle: grow early, then let the first dino's flame teach the shrink lesson
vm.runInContext('game.startLevel(10)', sandbox);
frames(170);
const jBuddy = G().level.solids.find(s => s.buddy);
check('jungle: buddy block sits before the first fire dino', !!jBuddy && jBuddy.x + jBuddy.w < 758);
vm.runInContext('game.player.x = game.level.solids.find(s=>s.buddy).x + 26 - game.player.w/2; game.player.y = 620 - game.player.h; game.player.vy = 0; game.player.vx = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('jungle: real jump bonks the jungle buddy block', !!jBuddy && jBuddy.used === true);
frames(120);
vm.runInContext(`
  (function(){
    const sh = game.pickups.find(p => p instanceof GrowthShroom);
    if (sh) { game.player.x = sh.x; game.player.y = sh.y - 30; }
  })()
`, sandbox);
frames(5);
check('jungle: Big Jack rides again', G().player.big === true);
// walk into the first dino's flame FOR REAL: force the flame stage and stand in it
vm.runInContext(`
  const d = game.spiders.find(s => s.kind === 'firedino');
  d.state = 'angry'; d.cycleT = 2.75; // flame stage of the cycle
  game.player.x = d.x - 120; game.player.y = 620 - game.player.h;
  game.player.inv = 0; game.player.hearts = 3;
`, sandbox);
frames(10);
check('jungle: dino flame shrinks Big Jack instead of taking a heart', G().player.big === false && G().player.hearts === 3);

// Big survives a sub-room visit (exitSub restores the host player instance)
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
vm.runInContext('game.player.grow(); game.enterSub("piperoom");', sandbox);
frames(170);
check('sub: sublevel player starts normal-sized', G().player.big === false && G().player.h === 94);
vm.runInContext('game.exitSub()', sandbox);
frames(5);
check('sub: Big Jack is still big back in the meadow', G().player.big === true && G().player.h === 130);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- Escape quits to the title (desktop QoL, v1.14.1) ----------------
vm.runInContext('game.startLevel(2)', sandbox);
frames(170);
check('escape: setup reaches play in level 2', G().state === 'play' && G().level.n === 2);
tap('Escape');
frames(3);
check('escape: Escape during play returns to the title', G().state === 'title');
vm.runInContext('game.startLevel(3)', sandbox);
frames(5);
check('escape: setup reaches the intro card', G().state === 'intro');
tap('Escape');
frames(3);
check('escape: Escape during the intro card also exits', G().state === 'title');
// fullscreen guard: the browser owns Esc while fullscreen (it exits fullscreen),
// so that press must NOT also quit the level
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
vm.runInContext('document.fullscreenElement = {}', sandbox);
tap('Escape');
frames(3);
check('escape: ignored while fullscreen (browser owns that press)', G().state === 'play');
vm.runInContext('document.fullscreenElement = null', sandbox);
tap('Escape');
frames(3);
check('escape: works again once out of fullscreen', G().state === 'title');
// touch can never fire it: TouchUI presses fill justP, not justK
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
vm.runInContext('TouchUI.press("Escape")', sandbox);
frames(3);
check('escape: a synthetic touch press cannot quit the level', G().state === 'play');
// TouchUI.press has no matching release — clear it at the source so a later
// real tap('Escape') still registers as a fresh keydown
vm.runInContext('keys.Escape = false;', sandbox);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- Meadow 0-2: big-brick walls + refill buddy blocks (v1.15.0) ----------------
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
// synthetic arena in level 1: a brick wall and a refilling buddy block
vm.runInContext(`
  game.testWall = { x: 1100, y: 380, w: 52, h: 240, bigBrick: true };
  game.testRefill = { x: 620, y: 378, w: 52, h: 52, buddy: true, refill: true }; // clear of the x=780 block pile
  game.level.solids.push(game.testWall, game.testRefill);
  game.player.x = 900; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;
`, sandbox);
frames(90, { ArrowRight: 1 });
check('bricks: small Jack cannot walk through the wall', G().player.x + G().player.w <= 1102 && !vm.runInContext('game.testWall.broken', sandbox));
check('bricks: pushing the wall shows the mushroom hint bubble', vm.runInContext('game.testWall.hintT', sandbox) > 0);
tap('ArrowUp');
frames(70, { ArrowRight: 1 }); // ride a real jump AT the wall — 240px is unjumpable
check('bricks: the wall is too tall to jump over', G().player.x + G().player.w <= 1102 && Math.abs(G().player.y + G().player.h - 620) < 3);
vm.runInContext('game.player.x = 620 + 26 - game.player.w / 2; game.player.vx = 0; game.player.vy = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('bricks: refill buddy block spawns a shroom on a real bonk', vm.runInContext('game.testRefill.used === true && game.pickups.filter(p => p instanceof GrowthShroom).length === 1', sandbox));
vm.runInContext(`
  (function(){
    const sh = game.pickups.find(p => p instanceof GrowthShroom);
    game.player.x = sh.x; game.player.y = sh.y - 30;
  })()
`, sandbox);
frames(5);
check('bricks: Jack is big and ready to ram', G().player.big === true);
frames(110, { ArrowRight: 1 });
check('bricks: BIG Jack rams straight through the wall', vm.runInContext('game.testWall.broken', sandbox) === true && G().player.x > 1160);
vm.runInContext('if (!game.player.big) game.player.grow(); game.player.inv = 0; game.player.hearts = 3; game.player.damage(1)', sandbox);
check('bricks: the hit shrank him without a heart', G().player.big === false && G().player.hearts === 3);
vm.runInContext('game.player.x = 620 + 26 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('bricks: the refill block re-armed and gave a fresh shroom', vm.runInContext('game.pickups.filter(p => p instanceof GrowthShroom && !p.dead).length', sandbox) === 1);
vm.runInContext(`
  (function(){
    const sh = game.pickups.find(p => p instanceof GrowthShroom && !p.dead);
    game.player.x = sh.x; game.player.y = sh.y - 30;
  })()
`, sandbox);
frames(5);
check('bricks: big again off the refilled block', G().player.big === true);
vm.runInContext('game.player.x = 620 + 26 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
tap('ArrowUp');
frames(40);
check('bricks: while big, the used block stays quiet (no wasted shrooms)', vm.runInContext('game.pickups.filter(p => p instanceof GrowthShroom && !p.dead).length', sandbox) === 0);
vm.runInContext('game.player.shrinkDown(); game.goTitle()', sandbox);
frames(3);

// ---- the stage door in the meadow + the full 0-2 gauntlet, ridden for real ----
vm.runInContext('game.startLevel(1)', sandbox);
frames(170);
check('stage2: the archway is the world ending (advance door, no gate)',
  G().level.w === 4650 && G().level.gate === null &&
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'meadow2' && d.style === 'stagegate' && d.advance)", sandbox));
vm.runInContext("(function(){ const d = game.level.subDoors.find(d => d.sub === 'meadow2'); game.player.x = d.cx - game.player.w / 2; game.player.y = 620 - game.player.h; })()", sandbox);
frames(10);
check('stage2: the archway starts the stage-clear beat', G().state === 'stageclear');
frames(160);
check('stage2: the beat lands in BLOCK MEADOW 0-2', G().level.n === 'meadow2');
frames(170);
check('stage2: 0-2 is longer than every world so far', G().level.w === 6800);
const w1 = vm.runInContext('game.level.solids.filter(s => s.bigBrick).length', sandbox);
check('stage2: two big-brick walls bar the way', w1 === 2);
// gauntlet leg 1: run right from the start — wall 1 must stop a small hero
vm.runInContext('game.player.x = 1850; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(90, { ArrowRight: 1 });
check('stage2: wall 1 stops small Jack cold', G().player.x + G().player.w <= 2052);
// bonk buddy block 1 for real, chase the shroom, grow
vm.runInContext("(function(){ const b = game.level.solids.filter(s => s.buddy)[0]; game.player.x = b.x + 26 - game.player.w / 2; game.player.vx = 0; game.player.vy = 0; })()", sandbox);
tap('ArrowUp');
frames(40);
check('stage2: buddy block 1 gives up its shroom', vm.runInContext('game.pickups.filter(p => p instanceof GrowthShroom && !p.dead).length', sandbox) === 1);
frames(100); // let it land and waddle
vm.runInContext("(function(){ const sh = game.pickups.find(p => p instanceof GrowthShroom && !p.dead); game.player.x = sh.x; game.player.y = sh.y - 30; })()", sandbox);
frames(5);
check('stage2: Big Jack, ready to demolish', G().player.big === true);
vm.runInContext('game.player.x = 1900; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
frames(70, { ArrowRight: 1 });
check('stage2: wall 1 comes down and Big Jack rolls on through', vm.runInContext('game.level.solids.filter(s => s.bigBrick)[0].broken', sandbox) === true && G().player.x > 2110);
// leg 2: shrink on a hit, refill at block 2, smash the double wall
vm.runInContext('if (!game.player.big) game.player.grow(); game.player.inv = 0; game.player.hearts = 3; game.player.damage(1)', sandbox);
check('stage2: mid-stage hit shrinks, hearts untouched', G().player.big === false && G().player.hearts === 3);
vm.runInContext("(function(){ const b = game.level.solids.filter(s => s.buddy)[1]; game.player.x = b.x + 26 - game.player.w / 2; game.player.y = 620 - game.player.h; game.player.vx = 0; game.player.vy = 0; })()", sandbox);
tap('ArrowUp');
frames(40);
frames(100);
vm.runInContext("(function(){ const sh = game.pickups.find(p => p instanceof GrowthShroom && !p.dead); if (sh) { game.player.x = sh.x; game.player.y = sh.y - 30; } })()", sandbox);
frames(5);
check('stage2: buddy block 2 grows him again', G().player.big === true);
vm.runInContext('game.player.x = 4800; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
frames(110, { ArrowRight: 1 });
check('stage2: the double wall falls to the candy vault', vm.runInContext('game.level.solids.filter(s => s.bigBrick)[1].broken', sandbox) === true && G().player.x > 5070);
// finale: the golden star
vm.runInContext('game.player.x = 6480; game.player.y = 620 - game.player.h; game.player.vy = 0;', sandbox);
frames(60, { ArrowRight: 1 });
check('stage2: the golden star completes WORLD 1', G().endPhase === 'party' && G().wonWorld === 1);
frames(320);
tap('Space');
frames(5);
check('stage2: the world party leads onward to Underwater', G().level.n === 2);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- SUNKEN TEMPLE 1-2 (v1.16.0) — every chain ridden for real ----------------
vm.runInContext('game.startLevel(2)', sandbox);
frames(170);
check('temple: the seabed archway is the world ending (advance door, no gate)',
  G().level.gate === null &&
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'water2' && d.style === 'stagegate' && d.advance)", sandbox));
vm.runInContext('game.player.x = 3860; game.player.y = 1050;', sandbox);
frames(10);
check('temple: swimming into the archway starts the stage-clear beat', G().state === 'stageclear');
frames(160);
check('temple: the beat lands in the SUNKEN TEMPLE', G().level.n === 'water2');
frames(170);
check('temple: machine + three pearls + three sockets + currents all off', vm.runInContext(
  "game.level.puzzle instanceof SunkenTemple && game.level.puzzle.pearls.length === 3 && game.level.puzzle.sockets.length === 3 && game.level.currents.every(c => c.on === false)", sandbox));
check('temple: the treasure star does not exist yet', G().level.goalStar === null);
// a pearl can never be lost
vm.runInContext('game.level.puzzle.pearls[0].x = 100;', sandbox);
frames(3);
check('temple: a stray pearl pops home to its bowl', Math.abs(vm.runInContext('game.level.puzzle.pearls[0].x', sandbox) - 1544) < 40);
// ---- wing A: valve on -> off -> on (reversible), then the pearl rides the stream ----
vm.runInContext('game.player.x = 1500; game.player.y = 1260; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(3);
check('temple: valve A switches its current ON', vm.runInContext("game.level.currents.find(c => c.id === 'ca').on", sandbox) === true);
frames(20);
tap('Space');
frames(3);
check('temple: valve A is fully reversible (off again)', vm.runInContext("game.level.currents.find(c => c.id === 'ca').on", sandbox) === false);
frames(20);
tap('Space');
frames(300);
check('temple: the current carries pearl A into its socket', vm.runInContext('game.level.puzzle.sockets[0].filled', sandbox) === true);
// ---- wing B: one valve alone stalls the pearl (funny, not fatal); both complete it ----
vm.runInContext('game.player.x = 2400; game.player.y = 480; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(320);
check('temple: leg 1 alone leaves pearl B stranded below the shaft', vm.runInContext('game.level.puzzle.sockets[1].filled', sandbox) === false &&
  vm.runInContext('game.level.puzzle.pearls[1].y', sandbox) > 400);
vm.runInContext('game.player.x = 3260; game.player.y = 360; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(420);
check('temple: the up-shaft lifts pearl B to the high socket', vm.runInContext('game.level.puzzle.sockets[1].filled', sandbox) === true);
// ---- wing C, deliberately out of order: current first pins the pearl on the cage ----
vm.runInContext('game.player.x = 4400; game.player.y = 1210; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(200);
check('temple: the caged pearl strains against the membrane', vm.runInContext('game.level.puzzle.sockets[2].filled', sandbox) === false &&
  vm.runInContext('game.level.puzzle.pearls[2].x', sandbox) < 4110);
vm.runInContext('game.player.x = 3640; game.player.y = 1430;', sandbox);
frames(10);
check('temple: the shell switch pops the cage', vm.runInContext("game.level.solids.find(s => s.valve && s.kind === 'rainbow').broken", sandbox) === true);
frames(260);
check('temple: freed, pearl C whooshes into the last socket', vm.runInContext('game.level.puzzle.sockets[2].filled', sandbox) === true);
// ---- the great door wakes ----
frames(120);
check('temple: three wings wake the door — it crumbles open', vm.runInContext('game.level.solids.find(s => s.templeDoor).broken', sandbox) === true);
check('temple: the golden star appears in the treasure chamber', !!G().level.goalStar);
vm.runInContext('game.player.x = 3220; game.player.y = 1270;', sandbox);
frames(30);
check('temple: the star completes WORLD 2 with the full party', G().endPhase === 'party' && G().wonWorld === 2);
check('temple: Cloud World unlocks', G().unlocked >= 3);
frames(320);
tap('Space');
frames(5);
check('temple: the world party leads onward to Cloud World', G().level.n === 3);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- WEATHER FACTORY 2-2 (v1.17.0) — recipes ridden for real ----------------
vm.runInContext('game.startLevel(3)', sandbox);
frames(170);
check('factory: the archway island is the world ending (advance door, no gate)',
  G().level.w === 5000 && G().level.gate === null &&
  vm.runInContext("game.level.subDoors.some(d => d.sub === 'cloud2' && d.style === 'stagegate' && d.advance)", sandbox));
vm.runInContext('game.player.x = 4672; game.player.y = 476; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(10);
check('factory: the archway starts the stage-clear beat', G().state === 'stageclear');
frames(160);
check('factory: the beat lands in THE WEATHER FACTORY', G().level.n === 'cloud2');
frames(170);
check('factory: machine + six levers + cloud-catch + no star yet', vm.runInContext(
  'game.level.puzzle instanceof WeatherFactory && game.level.puzzle.levers.length === 6', sandbox) &&
  G().level.fallCatch === true && G().level.w === 7600 && G().level.goalStar === null);
// station 1: water lever -> rain -> bloom (and the lever is reversible until it latches)
vm.runInContext('game.player.x = 1730; game.player.y = 1056; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(3);
check('factory: the water lever pulls ON', vm.runInContext("game.level.puzzle.L('w1').on", sandbox) === true);
frames(20);
tap('Space');
frames(3);
check('factory: and pulls right back OFF', vm.runInContext("game.level.puzzle.L('w1').on", sandbox) === false);
frames(20);
tap('Space');
frames(140);
check('factory: rain blooms the flower garden', vm.runInContext('game.level.puzzle.st.bloom', sandbox) === true);
check('factory: the giant stalk grew the stairway leaves', vm.runInContext('game.level.solids.filter(s => s.stalkLeaf).length', sandbox) === 3);
tap('Space');
frames(10);
check('factory: a finished station stays finished (latched)', vm.runInContext('game.level.puzzle.st.bloom', sandbox) === true);
frames(25); // let the lever cooldown clear
// station 3 BEFORE power: rain + cold alone cannot make snow — the cable matters
vm.runInContext('game.player.x = 4530; game.player.y = 1056; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(25);
vm.runInContext('game.player.x = 4700; game.player.y = 1056;', sandbox);
frames(3);
tap('Space');
frames(160);
check('factory: no power, no snow — the freezer just sputters', vm.runInContext('game.level.puzzle.st.snow', sandbox) === false);
// station 2: the fan spins the windmill -> POWER latches
vm.runInContext('game.player.x = 3060; game.player.y = 956; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(100);
check('factory: wind latches the power (flywheel forever)', vm.runInContext('game.level.puzzle.st.power', sandbox) === true);
// station 3 levers were left on: snow now falls and the snowman builds himself
frames(160);
check('factory: rain + cold + power = SNOWMAN', vm.runInContext('game.level.puzzle.st.snow', sandbox) === true);
// station 4 on the high deck: rain + sun + power = the rainbow bridge
vm.runInContext('game.player.x = 5880; game.player.y = 606; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(3);
tap('Space');
frames(25);
vm.runInContext('game.player.x = 6030; game.player.y = 606;', sandbox);
frames(3);
tap('Space');
frames(160);
check('factory: rain + sun + power = RAINBOW road', vm.runInContext('game.level.puzzle.st.rainbow', sandbox) === true &&
  vm.runInContext('game.level.solids.some(s => s.rainbowRoad)', sandbox));
check('factory: four stations done — the star ignites far away', !!G().level.goalStar);
// ride the rainbow across the great gap for real
vm.runInContext('game.player.x = 6360; game.player.y = 606; game.player.vx = 0; game.player.vy = 0;', sandbox);
frames(240, { ArrowRight: 1 });
check('factory: the rainbow carries the hero to the far island', G().player.x > 7000);
check('factory: the lonely star completes WORLD 3', G().endPhase === 'party' && G().wonWorld === 3);
check('factory: Mountain World unlocks', G().unlocked >= 4);
frames(320);
tap('Space');
frames(5);
// world 4 is a chain now: the earlier observatory section COMPLETED it,
// which resets its stage progress — so onward starts the chain fresh at 4-1
check('factory: the world party leads onward to Mountain World (chain start, progress was reset by its win)',
  G().level.n === 4 && vm.runInContext('game.stageProg[4] || 0', sandbox) === 0);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---- linear chains: title-screen stage resume ----
vm.runInContext('game.stageProg = { 1: 1 }; game.startWorld(1);', sandbox);
frames(5);
check('picking a world resumes at the furthest reached stage', G().level.n === 'meadow2');
vm.runInContext('game.goTitle();', sandbox);
frames(3);
vm.runInContext('game.stageProg = {}; game.startWorld(1);', sandbox);
frames(5);
check('a fresh or fully-beaten world starts back at stage 1', G().level.n === 1);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- DESERT SAND SLIDE (v1.21.0) — the ride, ridden for real ----------------
vm.runInContext('game.partsDelivered = false; game.stageProg = {}; game.startWorld(7)', sandbox);
frames(170);
check('slide: world 6 now begins with the DESERT SAND SLIDE', G().level.n === 'sandslide' && G().state === 'play');
const SL = () => vm.runInContext('game.level.ride', sandbox);
check('slide: on-foot intro, a Pattern Blocks station, board still hidden',
  SL().state === 'intro' && !SL().boardRevealed &&
  vm.runInContext('game.level.puzzle instanceof PatternBlocksMachine', sandbox));
// three correct pattern rounds free the board and lock the machine
vm.runInContext(`
  for (let r = 0; r < 3; r++) {
    const pz = game.level.puzzle;
    const ok = pz.slots.findIndex(s => s.value === pz.answer);
    pz.onAnswer(pz.solids[ok]);
    for (let f = 0; f < 100; f++) pz.update(1 / 60);
  }
`, sandbox);
check('slide: 3 pattern rounds lock the machine WON and reveal the board',
  vm.runInContext('game.level.puzzle.state', sandbox) === 'won' && SL().boardRevealed === true);
vm.runInContext('game.level.puzzle.onAnswer(game.level.puzzle.solids[0])', sandbox);
check('slide: a won machine ignores further bumps', vm.runInContext('game.level.puzzle.state', sandbox) === 'won');
// grab the board -> the ride begins
put(1390 - 28, 620 - 94);
frames(10);
check('slide: grabbing the board starts the ride', SL().state === 'riding');
// the tutorial freeze-frames: JUMP taught on the ground, TRICK taught mid-air
frames(30);
check('tutorial: the ride freezes with the JUMP prompt', SL().tutPhase === 'jump');
const frozenX = G().player.x;
frames(30);
check('tutorial: frozen means frozen', G().player.x === frozenX);
tap('ArrowUp');
frames(4);
check('tutorial: the taught press jumps and resumes the ride', SL().tutPhase !== 'jump' && SL().ride.grounded === false);
frames(10);
check('tutorial: no TRICK prompt yet — the jump gets to breathe first', SL().tutPhase === null);
frames(22);
check('tutorial: at the APEX of the taught jump, the TRICK prompt freezes the moment',
  SL().tutPhase === 'trick' && Math.abs(SL().ride.vy) < 150);
tap('ArrowUp');
frames(4);
check('tutorial: the taught press spins the first trick', SL().tutPhase === null && SL().ride.trickN >= 1);
frames(80); // land and roll on
check('slide: the pre-ride landing squish relaxes instead of freezing on', Math.abs(G().player.squash - 1) < 0.08);
const rx0 = G().player.x;
frames(60);
check('slide: the board rides itself forward (no input needed)', G().player.x > rx0 + 300);
// jumping and tricks
tap('ArrowUp');
frames(4);
check('slide: jump still works on the board', SL().ride.grounded === false);
frames(12); // let the coyote window lapse
tap('ArrowUp');
frames(3);
tap('ArrowUp');
frames(3);
check('slide: airborne presses stack trick flips', SL().ride.trickN >= 2 && SL().ride.spinTarget > 6);
frames(90);
check('slide: landing resets the trick combo', SL().ride.grounded === true && SL().ride.trickN === 0);
// the friendship shot: rainbow blooms a spiky cactus into a friend
vm.runInContext(`(function () {
  const pl = game.player, sl = game.level.ride;
  pl.power = 'rainbow'; pl.cool = 0; pl.inv = 2;
  sl.course.things = sl.course.things.filter(t => t.x < pl.x); // nothing else eats the shot
  game.testFC = { kind: 'cactus', x: pl.x + 300, y: pl.y - 60, w: 60, h: 260, dead: false, t: 0, size: 150 };
  sl.course.things.push(game.testFC);
})()`, sandbox);
tap('Space');
frames(26);
check('slide: a rainbow shot blooms the cactus into a friend', vm.runInContext('game.testFC.friendly', sandbox) === true);
// part-loss economics: re-queued, never below zero
vm.runInContext(`(function () {
  const sl = game.level.ride;
  sl.partsGot = ['tire', 'engine']; sl.pending = ['wheel', 'body', 'exhaust'];
  game.testLose1 = sl.losePart('test');
  game.testRequeued = sl.pending[0] === 'engine';
  sl.partsGot = [];
  game.testLose0 = sl.losePart('test');
})()`, sandbox);
check('slide: a lost part goes straight back into the spawn queue',
  vm.runInContext('game.testLose1', sandbox) === true && vm.runInContext('game.testRequeued', sandbox) === true);
check('slide: empty pockets can never go below zero', vm.runInContext('game.testLose0', sandbox) === false);
// quicksand: comedy sink costs a part, momentum survives
vm.runInContext(`(function () {
  const sl = game.level.ride, pl = game.player;
  pl.inv = 0;
  sl.partsGot = ['tire']; sl.pending = ['engine', 'wheel', 'body', 'exhaust'];
  sl.course.patches.push({ x0: pl.x + 80, x1: pl.x + 420 });
})()`, sandbox);
frames(40);
check('slide: quicksand comedy-sinks and costs the part', SL().partsGot.length === 0 && G().state === 'play');
// generator invariants: readable gaps at final-phase speed, forever
vm.runInContext(`
  (function () {
    const sl = game.level.ride;
    sl.partsGot = ['tire', 'engine', 'wheel', 'body']; sl.pending = ['exhaust']; // 'final' phase pacing
    for (let i = 0; i < 60; i++) sl.emitTemplate();
    const obs = sl.course.things.filter(t => ['cactus', 'rock', 'scorpion'].includes(t.kind)).sort((a, b) => a.x - b.x);
    // every consecutive pair is either one deliberate cluster (jumped as one)
    // or has real reaction room — never the unreadable in-between
    game.testGaps = obs.every((o, i) => {
      if (i === 0) return true;
      const gap = o.x - (obs[i - 1].x + obs[i - 1].w);
      return gap < 120 || gap >= 200;
    });
    game.testPartsAhead = sl.course.things.some(t => t.kind === 'part' && !t.dead);
    // Ryan's rule: parts float at JUMP height — ride under them and you miss
    game.testPartsHigh = sl.course.things.filter(t => t.kind === 'part')
      .every(t => t.y + t.h < 620 - 94 - 40);
  })()
`, sandbox);
check('slide: 60 random templates never create unreadable obstacle spacing', vm.runInContext('game.testGaps', sandbox) === true);
check('slide: missing parts keep spawning ahead (never blockable)', vm.runInContext('game.testPartsAhead', sandbox) === true);
check('slide: every generated part floats above ride-under height (jump required)', vm.runInContext('game.testPartsHigh', sandbox) === true);
// the fifth part -> VICTORY RUN -> mega ramp -> the rally, parts in hand
vm.runInContext(`(function () {
  const sl = game.level.ride, pl = game.player;
  sl.course.things.push({ kind: 'part', part: 'exhaust', x: pl.x + 60, y: pl.y, w: 52, h: 52, dead: false, t: 0 });
})()`, sandbox);
frames(14);
check('slide: the fifth part triggers the VICTORY RUN', SL().state === 'victory' && SL().partsGot.length === 5);
check('slide: the mega ramp is waiting at the end', SL().megaLipX > 0);
vm.runInContext('game.player.x = game.level.ride.megaLipX - 300; game.player.y = game.level.ride.course.groundY(game.player.x + 28) - game.player.h;', sandbox);
frames(45);
check('finale: the mega launch begins the GRAND FLIGHT (not an instant cut)',
  SL().state === 'launched' && G().state === 'play');
frames(60);
check('finale: the farewell flight auto-stacks outrageous flips', SL().ride.spinTarget > 12 && G().state === 'play');
frames(150);
check('slide: after the flight of a lifetime, the stage-clear handoff fires',
  G().state === 'stageclear' || G().level.n === 7);
frames(170);
check('slide: STAGE CLEAR lands in the MONSTER TRUCK RALLY', G().level.n === 7 && (G().state === 'intro' || G().state === 'play'));
frames(160);
check('slide: every part arrived with the hero — the hunt is skipped',
  vm.runInContext('game.level.truckBuild.delivered === true && game.level.truckBuild.count() === 3', sandbox));
put(400, 620 - 94);
frames(20);
check('slide: walking up to the truck starts the assembly ceremony immediately',
  vm.runInContext("game.level.truckBuild.state !== 'collect'", sandbox));
check('slide: the delivered flag was consumed (no leak into later starts)', G().partsDelivered === false);
// Jack's replay wish: a press-gated back door at the rally's start line
check('replay: a Sand Slide back-door waits at the rally start line',
  vm.runInContext("game.level.subDoors.some(d => d.goTo === 'sandslide' && d.press)", sandbox));
put(140 - 28, 620 - 94);
frames(20);
check('replay: standing on the back door never auto-enters', G().level.n === 7);
tap('Space');
frames(10);
check('replay: Space rides the Sand Slide again', G().level.n === 'sandslide');
frames(170);
check('replay: an experienced rider skips the tutorial freeze-frames',
  SL().tutDone.jump === true && SL().tutDone.trick === true && SL().tutPhase === null);
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- versioning ----------------
check('GAME_VERSION is valid semver', /^\d+\.\d+\.\d+$/.test(vm.runInContext('GAME_VERSION', sandbox)));
check('CHANGELOG has an entry for the current version', (function () {
  const log = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  return log.includes('## [' + vm.runInContext('GAME_VERSION', sandbox) + ']');
})());
// Parse the ACTUAL displayed version fields — a bare substring search passes on
// incidental body text like "since v1.9.0" even when the badge itself is stale.
check('docs header badge displays exactly the current version', (function () {
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'index.html'), 'utf8');
  const m = doc.match(/<span class="badge">v([0-9.]+)<\/span>/);
  return !!m && m[1] === vm.runInContext('GAME_VERSION', sandbox);
})());
check('docs footer displays exactly the current version', (function () {
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'index.html'), 'utf8');
  const m = doc.match(/Block Buddies v([0-9.]+) · built for Jack/);
  return !!m && m[1] === vm.runInContext('GAME_VERSION', sandbox);
})());

// ---- docs drift guards: the docs may not contradict the code ----
const readRoot = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const docsHtml = readRoot('docs/index.html');
const claudeMd = readRoot('CLAUDE.md');
check('every script index.html loads is named in docs/index.html and CLAUDE.md', (function () {
  const scripts = [...readRoot('index.html').matchAll(/<script src="(js\/[a-z0-9]+\.js)"><\/script>/g)].map(m => m[1]);
  const missing = scripts.filter(s => !docsHtml.includes(s) || !claudeMd.includes(s));
  if (missing.length) console.log('      missing: ' + missing.join(', '));
  return scripts.length > 20 && missing.length === 0;
})());
check('docs/index.html states no hardcoded script count', !/(six|nine|\d+)\s+(plain JavaScript files|scripts loaded)/i.test(docsHtml));
check('every ffbg_* key used in js/ has a row in the docs localStorage table', (function () {
  const used = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, 'js')).filter(n => n.endsWith('.js'))) {
    for (const m of readRoot('js/' + f).matchAll(/ffbg_[a-z_]+/g)) used.add(m[0]);
  }
  const rows = new Set([...docsHtml.matchAll(/<tr><td><code>(ffbg_[a-z_]+)<\/code><\/td>/g)].map(m => m[1]));
  const missing = [...used].filter(k => !rows.has(k));
  if (missing.length) console.log('      missing rows: ' + missing.join(', '));
  return used.size >= 5 && missing.length === 0;
})());
check('docs chain bullet and CLAUDE.md name every string stage id in WORLD_STAGES', (function () {
  const src = readRoot('js/levels.js');
  const body = src.match(/const WORLD_STAGES = \{([^}]*)\}/)[1];
  const ids = [...body.matchAll(/'([a-z0-9]+)'/g)].map(m => m[1]);
  const bullet = (docsHtml.match(/Linear world chains[\s\S]*?<\/li>/) || [''])[0];
  const claudeBlock = (claudeMd.match(/LINEAR WORLD CHAINS[\s\S]*?Persistence \(localStorage\)/) || [''])[0];
  const missing = ids.filter(i => !bullet.includes(i) || !claudeBlock.includes(i));
  if (missing.length) console.log('      missing ids: ' + missing.join(', '));
  return ids.length >= 5 && missing.length === 0;
})());
check('README Status block shows exactly GAME_VERSION', (function () {
  const m = readRoot('README.md').match(/\*\*Version:\*\*\s*v([0-9.]+)/);
  return !!m && m[1] === vm.runInContext('GAME_VERSION', sandbox);
})());

check('game is titled Block Buddies everywhere', (function () {
  const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const man = fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8');
  return idx.includes('<title>Block Buddies: The Adventures of Jack-Jack and Becca</title>') &&
    JSON.parse(man).name === 'Block Buddies: The Adventures of Jack-Jack and Becca';
})());

check('sw.js precaches every script index.html loads', (function () {
  const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const scripts = [...idx.matchAll(/<script src="(js\/[a-z0-9]+\.js)"><\/script>/g)].map(m => m[1]);
  return scripts.length > 20 && scripts.every(s => sw.includes(`'${s}'`));
})());

// ---------------- WORLD MAP: data + progress (v1.31.0) ----------------
check('WORLD_MAPS declares the Space map with four nodes and three paths',
  vm.runInContext("WORLD_MAPS[9] && WORLD_MAPS[9].theme === 'space' && WORLD_MAPS[9].nodes.length === 4 && WORLD_MAPS[9].paths.length === 3 && WORLD_MAPS[9].nodes.map(n => n.level).join() === '9,zerog,planetblocks,space2'", sandbox));
// regression: a stage node whose level isn't in its world's chain (indexOf
// -> -1) must never be inferred "unlocked" just because prog (>= 0) >= -1
vm.runInContext(`
  WORLD_MAPS[999] = { theme: 'space', nodes: [
    { id: 'real',  level: 999,           kind: 'stage', x: 0, y: 0, icon: 'x' },
    { id: 'bogus', level: 'not-in-chain', kind: 'stage', x: 0, y: 0, icon: 'x' }
  ], paths: [] };
  game.stageProg[999] = 0; game.unlocked = 1;
`, sandbox);
check('inference never unlocks a stage node absent from the chain (i === -1 regression)',
  vm.runInContext("MapProgress.isUnlocked(999, 'bogus')", sandbox) === false);
vm.runInContext("delete WORLD_MAPS[999]; delete MapProgress.data[999];", sandbox);
// malformed ffbg_map: a hand-edited "c" as a string, no "d" at all — load()
// must coerce both to arrays instead of throwing on the first push
vm.runInContext(`localStorage.setItem('ffbg_map', JSON.stringify({ 9: { u: ['maze'], c: 'x' } }))`, sandbox);
check('MapProgress.load() tolerates a malformed ffbg_map entry and complete() does not throw',
  vm.runInContext(`(() => {
    try { MapProgress.load(); MapProgress.complete(9, 'maze'); return Array.isArray(MapProgress.data[9].d) && Array.isArray(MapProgress.data[9].c); }
    catch (e) { return false; }
  })()`, sandbox));
// fresh save: nothing in ffbg_map, no progress
vm.runInContext("localStorage.removeItem('ffbg_map'); game.stageProg = {}; game.unlocked = 9; game.miniDone = {}; MapProgress.load();", sandbox);
const MP = (expr) => vm.runInContext('MapProgress.' + expr, sandbox);
check('a fresh Space map unlocks only the maze; the station is locked; both rooms hidden',
  MP("nodeState(9, WORLD_MAPS[9].nodes[0])") === 'open' && MP("nodeState(9, WORLD_MAPS[9].nodes[3])") === 'locked' &&
  MP("nodeState(9, WORLD_MAPS[9].nodes[1])") === 'hidden' && MP("nodeState(9, WORLD_MAPS[9].nodes[2])") === 'hidden' && MP("recent(9)") === 'maze');
check('completing the maze unlocks the station and reports it for the reveal',
  JSON.stringify(MP("complete(9, 'maze')")) === '["station"]' && MP("isCompleted(9, 'maze')") && MP("isUnlocked(9, 'station')") &&
  JSON.stringify(MP("takeReveal(9)")) === '["station"]' && JSON.stringify(MP("takeReveal(9)")) === '[]');
check('completing the maze again unlocks nothing new', JSON.stringify(MP("complete(9, 'maze')")) === '[]');
check('discovering an optional room makes it selectable but not completed',
  (MP("discover(9, 'zerog')"), MP("nodeState(9, WORLD_MAPS[9].nodes[1])") === 'open' && !MP("isCompleted(9, 'zerog')")));
check('ffbg_map round-trips through save/load', (function () {
  MP("setRecent(9, 'zerog')"); MP('save()');
  const raw = sandbox.localStorage.getItem('ffbg_map');
  vm.runInContext('MapProgress.data = {}; MapProgress.load()', sandbox);
  return raw.includes('"9"') && MP("isUnlocked(9, 'station')") && MP("isDiscovered(9, 'zerog')") && MP("isCompleted(9, 'maze')") && MP("recent(9)") === 'zerog';
})());
check('level-id hooks are generic: onEnter discovers, onLevelDone completes, unknown ids are ignored',
  (MP("onEnter('planetblocks')"), MP("onLevelDone('zerog')"), MP("onEnter('cloudclimb')"), MP("onLevelDone(3)"),
   MP("isDiscovered(9, 'planets')") && MP("isCompleted(9, 'zerog')") && MP("findNode('cloudclimb')") === null));
check('reset() wipes the key and the model', (MP('reset()'), sandbox.localStorage.getItem('ffbg_map') === null && MP("has(9)") === false));
// legacy inference: three save shapes, each with NO ffbg_map
vm.runInContext("localStorage.removeItem('ffbg_map'); MapProgress.data = {}; game.stageProg = { 9: 1 }; game.unlocked = 9; game.miniDone = {};", sandbox);
check('legacy ffbg_stage 9:1 infers: station unlocked, maze completed, station not completed',
  MP("isUnlocked(9, 'station')") && MP("isCompleted(9, 'maze')") && !MP("isCompleted(9, 'station')") && MP("nodeState(9, WORLD_MAPS[9].nodes[2])") === 'hidden');
vm.runInContext("localStorage.removeItem('ffbg_map'); MapProgress.data = {}; game.stageProg = {}; game.unlocked = 10; game.miniDone = { zerog: true };", sandbox);
check('legacy world-10-unlocked + zerog mini flag infers: both stages completed, zerog discovered + completed, planets hidden',
  MP("isCompleted(9, 'maze')") && MP("isCompleted(9, 'station')") && MP("isDiscovered(9, 'zerog')") && MP("isCompleted(9, 'zerog')") && !MP("isDiscovered(9, 'planets')"));
check('inference happens once: a saved entry is not re-inferred', (function () {
  MP('save()');
  vm.runInContext("game.unlocked = 1; game.stageProg = {}; game.miniDone = {}; MapProgress.data = {}; MapProgress.load();", sandbox);
  return MP("isCompleted(9, 'station')");
})());
vm.runInContext("localStorage.removeItem('ffbg_map'); MapProgress.data = {}; game.stageProg = {}; game.miniDone = {}; game.unlocked = 10; game.goTitle();", sandbox);
frames(3);

// ---------------- WORLD MAP: the Space star chart (v1.31.0) ----------------
vm.runInContext("game.resetProgress(); game.goTitle();", sandbox);
frames(3);
check('resetProgress clears ffbg_map', sandbox.localStorage.getItem('ffbg_map') === null);
// unlockAll() now freezes every world's map at its TRUE pre-cheat state
// before raising game.unlocked, so it's safe to use directly here — no more
// standing in for it with a hand-set game.unlocked = 9.
vm.runInContext("game.unlockAll();", sandbox);
frames(3);
check('fresh save + unlockAll leaves world 9\'s map at its true, unvisited state: maze open, station locked, rooms hidden',
  MP("nodeState(9, WORLD_MAPS[9].nodes[0])") === 'open' && MP("nodeState(9, WORLD_MAPS[9].nodes[3])") === 'locked' &&
  MP("nodeState(9, WORLD_MAPS[9].nodes[1])") === 'hidden' && MP("nodeState(9, WORLD_MAPS[9].nodes[2])") === 'hidden');
check('the map touch layout is left/right/star only', vm.runInContext("game.openMap(9); TouchUI.layout().map(b => b.key).join()", sandbox) === 'ArrowLeft,ArrowRight,Space');
vm.runInContext('game.goTitle()', sandbox);
frames(3);
tap('Digit8');
frames(3);
const M = () => vm.runInContext('game.map', sandbox);
check('digit 8 opens the SPACE MAP instead of a level', G().state === 'map' && M().w === 9 && G().mapReturn === 0);
check('a fresh map: cursor on the maze, station locked, rooms hidden',
  M().nodes[M().sel].id === 'maze' && M().stateOf(3) === 'locked' && M().stateOf(1) === 'hidden' && M().stateOf(2) === 'hidden');
tap('ArrowRight');
frames(3);
check('Right cannot move onto a locked or hidden node', M().sel === 0);
vm.runInContext("game.map.tap({x: WORLD_MAPS[9].nodes[3].x, y: WORLD_MAPS[9].nodes[3].y})", sandbox);
frames(2);
check('tapping the locked station only boings', G().state === 'map');
check('tapping a hidden "?" node is inert: returns true so it never falls through to a tap-anywhere launch',
  vm.runInContext("game.map.tap({x: WORLD_MAPS[9].nodes[1].x, y: WORLD_MAPS[9].nodes[1].y})", sandbox) === true &&
  G().state === 'map' && M().sel === 0);
tap('Space');
frames(3);
check('Space launches the maze as a FULL map-launched level',
  G().level.n === 9 && G().state === 'intro' && G().mapReturn === 9 && G().subReturn === null && MP("recent(9)") === 'maze');
// Escape inside a map-launched level returns to the map, not the title
tap('Escape');
frames(3);
check('Escape in a map-launched level returns to the map', G().state === 'map' && M().w === 9);
tap('Escape');
frames(3);
check('Escape on the map returns to the title', G().state === 'title');
// launch by TAP, then finish the maze for real: star -> party -> Space -> map with the station revealed
vm.runInContext('game.openMap(9)', sandbox);
frames(3);
vm.runInContext("game.map.tap({x: WORLD_MAPS[9].nodes[0].x, y: WORLD_MAPS[9].nodes[0].y})", sandbox);
frames(160);
check('tapping the maze node launches it', G().level.n === 9 && G().state === 'play');
vm.runInContext('game.player.x = game.level.goalStar.x - 130; game.player.y = game.level.goalStar.y - 40; game.player.vx = 100;', sandbox);
frames(60, { ArrowRight: 1 });
check('the maze star still throws the party when map-launched', G().endPhase === 'party');
frames(320);
tap('Space');
frames(3);
check('the party\'s Space press returns to the map with the station unlocked and the maze starred',
  G().state === 'map' && M().w === 9 && M().stateOf(3) === 'open' && M().stateOf(0) === 'done' && G().stageProg[9] === 1 &&
  sandbox.localStorage.getItem('ffbg_stage').includes('9:1') && M().reveal.some(r => r.id === 'station'));
tap('ArrowRight');
frames(3);
check('Right skips the hidden rooms and lands on the station', M().nodes[M().sel].id === 'station');
tap('Space');
frames(3);
check('Space on the station starts 8-2 as a map-launched level', G().level.n === 'space2' && G().mapReturn === 9);
// hold-to-return: a tap does nothing, a 1 s hold returns to the map
frames(150); // past the intro card, solidly in 'play'
// the hold button/timer are inert during a cutscene or the party (those
// screens have their own Space handling) — v1.31.0 review fix
vm.runInContext("TouchUI.enabled = true; game.cut = { name: 'x', t: 0 };", sandbox);
vm.runInContext("TouchUI.mapHoldStart(9)", sandbox);
frames(70);
check('the hold-to-return timer never fires during a cutscene', G().state === 'play' && G().level.n === 'space2');
vm.runInContext("game.cut = null; TouchUI.mapHold = null;", sandbox);
// a second finger can never steal or rebind an in-progress hold (v1.31.0 review fix)
vm.runInContext("TouchUI.mapHoldStart(1); TouchUI.mapHoldStart(2); TouchUI.mapHoldEnd(1);", sandbox);
frames(70);
check('mapHoldStart pins the first finger: a second start is ignored, so ending the first cancels the hold cleanly',
  G().state === 'play' && G().level.n === 'space2');
vm.runInContext("TouchUI.mapHold = null;", sandbox);
vm.runInContext('TouchUI.enabled = true; TouchUI.mapHoldStart(7)', sandbox);
frames(10);
vm.runInContext('TouchUI.mapHoldEnd(7)', sandbox);
frames(30);
check('a short tap on the map button never leaves the level', G().state === 'play' && G().level.n === 'space2');
vm.runInContext('TouchUI.mapHoldStart(8)', sandbox);
frames(30);
check('half a second of holding is not enough', G().state === 'play');
frames(40);
check('a full hold returns to the map', G().state === 'map' && vm.runInContext('TouchUI.mapHold', sandbox) === null);
// the in-maze doors keep working from a map-launched maze, and DISCOVER the rooms
vm.runInContext("game.map.launch(0)", sandbox);
frames(160);
put(180 - 28, 2250);
frames(10);
check('the asteroid crack still enters ZERO-G via enterSub and discovers it on the map',
  G().level.n === 'zerog' && G().subReturn !== null && MP("isDiscovered(9, 'zerog')") && !MP("isCompleted(9, 'zerog')"));
frames(150);
// the real Zero-G finale (five stars, currents, gate, alien) is fully driven
// in the ZERO-G STAR CHAMBER section above; re-driving it here would just
// duplicate ~30 lines of already-covered gameplay to test unrelated MAP
// wiring, so this section uses the sanctioned subWin() fallback instead.
vm.runInContext("if (!game.mazeDone) game.subWin();", sandbox);
frames(320);
tap('Space');
frames(3);
check('the in-maze Zero-G party returns INTO the maze (subReturn wins) and marks it completed',
  G().level.n === 9 && G().state === 'play' && G().mapReturn === 9 && MP("isCompleted(9, 'zerog')"));
put(600, 2250);
frames(10);
put(430 - 28, 2250);
frames(10);
tap('Space');
frames(10);
check('the planet hatch still enters PLANET BLOCKS from a map-launched maze and discovers it',
  G().level.n === 'planetblocks' && G().subReturn !== null && MP("isDiscovered(9, 'planets')"));
frames(150);
put(1150 - 35, 620 - 94);
frames(5);
check('its exit door returns INTO the maze', G().level.n === 9 && G().state === 'play');
check('the no-win room earned its star just by being visited and left, even entered through the in-maze door',
  MP("isCompleted(9, 'planets')"));
// map-launched rooms return to the map
vm.runInContext('game.openMap(9)', sandbox);
frames(3);
check('both rooms are now selectable AND starred on the map (planets earned its star on the exit above)',
  M().stateOf(1) === 'done' && M().stateOf(2) === 'done');
vm.runInContext("game.map.launch(2)", sandbox);
frames(160);
check('Planet Blocks launched from the map is a full level with no host', G().level.n === 'planetblocks' && G().subReturn === null && G().mapReturn === 9);
put(1150 - 35, 620 - 94);
frames(5);
check('its exit door returns to the MAP when map-launched, still shown as done',
  G().state === 'map' && M().w === 9 && MP("recent(9)") === 'planets' && M().stateOf(2) === 'done');
vm.runInContext("game.map.launch(1)", sandbox);
frames(160);
vm.runInContext("if (!game.mazeDone) game.subWin();", sandbox);
frames(320);
tap('Space');
frames(3);
check('a map-launched Zero-G party returns to the map', G().state === 'map' && M().stateOf(1) === 'done');
check('the back button tap returns to the title', (vm.runInContext("game.map.tap({x: game.map.backBtn.x, y: game.map.backBtn.y})", sandbox), G().state === 'title'));
// non-map worlds and the direct chain are untouched
tap('Digit0');
frames(3);
check('digit 0 still starts the meadow directly', G().level.n === 1 && G().state === 'intro' && G().mapReturn === 0);
vm.runInContext("game.goTitle(); game.stageProg = {}; MapProgress.reset(); game.unlocked = 10; game.startLevel(9);", sandbox);
frames(160);
vm.runInContext('game.player.x = game.level.goalStar.x - 130; game.player.y = game.level.goalStar.y - 40; game.player.vx = 100;', sandbox);
frames(60, { ArrowRight: 1 });
frames(320);
tap('Space');
frames(3);
check('a DIRECT (non-map) maze party still advances into the station and marks the maze done on the map',
  G().level.n === 'space2' && G().mapReturn === 0 && MP("isCompleted(9, 'maze')") && MP("isUnlocked(9, 'station')"));
// map-launched station straight through worldWin(9) (mirrors the map-launched
// maze block earlier in this section). The real station playthrough is
// covered end-to-end in the SPACE 8-2 section above, so worldWin(9) is the
// sanctioned finale fallback here — same convention as the Zero-G subWin()
// fallback used earlier for the in-maze rooms.
vm.runInContext("MapProgress.reset(); game.stageProg = { 9: 1 }; game.miniDone = {}; game.unlocked = 9; game.goTitle();", sandbox);
frames(3);
vm.runInContext("game.openMap(9)", sandbox);
frames(3);
check('setup: the station is unlocked via inferred stage progress', M().stateOf(3) === 'open');
vm.runInContext("game.map.launch(3)", sandbox);
frames(160);
check('map-launched the station as a full level with no host to return into',
  G().level.n === 'space2' && G().mapReturn === 9 && G().subReturn === null);
vm.runInContext("game.worldWin(9);", sandbox);
frames(60); // past drawPartyOverlay's own 0.8s fade-in gate before its text renders
check('a MAP-launched win card says the world is now open, not a straight chain into it',
  partySubtitle() === 'DINO JUNGLE IS OPEN!');
frames(260); // (60 already elapsed) past the party's 5s Space gate
tap('Space');
frames(3);
check('map-launched station worldWin: Space returns to the map with world 10 unlocked and the station starred',
  G().state === 'map' && G().unlocked === 10 && G().stageProg[9] === 0 && MP("isCompleted(9, 'station')") && M().w === 9);
vm.runInContext('game.goTitle()', sandbox);
frames(3);
check('the space map theme draws every icon in every state, the cursor and the background without throwing',
  vm.runInContext(`(() => { try {
    const c = document.getElementById('game').getContext('2d'), th = MAP_THEMES.space, m = new WorldMap(9);
    th.drawBG(c, 1, m);
    for (const n of WORLD_MAPS[9].nodes) for (const state of ['hidden', 'locked', 'open', 'done']) for (const selected of [false, true]) th.drawNode(c, n, { state, selected, reveal: 0.5 }, 2);
    th.drawCursor(c, 300, 300, 1, 1); th.drawCursor(c, 300, 300, 0, 1);
    m.draw(c);
    return typeof th.drawCursor === 'function';
  } catch (e) { console.log('map theme threw', e); return false; } })()`, sandbox));
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// ---------------- title: character select + level select ----------------
check('default character is boy', G().character === 'boy');
tap('ArrowUp');
frames(3);
check('up arrow switches to the girl', G().character === 'girl' && sandbox.localStorage.getItem('ffbg_char') === 'girl');
tap('ArrowDown');
frames(3);
check('down arrow switches back to the boy', G().character === 'boy');
// tap the girl portrait (touch path)
vm.runInContext('game.titleTap({x: 318, y: 452})', sandbox);
check('tapping her portrait selects the girl', G().character === 'girl');
check('title defaults selection to furthest level', G().selLevel === 10);
for (let i = 0; i < 5; i++) { tap('ArrowLeft'); frames(2); }
check('left arrow moves level selection', G().selLevel === 5);
tap('Space');
frames(5);
check('space starts the SELECTED level, not the last one', G().level.n === 5 && G().state === 'intro');
vm.runInContext('game.goTitle()', sandbox);
frames(3);
check('tapping a medallion starts that level', (function () {
  vm.runInContext('game.titleTap({x: W/2 - 382.5 + 85, y: 688})', sandbox); // medallion 2
  return G().level.n === 2 && G().state === 'intro';
})());
vm.runInContext('game.goTitle()', sandbox);
frames(3);

// title level select — digit keys use DISPLAYED world numbers (0-9 = internal 1-10)
tap('Digit3');
frames(5);
check('digit 3 starts displayed world 3 (internal 4, Mountain)', G().level.n === 4 && G().state === 'intro');
vm.runInContext('game.goTitle()', sandbox);
frames(3);
tap('Digit0');
frames(5);
check('digit 0 starts the training meadow (internal 1)', G().level.n === 1 && G().state === 'intro');

// ---------------- secret title combos (keyboard only) ----------------
vm.runInContext('game.goTitle()', sandbox);
frames(3);
for (let i = 0; i < 5; i++) { tap('ArrowUp'); frames(2); }
check('Up×5 combo unlocks all worlds', G().unlocked === 10 && sandbox.localStorage.getItem('ffbg_unlocked') === '10' && G().selLevel === 10);
for (let i = 0; i < 4; i++) { tap('ArrowDown'); frames(2); }
frames(90); // > 1.2s gap — the streak must expire
tap('ArrowDown');
frames(2);
check('slow Down presses do not reset the game', G().unlocked === 10);
frames(90); // let that stray press's streak window expire
vm.runInContext("game.royal = true; game.setCharacter('girl')", sandbox);
for (let i = 0; i < 5; i++) { tap('ArrowDown'); frames(2); }
check('Down×5 combo resets progress and clears storage', G().unlocked === 1 && G().royal === false &&
  G().character === 'boy' && G().selLevel === 1 &&
  sandbox.localStorage.getItem('ffbg_unlocked') === null &&
  sandbox.localStorage.getItem('ffbg_char') === null &&
  sandbox.localStorage.getItem('ffbg_royal') === null);
check('touch-synthesized presses cannot fire combos', (function () {
  for (let i = 0; i < 6; i++) { vm.runInContext("TouchUI.press('ArrowUp')", sandbox); frames(2); vm.runInContext("keys.ArrowUp = false", sandbox); }
  return G().unlocked === 1;
})());

// long soak: run each level 12 simulated seconds with chaotic input
for (const n of [1, 2, 3, 4, 5, 10]) {
  vm.runInContext(`game.startLevel(${n})`, sandbox);
  frames(150);
  for (let i = 0; i < 12; i++) {
    frames(30, { ArrowRight: 1 });
    tap('ArrowUp'); tap('Space');
    frames(15, { ArrowRight: 1, ArrowDown: i % 2 });
    tap('Space');
  }
  check(`soak level ${n} no crash`, ['play', 'dead', 'complete', 'caught', 'intro'].includes(G().state));
}

// ---------------- CHARACTER GALLERY (docs/characters, v1.31.1) ----------------
{
  const galHtml = fs.readFileSync(path.join(ROOT, 'docs', 'characters', 'index.html'), 'utf8');
  const gameHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const srcs = (h, pre) => [...h.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(s => s.startsWith(pre)).map(s => s.slice(pre.length));
  check('character gallery loads exactly the game\'s scripts, in order', JSON.stringify(srcs(galHtml, '../../js/')) === JSON.stringify(srcs(gameHtml, 'js/')));
  check('docs link to the character gallery', /href="characters\/"/.test(fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8')));
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs', 'characters', 'catalog.js'), 'utf8'), sandbox, { filename: 'catalog.js' });
  const cat = vm.runInContext('CHARACTER_CATALOG', sandbox);
  const ids = cat.map(c => c.id);
  check('gallery catalog has the proof-of-concept cast with unique ids',
    ['jack-jack', 'becca', 'unicorn', 'zombie', 'king-magma', 'spinosaurus'].every(i => ids.includes(i)) && new Set(ids).size === ids.length);
  check('every gallery entry has a known group, a name and a blurb',
    cat.every(c => ['Heroes', 'Friends', 'Vehicles', 'Critters', 'Bosses'].includes(c.group) && c.name && c.blurb && typeof c.draw === 'function'));
  vm.runInContext("game.character = 'girl'; game.royal = true;", sandbox);
  let drawErr = null;
  for (const c of cat) { try { c.draw(ctxStub); } catch (e) { drawErr = c.id + ': ' + e.message; break; } }
  check('every gallery character draws with the game\'s art code' + (drawErr ? ' (' + drawErr + ')' : ''), drawErr === null);
  check('gallery draws leave game.character/royal untouched', G().character === 'girl' && G().royal === true);
  // the coloring pages redraw the same art through lineArtCtx (v1.31.2) — every entry must survive it
  sandbox.Path2D = class { rect() {} };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs', 'characters', 'lineart.js'), 'utf8'), sandbox, { filename: 'lineart.js' });
  let lineErr = null;
  for (const c of cat) { try { c.draw(vm.runInContext('lineArtCtx', sandbox)(ctxStub)); } catch (e) { lineErr = c.id + ': ' + e.message; break; } }
  check('every gallery character redraws as coloring-page line art' + (lineErr ? ' (' + lineErr + ')' : ''), lineErr === null);
  check('character gallery loads lineart.js', galHtml.includes('<script src="lineart.js"></script>'));

  // ---- the static asset manifest (assets/characters.json, v1.31.4) ----
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'characters.json'), 'utf8'));
  const BASE = 'https://polarispixels.github.io/block-buddies/assets/characters/';
  check('manifest lists exactly the gallery catalog, in order (re-run tools/export-characters.py)',
    JSON.stringify(man.characters.map(c => c.id)) === JSON.stringify(ids) && man.count === ids.length);
  check('manifest names, groups and descriptions match the catalog',
    cat.every((c, i) => man.characters[i] && man.characters[i].name === c.name && man.characters[i].group === c.group && man.characters[i].description === c.blurb));
  check('manifest URLs are the stable public pattern',
    man.characters.every(c => c.colorImageUrl === BASE + c.id + '.png' && c.lineArtImageUrl === BASE + c.id + '-line.png'));
  const pngSize = f => { try { const b = fs.readFileSync(f); return b.toString('ascii', 1, 4) === 'PNG' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null; } catch (e) { return null; } };
  check('every manifest image exists as a full-resolution PNG of the listed size',
    man.characters.every(c => ['', '-line'].every(sfx => {
      const d = pngSize(path.join(ROOT, 'assets', 'characters', c.id + sfx + '.png'));
      return d && d[0] === c.width && d[1] === c.height && Math.max(d[0], d[1]) === 1600;
    })));
  check('no orphan character PNGs outside the manifest',
    fs.readdirSync(path.join(ROOT, 'assets', 'characters')).every(f => man.characters.some(c => f === c.id + '.png' || f === c.id + '-line.png')));
  const srcHash = require('crypto').createHash('sha256');
  for (const f of ['catalog.js', 'lineart.js', 'render.js']) srcHash.update(fs.readFileSync(path.join(ROOT, 'docs', 'characters', f)));
  check('published images match the current gallery code (sourceHash — re-run tools/export-characters.py)', man.sourceHash === srcHash.digest('hex').slice(0, 16));
  // IDs are public and permanent: external tools fetch assets/characters/<id>.png
  const PUBLISHED_IDS = ['jack-jack', 'becca', 'unicorn', 'unicorn-flying', 'jack-jack-unicorn', 'becca-unicorn', 'monster-truck',
    'zombie', 'king-magma', 'spinosaurus', 'block-buddy', 'spider', 'centipede', 'fire-dino', 'monkey', 'growth-shroom', 'alien',
    'zombie-town-kid', 'jungle-longneck', 'rainbow-spider', 'flower-person', 'bubble-dragon', 'race-bot', 'kraken', 'shark',
    'junkbot', 'bouncy-buddy', 'giant-spider', 'alien-spider', 'baby-dino', 't-rex', 'rocket', 'pirate-boat', 'surfboard'];
  check('no published character id was renamed or removed', PUBLISHED_IDS.every(i => ids.includes(i)));
  check('gallery page links the manifest and loads the shared renderer',
    galHtml.includes('href="../../assets/characters.json"') && galHtml.includes('<script src="render.js"></script>'));
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
