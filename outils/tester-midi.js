#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR BATTERIE — façade d'entrée MIDI.
 * Charge le module dans un contexte VM avec des sources simulées, sans port réel.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const lire = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function contexteMidi(avecWebMidi, modePont, ports) {
  const appels = { hit: 0, on: 0, off: 0, follow: 0, sync: 0, pulse: 0, start: 0, cont: 0, stop: 0 };
  const navigator = {};
  if (avecWebMidi) {
    navigator.requestMIDIAccess = async () => ({
      inputs: ports && ports.inputs || new Map(), outputs: ports && ports.outputs || new Map(), addEventListener() {}
    });
  }
  const TB = {
    S: {
      midi: { mode: 0, target: 1, drumCh: 10, pbr: 2, vcurve: 1, zone: 0, zb: 36 },
      kit: { v: [{ type: 'drum', root: 60 }, { type: 'fm', root: 60 }] }, bpm: 120
    },
    ctx: { currentTime: 0, resume() { return Promise.resolve(); } }, KIND: ['drum', 'fm'],
    hit() { appels.hit++; }, noteOn() { appels.on++; }, noteOff() { appels.off++; },
    ctl() {}, allOff() {},
    ext: {
      follow() { appels.follow++; }, pulse() { appels.pulse++; },
      start() { appels.start++; }, cont() { appels.cont++; }, stop() { appels.stop++; }
    },
    sync: { set() { appels.sync++; } }
  };
  const ST = { clockIn: 2, smcNames: {}, learnMode: false, ledMode: 'notes', autoSmc: true, smcSwap: false, smcProfile: true, flash: new Array(8).fill(-1e9) };
  const ctx = vm.createContext({
    console, performance: { now: () => 0 },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, document: {},
    navigator, window: modePont ? { TambourMIDI: { mode: modePont } } : {},
    ST,
    UI: { toast() {}, closePop() {} }, TB,
    PAGES: { cur: () => 'mix', leds: () => new Array(32).fill(false), navLed: () => false, modeOn: () => false, D: {}, LIST: [], name: () => '', go() {}, stopClavKeys() {} },
    CTRL: { emit() {}, record() { return 0; }, recordEnd() {}, label: (x) => x, fire() {} }
  });
  for (const f of ['interface/outils-communs.js', 'interface/etat.js', 'interface/midi.js']) {
    vm.runInContext(lire(f), ctx, { filename: f });
  }
  return { ctx, MIDI: vm.runInContext('MIDI', ctx), appels, ST };
}

const dispo = contexteMidi(true, 'natif');
assert.strictEqual(dispo.MIDI.disponible, true);
assert.strictEqual(dispo.MIDI.source, 'natif');
const vus = [];
const desabonner = dispo.MIDI.onNote((e) => vus.push(e));
dispo.MIDI.test.perform({ type: 'note', on: true, pk: 'essai', ch: 1, num: 64, val: 0.8, tg: 1 });
dispo.MIDI.test.perform({ type: 'note', on: false, pk: 'essai', ch: 1, num: 64, val: 0, tg: 1 });
assert.strictEqual(dispo.appels.on, 1);
assert.strictEqual(dispo.appels.off, 1);
assert.strictEqual(vus.length, 2, 'onNote doit recevoir le note-on et le note-off');
assert.strictEqual(vus[0].on, true);
assert.strictEqual(vus[0].piste, 1);
assert.strictEqual(vus[0].note, 64);
assert.strictEqual(vus[0].vel, 0.8);
assert.strictEqual(vus[1].on, false);
desabonner();
dispo.MIDI.test.perform({ type: 'note', on: true, pk: 'essai', ch: 1, num: 65, val: 0.8, tg: 1 });
assert.strictEqual(vus.length, 2, 'un abonné désinscrit ne doit plus recevoir de note');

const sans = contexteMidi(false, null);
assert.strictEqual(sans.MIDI.disponible, false);
assert.strictEqual(sans.MIDI.source, 'aucun');

/* suivi d'horloge : les appels répétés au moteur ne repartent pas à chaque message */
dispo.MIDI.test.onMsg([0xF8], {}, 0);
dispo.MIDI.test.onMsg([0xF8], {}, 0);
assert.strictEqual(dispo.appels.follow, 1, 'suivre l’horloge ne doit être annoncé qu’au changement');
assert.strictEqual(dispo.appels.sync, 1, 'la synchro MIDI ne doit être écrite qu’au changement');
dispo.ST.clockIn = 0;
dispo.MIDI.test.onMsg([0xF8], {}, 0);
assert.strictEqual(dispo.appels.follow, 2);
assert.strictEqual(dispo.appels.sync, 2);

/* transport : quand HORLOGE RECEIVE est actif, FA/FB/FC doivent piloter le moteur */
dispo.ST.clockIn = 2;
dispo.MIDI.test.onMsg([0xFA], {}, 0);
assert.strictEqual(dispo.appels.start, 1, 'FA reçu : TB.ext.start()');
dispo.MIDI.test.onMsg([0xFB], {}, 0);
assert.strictEqual(dispo.appels.cont, 1, 'FB reçu : TB.ext.cont()');
dispo.MIDI.test.onMsg([0xFC], {}, 0);
assert.strictEqual(dispo.appels.stop, 1, 'FC reçu : TB.ext.stop()');
dispo.ST.clockIn = 0;

/* moniteur : rien n'est formaté ni empilé tant qu'il est fermé */
assert.strictEqual(dispo.MIDI.monRev, 0);
dispo.MIDI.test.log('p', 1, 0xB0, 7, 100);
assert.strictEqual(dispo.MIDI.monRev, 0);
dispo.MIDI.setMonitor(true);
dispo.MIDI.test.log('p', 1, 0xB0, 7, 100);
assert.strictEqual(dispo.MIDI.monRev, 1);
dispo.MIDI.setMonitor(false);
dispo.MIDI.test.log('p', 1, 0xB0, 7, 100);
assert.strictEqual(dispo.MIDI.monRev, 1);

/* les consommateurs UI ne testent plus Web MIDI directement */
function walk(dir, liste = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, liste);
    else if (e.name.endsWith('.js')) liste.push(p);
  }
  return liste;
}
const midiDirect = walk(path.join(ROOT, 'interface'))
  .filter((f) => path.relative(ROOT, f) !== path.join('interface', 'midi.js'))
  .filter((f) => /navigator\.requestMIDIAccess/.test(fs.readFileSync(f, 'utf8')));
assert.deepStrictEqual(midiDirect, [], 'un consommateur inspecte encore navigator.requestMIDIAccess');

/* La page RÉGLAGES › MIDI expose la liste et les deux témoins par appareil (données rxDernier/txDernier). */
const pageMidi = lire('interface/ui-reglages.js'), cssMidi = lire('interface/style.css');
for (const attendu of ["class: 'midi-appareils'", "class: 'midi-appareil'", "'APPAREIL CONNECTÉ'", "'MESSAGES REÇUS'", "'MESSAGES ENVOYÉS'", 'd.rxDernier', 'd.txDernier', 'd.rxN', 'd.txN']) {
  assert.ok(pageMidi.includes(attendu), 'page RÉGLAGES › MIDI : ' + attendu + ' manquant');
}
for (const attendu of ['.midi-appareils', '.midi-appareil.actif', '.midi-led', '.midi-nb']) {
  assert.ok(cssMidi.includes(attendu), 'style des appareils MIDI : ' + attendu + ' manquant');
}

/* [ACTIVITÉ MIDI] chaque appareil compte les messages reçus ET envoyés, y compris une horloge F8
   ou une trame de télécommande qui ne passent pas par le routage des notes. */
(async () => {
  const recus = [];
  const entree = { id: 'in-essai', name: 'Clavier essai', state: 'connected' };
  const sortie = {
    id: 'out-essai', name: 'Clavier essai', state: 'connected',
    send(m) { recus.push(Array.from(m)); }
  };
  const t = contexteMidi(true, 'natif', { inputs: new Map([['in-essai', entree]]), outputs: new Map([['out-essai', sortie]]) });
  await t.MIDI.setEnabled(true);
  const D0 = t.MIDI.devices;
  assert.strictEqual(D0.length, 1, 'un appareil connecté doit apparaître dans MIDI.devices');
  const cle = D0[0].key;
  assert.strictEqual(D0[0].rxN, 0); assert.strictEqual(D0[0].txN, 0);

  // Une horloge F8 est absorbée par la branche horloge de onMsg, avant M.act : elle doit pourtant compter comme reçue.
  t.MIDI.test.onMsg([0xF8], t.MIDI.ins[0], 0);
  let d = t.MIDI.devices.find((x) => x.key === cle);
  assert.strictEqual(d.rxN, 1, 'une horloge F8 reçue doit incrémenter le compteur REÇU');
  assert.strictEqual(d.txDernier, -1e9, 'aucun message envoyé pour l’instant');

  // Une trame NRPN canal 15 doit être comptée sans lever, même sans effet sur le moteur.
  const trame = [0xBE, 99, 0, 0xBE, 98, 7, 0xBE, 102, 65, 0xBE, 103, 0, 0xBE, 6, 0, 0xBE, 38, 127];
  for (let i = 0; i < trame.length; i += 3) t.MIDI.test.onMsg(trame.slice(i, i + 3), t.MIDI.ins[0], 0);
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert.strictEqual(d.rxN, 7, 'chaque message de la trame NRPN doit être compté');

  // Envoi : le compteur ENVOYÉ et la date suivent réellement la sortie Web MIDI.
  assert.strictEqual(t.MIDI.envoyer('', [0x90, 60, 100]), 1);
  assert.deepStrictEqual(recus, [[0x90, 60, 100]]);
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert.strictEqual(d.txDernier, 0, 'le message envoyé doit horodater l’indicateur ENVOYÉ');
  assert.strictEqual(d.txN, 1);

  // Un appareil retiré disparaît et son compteur est oublié : un rebranchement repart à zéro.
  entree.state = 'disconnected'; sortie.state = 'disconnected';
  t.MIDI.bind();
  assert.strictEqual(t.MIDI.devices.length, 0);
  entree.state = 'connected'; sortie.state = 'connected';
  t.MIDI.bind();
  d = t.MIDI.devices.find((x) => x.key === cle);
  assert(d && d.rxN === 0 && d.txN === 0, 'rebrancher un appareil doit repartir de compteurs à zéro');

  console.log('✓ tests MIDI : façade, notes simulées, désabonnement, absence d’accès direct et activité par appareil');
})().catch((e) => { console.error(e); process.exitCode = 1; });

/* Deux boîtiers SMC-Mixer distincts portent le même nom exact : l'application doit les
 * garder comme deux appareils (le second reçoit la clé « SMC-Mixer #2 »), pas les fusionner. */
(async () => {
  const a = { id: 'in-SMC-Mixer#0', name: 'SMC-Mixer', state: 'connected' };
  const b = { id: 'in-SMC-Mixer#1', name: 'SMC-Mixer', state: 'connected' };
  const oa = { id: 'out-SMC-Mixer#0', name: 'SMC-Mixer', state: 'connected', send() {} };
  const ob = { id: 'out-SMC-Mixer#1', name: 'SMC-Mixer', state: 'connected', send() {} };
  const t = contexteMidi(true, 'natif', {
    inputs: new Map([[a.id, a], [b.id, b]]),
    outputs: new Map([[oa.id, oa], [ob.id, ob]])
  });
  await t.MIDI.setEnabled(true);
  const smcs = t.MIDI.devices.filter((d) => d.smc);
  assert.strictEqual(smcs.length, 2, 'deux SMC-Mixer de même nom doivent rester deux appareils');
  assert.notStrictEqual(smcs[0].key, smcs[1].key, 'les deux SMC doivent avoir des clés distinctes');
  assert(smcs.some((d) => /#2$/.test(d.key)), 'le second SMC doit être distingué par #2');
  console.log('✓ MIDI : deux SMC-Mixer de même nom restent deux appareils distincts dans l’application');
})().catch((e) => { console.error(e); process.exitCode = 1; });
