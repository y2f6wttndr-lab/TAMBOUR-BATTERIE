#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — Ableton Link via LinkKit (pont natif TambourNatif).
 *
 * On exécute la VRAIE interface/ui-link.js avec un faux pont natif LinkKit :
 * tempo suivi et commité seulement quand il change ici, lecture/arrêt partagés,
 * correction de phase bornée, état natif exposé. Le LINK TAMBOUR local garde
 * ses propres bancs (outils/tester-link-tambour.js) : il sert de repli quand
 * LinkKit n'est pas exposé par le pont.
 *
 * Usage : node outils/tester-link-linkkit.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'interface/ui-link.js'), 'utf8');

const session = { active: true, enabled: true, connected: true, peers: 2, tempo: 120,
  beat: 0, phase: 0, playing: false, startStop: true, quantum: 4 };
const appels = { enable: [], setEnabled: [], startStop: [], tempo: [], playing: [] };
const plugin = {
  linkEnable(o) { appels.enable.push(o); session.active = !(o && o.on === false); return Promise.resolve({ enabled: session.active, connected: true }); },
  linkSetEnabled(o) { appels.setEnabled.push(o); session.enabled = !!(o && o.on); return Promise.resolve({ enabled: session.enabled, connected: true, peers: session.peers }); },
  linkSetStartStop(o) { appels.startStop.push(o); session.startStop = !!(o && o.on); return Promise.resolve({ startStop: session.startStop }); },
  linkState() { return Promise.resolve(Object.assign({}, session)); },
  linkSetTempo(o) { appels.tempo.push(o.bpm); session.tempo = o.bpm; return Promise.resolve(); },
  linkSetPlaying(o) { appels.playing.push(o.playing); session.playing = !!o.playing; return Promise.resolve(); }
};

const log = { plays: 0, stops: 0, shifts: [] };
let audible = 0;
let maintenant = 1000;
const TB = {
  S: { bpm: 120 },
  playing: false,
  setBpm(v) { TB.S.bpm = v; },
  play() { TB.playing = true; log.plays++; },
  stop() { TB.playing = false; log.stops++; },
  transport: {
    beatAudible() { return audible; },
    shift(d) { log.shifts.push(d); }
  },
  sync: { set() {} }
};
const ST = { syncMode: 'link', syncRole: 'master' };
const CTRL = { fire(nom) { if (nom === 'play') TB.play(); else if (nom === 'stop') TB.stop(); }, emit() {}, saveUI() {} };
const STORE = { lireTexte() { return null; }, ecrireTexte() {} };
const window = { Capacitor: { Plugins: { TambourNatif: plugin }, isNativePlatform() { return true; } } };
const ctx = vm.createContext({
  window, console, Date, Math, JSON, Number, Object, Array, Promise,
  performance: { now: () => maintenant },
  setTimeout: () => 0, clearTimeout() {},
  STORE, ST, TB, CTRL
});
vm.runInContext(src + '\n;globalThis.__LINK = LINK;', ctx, { filename: 'ui-link.js' });

(async () => {
  const LINK = ctx.__LINK;
  assert.strictEqual(LINK.available, true, 'LinkKit doit être détecté dans le pont natif');
  assert.strictEqual(LINK.on, false, 'LINK démarre arrêté tant que la synchro ne l’a pas activé');

  assert.strictEqual(await LINK.setEnabled(true), true, 'activation LinkKit');
  assert.strictEqual(LINK.on, true, 'LinkKit activé');
  assert.strictEqual(LINK.state.peers, 2, 'deux appareils dans la session');
  assert.strictEqual(appels.enable[0].on, true, 'ABLLinkSetActive(true)');
  assert.strictEqual(appels.setEnabled[0].on, true, 'interrupteur Link de LinkKit allumé');
  assert.strictEqual(appels.startStop[0].on, true, 'lecture/arrêt partagés activés');
  assert.deepStrictEqual(appels.tempo, [120], 'le tempo initial est publié une fois');

  // Tempo venant d'un autre appareil : suivi local, PAS de renvoi vers Link.
  session.tempo = 180;
  await LINK.tick();
  assert.strictEqual(TB.S.bpm, 180, 'le tempo Link est suivi');
  assert.deepStrictEqual(appels.tempo, [120], 'le tempo reçu n’est pas ré-émis');
  assert.strictEqual(LINK.state.tempo, 180);

  // Tempo changé ici (action locale) : il part vers Link.
  TB.S.bpm = 140;
  await LINK.tick();
  assert.deepStrictEqual(appels.tempo, [120, 140], 'un changement local est publié');
  assert.strictEqual(session.tempo, 140);

  // Lecture lancée par un autre appareil : TAMBOUR démarre.
  session.playing = true;
  await LINK.tick();
  assert.strictEqual(log.plays, 1, 'le départ partagé lance la lecture');
  assert.strictEqual(TB.playing, true);
  assert.deepStrictEqual(appels.playing, [], 'le départ reçu n’est pas renvoyé');

  // Phase : la grille locale est en retard de 0,1 temps → correction bornée.
  audible = 0;
  session.phase = 0.1;
  session.beat = 0.1;
  await LINK.tick();
  assert.strictEqual(log.shifts.length, 1, 'une correction de phase est appliquée');
  assert.ok(log.shifts[0] <= 0 && log.shifts[0] >= -0.0035, 'correction de phase bornée : ' + log.shifts[0]);
  assert.strictEqual(LINK.state.beat, 0.1, 'le beat à l’heure de rendu est exposé pour l’horloge MIDI');

  // Phase alignée : zone morte, aucune correction.
  audible = 0.1;
  log.shifts.length = 0;
  await LINK.tick();
  assert.strictEqual(log.shifts.length, 0, 'aucune correction dans la zone morte');

  // Arrêt venant d'un autre appareil.
  session.playing = false;
  await LINK.tick();
  assert.strictEqual(log.stops, 1, 'l’arrêt partagé arrête la lecture');

  // Extinction : le pont est remis à zéro.
  await LINK.setEnabled(false);
  assert.strictEqual(LINK.on, false, 'LinkKit éteint');
  assert.strictEqual(LINK.state.enabled, false);
  assert.strictEqual(appels.setEnabled[appels.setEnabled.length - 1].on, false, 'interrupteur Link de LinkKit éteint');
  assert.strictEqual(appels.enable[appels.enable.length - 1].on, false, 'session Link désactivée');

  console.log('✓ LINK LinkKit : tempo suivi/committé, départ-arrêt partagés, phase bornée, beat de rendu exposé');
})().catch((e) => { console.error(e); process.exit(1); });
