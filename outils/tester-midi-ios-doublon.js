#!/usr/bin/env node
'use strict';
/**
 * Pont MIDI iOS TAMBOUR — deux boîtiers SMC-Mixer distincts portent le même nom.
 * Le pont doit déclarer deux ports (identifiants uniques par indice natif) pour que
 * l'application les traite comme deux appareils au lieu d'un seul en miroir.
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
const noms = ['SMC-Mixer', 'SMC-Mixer'];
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
  assert.strictEqual(entrees.length, 2, 'deux SMC-Mixer de même nom doivent donner deux entrées');
  assert.notStrictEqual(entrees[0].id, entrees[1].id, 'les identifiants de port doivent être uniques');
  const recus = [[], []];
  entrees.forEach((p, i) => { p.onmidimessage = (ev) => recus[i].push(Array.from(ev.data)); });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepStrictEqual(ouverts.slice().sort(), [0, 1], 'les deux sources natives doivent être ouvertes');
  const ev = (device, data) => ecouteurs.MIDI_MSG_EVENT({ type: 'SystemMessage', data, device });
  ev(0, [0xB0, 16, 1]);
  ev(1, [0xB0, 16, 65]);
  assert.deepStrictEqual(recus, [[[0xB0, 16, 1]], [[0xB0, 16, 65]]], 'chaque message doit rester sur son SMC');
  const sorties = Array.from(access.outputs.values());
  assert.strictEqual(sorties.length, 2, 'deux sorties distinctes');
  sorties[0].send([0x90, 60, 0]);
  sorties[1].send([0x90, 60, 0]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual(envois.map((e) => e.deviceNumber), [0, 1], 'chaque sortie doit viser son SMC');
  console.log('✓ pont MIDI iOS : deux SMC-Mixer de même nom restent deux entrées/sorties distinctes');
})().catch((e) => { console.error(e); process.exit(1); });
