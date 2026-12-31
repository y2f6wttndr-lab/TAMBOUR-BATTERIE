#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — rôle MAÎTRE / ESCLAVE de la synchro (LINK ou horloge MIDI).
 *
 * Vérifie que sur un appareil ESCLAVE commandé par un maître :
 *   - ses gestes locaux de lecture / arrêt / tempo sont ignorés (aucun saut, aucune dérive) ;
 *   - l'ordre reçu du maître (CTRL.transportDistant) s'applique quand même ;
 *   - un esclave SANS maître, et un MAÎTRE, gardent la main ;
 *   - LINK et MIDI restent exclusifs : seul le mode actif est consulté.
 *
 * Usage : node outils/tester-synchro-esclave.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'interface/controle.js'), 'utf8');
const reglages = fs.readFileSync(path.join(ROOT, 'interface/ui-reglages.js'), 'utf8');
assert.ok(reglages.includes("['OFF', 'LINK', 'MIDI SEND', 'MIDI RECEIVE']"),
  'les modes MIDI SEND et MIDI RECEIVE doivent être proposés dans SYNCHRO');
const log = { toasts: [], plays: 0, stops: 0, bpms: [] };
const TB = {
  S: { bpm: 120, pat: {} },
  play() { log.plays++; },
  stop() { log.stops++; },
  setBpm(v) { log.bpms.push(v); TB.S.bpm = v; }
};
const ctx = vm.createContext({
  console,
  performance: { now: () => 0 },
  setTimeout: () => 0, clearTimeout: () => {},
  UI: { toast: (m) => log.toasts.push(String(m)) },
  TB,
  PARAMS: { from01: (m, x) => Math.round(m.min + x * (m.max - m.min)) }
});
ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(source + '\n;globalThis.CTRL = CTRL; globalThis.ST = ST;', ctx, { filename: 'controle.js' });
const CTRL = ctx.CTRL, ST = ctx.ST;
const reset = () => { log.toasts.length = 0; log.plays = 0; log.stops = 0; log.bpms.length = 0; TB.S.bpm = 120; };
const espererInchange = () => { assert.strictEqual(log.plays, 0, 'aucune lecture locale'); assert.strictEqual(log.stops, 0, 'aucun arrêt local'); assert.deepStrictEqual(log.bpms, [], 'aucun BPM local'); };

// 1. LINK · MAÎTRE : ses gestes locaux commandent, comme avant.
reset(); ST.syncMode = 'link'; ST.syncRole = 'master'; ctx.LINK = { on: true, state: { masterId: 'moi', master: true } };
CTRL.fire('playstop');
CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'le maître lance la lecture');
assert.deepStrictEqual(log.bpms, [140], 'le maître fixe le tempo');

// 2. LINK · ESCLAVE avec un maître présent : tout geste local est refusé.
reset(); ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: 'maitre', master: false } };
CTRL.fire('playstop'); CTRL.fire('play'); CTRL.fire('stop');
CTRL.set01('bpm', 0.5);
espererInchange();
assert.ok(log.toasts.some((t) => /ESCLAVE/.test(t)), 'l’esclave explique pourquoi le geste est refusé');
// L'ordre reçu du maître reste appliqué (bypass du verrou local).
CTRL.transportDistant(true); assert.strictEqual(log.plays, 1, 'l’ordre de lecture du maître s’applique');
CTRL.transportDistant(false); assert.strictEqual(log.stops, 1, 'l’ordre d’arrêt du maître s’applique');

// 3. LINK · ESCLAVE sans maître présent : il reste maître de son transport (rien à suivre).
reset(); ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: '', master: false } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.5);
assert.strictEqual(log.plays, 1, 'esclave LINK sans maître : lecture locale possible');
assert.deepStrictEqual(log.bpms, [140], 'esclave LINK sans maître : tempo local possible');

// 3 bis. Un second MAÎTRE qui perd l'élection est un esclave EFFECTIF : il ne décide pas non plus.
reset(); ST.syncRole = 'master'; ctx.LINK = { on: true, state: { masterId: 'autre', master: false, conflit: true } };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.5);
espererInchange();

// 4. MIDI RECEIVE : l'esclave reçoit tout du maître MIDI, ses gestes locaux ne décident rien.
reset(); ST.syncMode = 'midi-receive'; ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: 'maitre' } };
CTRL.fire('playstop'); CTRL.fire('play'); CTRL.fire('stop'); CTRL.set01('bpm', 0.5);
espererInchange();
CTRL.transportDistant(true); assert.strictEqual(log.plays, 1, 'en MIDI RECEIVE, l’ordre du maître (FA) s’applique aussi');

// 5. MIDI SEND : le maître MIDI décide de son propre transport et de son tempo.
reset(); ST.syncMode = 'midi-send'; ST.syncRole = 'master'; ctx.LINK = { on: false, state: null };
CTRL.fire('playstop'); CTRL.set01('bpm', 0.25);
assert.strictEqual(log.plays, 1, 'MIDI SEND : le maître lance la lecture');
assert.deepStrictEqual(log.bpms, [90], 'MIDI SEND : le maître fixe le tempo');

// 6. Exclusivité : en LINK, un état MIDI résiduel ne commande rien ; en MIDI, un état LINK résiduel non plus.
reset(); ST.syncMode = 'link'; ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: '' } };
CTRL.fire('playstop'); assert.strictEqual(log.plays, 1, 'seul le mode actif (LINK) est consulté');
reset(); ST.syncMode = 'midi-send'; ST.syncRole = 'slave'; ctx.LINK = { on: true, state: { masterId: 'maitre' } };
CTRL.fire('playstop'); assert.strictEqual(log.plays, 1, 'en MIDI SEND (mode actif), l’état LINK résiduel n’impose pas le rôle esclave');

console.log('✓ synchro maître/esclave : gestes locaux de l’esclave ignorés, ordres du maître appliqués, LINK et MIDI exclusifs');
