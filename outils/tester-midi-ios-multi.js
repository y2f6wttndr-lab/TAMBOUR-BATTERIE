#!/usr/bin/env node
'use strict';
/**
 * Pont MIDI iOS TAMBOUR — plusieurs entrées en même temps (Pi + deux SMC-Mixer).
 * Le plugin natif forké dans plugins/capacitor-midi-device garde toutes les sources
 * ouvertes et joint l'indice de la source à chaque message.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'midi-ios.js'), 'utf8');
const ecouteurs = {};
const ouverts = [];
const envois = [];
const noms = ['Réseau iPad 1', 'SMC-Mixer 1', 'SMC-Mixer 2'];
const plugin = {
  addListener(nom, fn) { ecouteurs[nom] = fn; return Promise.resolve({ remove() { return Promise.resolve(); } }); },
  listMIDIDevices() { return Promise.resolve({ value: noms.slice() }); },
  initConnectionListener() { return Promise.resolve(); },
  openDevice(o) { ouverts.push(o.deviceNumber); return Promise.resolve(); },
  sendMIDIMessage(o) { envois.push(o); return Promise.resolve(); }
};
const navigator = {};
const window = { Capacitor: { isNativePlatform() { return true; }, Plugins: { CapacitorMIDIDevice: plugin }, PluginHeaders: [] } };
const ctx = vm.createContext({ window, navigator, console, Date, performance: { now: () => Date.now() }, setTimeout, clearTimeout, Promise, Uint8Array, Map });
vm.runInContext(src, ctx, { filename: 'midi-ios.js' });

(async () => {
  const access = await navigator.requestMIDIAccess();
  await new Promise((r) => setTimeout(r, 20));
  const entrees = Array.from(access.inputs.values());
  assert.strictEqual(entrees.length, 3);
  const recus = { 0: [], 1: [], 2: [] };
  entrees.forEach((p, i) => { p.onmidimessage = (ev) => recus[i].push(Array.from(ev.data)); });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepStrictEqual(ouverts.slice().sort(), [0, 1, 2], 'les trois entrées doivent être ouvertes, pas une seule');
  const ev = (device, data) => ecouteurs.MIDI_MSG_EVENT({ type: 'SystemMessage', data, device });

  // Les trois entrées restent actives EN MÊME TEMPS et chaque message revient à la bonne.
  ev(0, [0xF8]); ev(1, [0x90, 60, 100]); ev(2, [0xB0, 16, 1]);
  assert.deepStrictEqual(recus, { 0: [[0xF8]], 1: [[0x90, 60, 100]], 2: [[0xB0, 16, 1]] }, 'attribution par source');
  // Un SMC très actif ne coupe plus le flux du Pi.
  for (let i = 0; i < 50; i++) ev(1, [0xB0, 16, i % 2 ? 1 : 65]);
  const tmc = [0xF0, 0x7D, 0x54, 0x4D, 0x43, 0x31, 0x3D, 0x31, 0xF7];
  ev(0, tmc);
  assert.deepStrictEqual(recus[0].slice(-1), [tmc], 'le Pi reçoit toujours après les SMC');
  // Même si le natif attribue à tort un message de surface à l'entrée réseau, le contenu le renvoie au SMC.
  ev(0, [0x90, 64, 99]);
  assert.deepStrictEqual(recus[2].slice(-1), [[0x90, 64, 99]], 'message SMC mal numéroté -> une entrée SMC');
  assert.deepStrictEqual(recus[0].slice(-1), [tmc], 'l\'entrée réseau ne reçoit pas le message SMC');
  // Parseurs séparés : un début de SysEx laissé en suspens par le Pi ne perturbe pas les SMC.
  ev(0, [0xF0, 0x7D, 0x54]);
  ev(1, [0x90, 62, 110]);
  ev(0, [0x4D, 0x43, 0x31, 0x3D, 0x31, 0xF7]);
  assert.deepStrictEqual(recus[0].slice(-1), [[0xF0, 0x7D, 0x54, 0x4D, 0x43, 0x31, 0x3D, 0x31, 0xF7]]);
  assert.deepStrictEqual(recus[1].slice(-1), [[0x90, 62, 110]]);
  // Les sorties gardent l'indice d'origine (celui qui pilote correctement les voyants du SMC).
  const sortie = access.outputs.get('out-SMC-Mixer 2#2');
  sortie.send([0x90, 60, 0]);
  await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(envois.length, 1);
  assert.strictEqual(envois[0].deviceNumber, 2);
  // Un numéro de source inconnu ne doit jamais faire tomber le message dans le vide :
  // repli sur la dernière entrée ouverte avec écouteur, comme avant le fork.
  ev(99, [0x90, 1, 1]);
  assert.deepStrictEqual(recus[2].slice(-1), [[0x90, 1, 1]], 'repli sur la dernière entrée ouverte');
  assert.deepStrictEqual(recus[0].slice(-1), [[0xF0, 0x7D, 0x54, 0x4D, 0x43, 0x31, 0x3D, 0x31, 0xF7]], 'le Pi reste intact');
  console.log('✓ pont MIDI iOS : Pi + deux SMC-Mixer ouverts ensemble, attribution par contenu');
})().catch((e) => { console.error(e); process.exit(1); });
