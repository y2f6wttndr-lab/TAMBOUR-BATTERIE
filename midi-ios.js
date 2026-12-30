/*
 * midi-ios.js — Web MIDI pour TAMBOUR dans l'app iOS (Capacitor 8)
 *
 * Safari et toutes les WebViews iOS n'ont pas Web MIDI. Ce fichier recrée
 * navigator.requestMIDIAccess() par-dessus le module natif
 * @eugabrielsilva/capacitor-midi-device (CoreMIDI), pour que le code MIDI
 * de TAMBOUR (MIDI learn, SMC-Mixer) fonctionne sans modification.
 *
 *  - Dans Chrome / Edge (Web MIDI natif) : ne fait rien.
 *  - Dans l'app iOS : installe le remplaçant.
 *
 * À charger AVANT les scripts de TAMBOUR :
 *   <script src="midi-ios.js"></script>
 *
 * Diagnostic : window.TambourMIDI.log (tableau de messages)
 *
 * Limites connues (dues au module natif) :
 *  - le module natif TAMBOUR (plugins/capacitor-midi-device, fork local) donne
 *    désormais l'entrée d'origine de chaque message ; plusieurs entrées restent
 *    ouvertes en même temps (Pi + SMC-Mixer + autres) ;
 *  - le module ne liste que les entrées : les sorties sont supposées
 *    dans le même ordre (cas du SMC-Mixer, qui a une entrée et une sortie) ;
 *  - le SysEx complet est transmis (nécessaire au profil Mackie étendu du nouveau pupitre Pi).
 */
(function () {
  'use strict';

  var T = (window.TambourMIDI = window.TambourMIDI || {});
  T.log = T.log || [];
  T.version = '1.0';
  function note(msg) {
    T.log.push(new Date().toISOString().slice(11, 19) + ' ' + msg);
    if (T.log.length > 80) T.log.shift();
    if (typeof T.onlog === 'function') { try { T.onlog(msg); } catch (e) { if (globalThis.journal && globalThis.journal.avertir) globalThis.journal.avertir('midi-ios', e); } }
  }

  // Session audio "lecture" : le son n'est pas coupé par le mode silencieux.
  try {
    if (navigator.audioSession && 'type' in navigator.audioSession) {
      navigator.audioSession.type = 'playback';
      note('Session audio : playback');
    }
  } catch (e) { if (globalThis.journal && globalThis.journal.avertir) globalThis.journal.avertir('midi-ios', e); }

  if (typeof navigator.requestMIDIAccess === 'function') {
    T.mode = 'natif';
    note('Web MIDI natif présent, pont inactif');
    return;
  }

  var Cap = window.Capacitor;
  var isNative = !!Cap && (
    (typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform()) ||
    Cap.isNative === true ||
    Cap.platform === 'ios' ||
    (typeof Cap.getPlatform === 'function' && Cap.getPlatform() === 'ios')
  );
  if (!isNative) {
    T.mode = 'aucun';
    note('Ni Web MIDI ni app native : MIDI indisponible');
    return;
  }

  /* ---------- Accès au module natif ---------- */

  function findPluginName() {
    var i, names = [];
    var headers = Cap.PluginHeaders || [];
    for (i = 0; i < headers.length; i++) names.push(headers[i].name);
    if (Cap.Plugins) names = names.concat(Object.keys(Cap.Plugins));
    for (i = 0; i < names.length; i++) {
      if (/midi/i.test(names[i])) return names[i];
    }
    note('Modules natifs vus : ' + (names.join(', ') || '(aucun)'));
    return null;
  }

  function makePlugin(name) {
    var p = Cap.Plugins && Cap.Plugins[name];
    if (p && typeof p.listMIDIDevices === 'function') return p;
    if (typeof Cap.registerPlugin === 'function') return Cap.registerPlugin(name);
    if (typeof Cap.nativePromise === 'function') {
      // Appel direct du pont natif (sans @capacitor/core).
      var call = function (method) {
        return function (opts) { return Cap.nativePromise(name, method, opts || {}); };
      };
      return {
        listMIDIDevices: call('listMIDIDevices'),
        openDevice: call('openDevice'),
        sendMIDIMessage: call('sendMIDIMessage'),
        initConnectionListener: call('initConnectionListener'),
        addListener: function (eventName, fn) {
          var id = Cap.nativeCallback(name, 'addListener', { eventName: eventName }, fn);
          return Promise.resolve({
            remove: function () {
              return Promise.resolve(id).then(function (cid) {
                return Cap.nativePromise(name, 'removeListener', { callbackId: cid, eventName: eventName });
              });
            }
          });
        }
      };
    }
    return null;
  }

  var pluginName = findPluginName();
  var plugin = pluginName ? makePlugin(pluginName) : null;
  T.pluginName = pluginName;
  if (!plugin) {
    T.mode = 'erreur';
    note('Module MIDI natif introuvable');
    navigator.requestMIDIAccess = function () {
      return Promise.reject(new Error('Module MIDI natif introuvable'));
    };
    return;
  }
  T.plugin = plugin;
  T.mode = 'pont';
  note('Module MIDI : ' + pluginName);

  /* ---------- Petit EventTarget ---------- */

  function Emitter() { this._ls = {}; }
  Emitter.prototype.addEventListener = function (type, fn) {
    (this._ls[type] = this._ls[type] || []).push(fn);
    if (type === 'midimessage' && this._wantOpen) this._wantOpen();
  };
  Emitter.prototype.removeEventListener = function (type, fn) {
    var l = this._ls[type]; if (!l) return;
    var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
  };
  Emitter.prototype.dispatchEvent = function (ev) {
    var self = this, l = (this._ls[ev.type] || []).slice();
    ev.target = ev.currentTarget = self;
    var h = self['on' + ev.type];
    if (typeof h === 'function') { try { h.call(self, ev); } catch (e) { console.error(e); } }
    l.forEach(function (fn) { try { fn.call(self, ev); } catch (e) { console.error(e); } });
    return true;
  };
  Emitter.prototype._hasMidiListener = function () {
    return typeof this._onmidi === 'function' || (this._ls.midimessage || []).length > 0;
  };

  /* ---------- Ports ---------- */

  // Identifiant unique par source/destination : deux SMC-Mixer distincts portent le même nom
  // (les deux s'appellent « SMC-Mixer ») mais ont deux indices natifs différents. C'est l'app
  // qui sépare ensuite les doublons par leur nom (« SMC-Mixer #2 »).
  function portKey(kind, name, index) { return kind + '-' + name + '#' + index; }
  function makeInput(name, index) {
    var port = new Emitter();
    port.id = portKey('in', name, index);
    port.name = name;
    port.manufacturer = '';
    port.version = '';
    port.type = 'input';
    port.state = 'connected';
    port.connection = 'closed';
    port.index = index;
    port._onmidi = null;
    Object.defineProperty(port, 'onmidimessage', {
      get: function () { return this._onmidi; },
      set: function (fn) { this._onmidi = fn; if (fn) openInput(this); },
      enumerable: true
    });
    port._wantOpen = function () { openInput(port); };
    port.open = function () { return openInput(port).then(function () { return port; }); };
    port.close = function () { port.connection = 'closed'; return Promise.resolve(port); };
    return port;
  }

  function makeOutput(name, index) {
    var port = new Emitter();
    port.id = portKey('out', name, index);
    port.name = name;
    port.manufacturer = '';
    port.version = '';
    port.type = 'output';
    port.state = 'connected';
    port.connection = 'open';
    port.index = index;
    port.send = function (data, timestamp) {
      var bytes = Array.prototype.slice.call(data, 0);
      var doSend = function () {
        if (port.state !== 'connected') return;
        plugin.sendMIDIMessage({ data: bytes, deviceNumber: port.index })
          .catch(function (e) { note('Erreur envoi ' + port.name + ' : ' + (e && e.message)); });
      };
      var delay = timestamp ? timestamp - performance.now() : 0;
      if (delay > 1) setTimeout(doSend, delay); else doSend();
    };
    port.clear = function () {};
    port.open = function () { return Promise.resolve(port); };
    port.close = function () { return Promise.resolve(port); };
    return port;
  }

  /* ---------- MIDIAccess ---------- */

  var access = new Emitter();
  access.inputs = new Map();
  access.outputs = new Map();
  access.sysexEnabled = false;
  T.access = access;

  var opened = [];       // entrées demandées par l'appli
  var openChain = Promise.resolve();
  var pendingFlush = null;

  // Ordre d'ouverture déterministe (virtuelles d'abord). Le module natif TAMBOUR
  // garde désormais TOUTES les sources connectées simultanément.
  function isVirtual(name) { return /network|réseau|session|virtual|iac/i.test(name) ? 1 : 0; }
  function sortOpened() {
    opened.sort(function (a, b) { return isVirtual(b.name) - isVirtual(a.name); });
  }

  // Les demandes d'ouverture faites dans la même boucle (ex.
  // inputs.forEach(i => i.onmidimessage = f)) sont regroupées puis
  // exécutées dans l'ordre trié.
  function openInput(port) {
    if (opened.indexOf(port) < 0) opened.push(port);
    sortOpened();
    if (!pendingFlush) {
      pendingFlush = new Promise(function (resolve) {
        setTimeout(function () { pendingFlush = null; resolve(flushOpen()); }, 0);
      });
    }
    return pendingFlush;
  }

  function flushOpen() {
    opened.forEach(function (p) {
      if (p._nativeOpen) return;
      p._nativeOpen = true;
      openChain = openChain.then(function () {
        if (p.state !== 'connected') return;
        return plugin.openDevice({ deviceNumber: p.index }).then(function () {
          p.connection = 'open';
          note('Entrée ouverte : ' + p.name + ' (#' + p.index + ')');
        });
      }).catch(function (e) {
        p._nativeOpen = false;
        note('Erreur ouverture ' + p.name + ' : ' + (e && e.message));
      });
    });
    return openChain;
  }

  // Après un branchement/débranchement, les numéros changent : on rouvre tout.
  function reopenAll() {
    opened.forEach(function (p) { p._nativeOpen = false; });
    paquets.clear();
    if (opened.length) openInput(opened[0]);
  }

  function syncPorts(names) {
    names = names || [];
    var changed = [];
    var wanted = Object.create(null);
    names.forEach(function (name, i) {
      var inId = portKey('in', name, i);
      wanted[inId] = true;
      var inp = access.inputs.get(inId);
      if (!inp) {
        inp = makeInput(name, i);
        access.inputs.set(inp.id, inp);
        changed.push(inp);
      } else {
        inp.index = i;
        if (inp.state !== 'connected') { inp.state = 'connected'; changed.push(inp); }
      }
      if (T.outputsMirrorInputs !== false) {
        var outId = portKey('out', name, i);
        wanted[outId] = true;
        var out = access.outputs.get(outId);
        if (!out) {
          out = makeOutput(name, i);
          access.outputs.set(out.id, out);
          changed.push(out);
        } else {
          out.index = i;
          if (out.state !== 'connected') { out.state = 'connected'; changed.push(out); }
        }
      }
    });
    [access.inputs, access.outputs].forEach(function (map) {
      Array.from(map.values()).forEach(function (p) {
        if (!wanted[p.id]) {
          p.state = 'disconnected';
          p.connection = 'closed';
          map.delete(p.id);
          changed.push(p);
        }
      });
    });
    opened = opened.filter(function (p) { return p.state === 'connected'; });
    changed.forEach(function (p) {
      var ev = { type: 'statechange', port: p };
      access.dispatchEvent(ev);
      p.dispatchEvent({ type: 'statechange', port: p });
    });
    return changed.length;
  }

  /* ---------- Messages entrants ---------- */

  var TYPES = {
    noteoff: 0x80, noteon: 0x90, polyaftertouch: 0xa0, controlchange: 0xb0,
    programchange: 0xc0, channelaftertouch: 0xd0, pitchbend: 0xe0
  };

  function toBytes(m) {
    if (!m) return null;
    if (m.data && m.data.length) return Uint8Array.from(m.data);
    var t = TYPES[String(m.type || '').toLowerCase()];
    if (t === undefined) return null;
    var ch = ((m.channel || 1) - 1) & 15;
    var s = t | ch;
    switch (t) {
      case 0x80: case 0x90: return Uint8Array.of(s, m.note & 127, m.velocity & 127);
      case 0xa0: return Uint8Array.of(s, m.note & 127, m.pressure & 127);
      case 0xb0: return Uint8Array.of(s, m.controller & 127, m.value & 127);
      case 0xc0: return Uint8Array.of(s, m.program & 127);
      case 0xd0: return Uint8Array.of(s, m.pressure & 127);
      case 0xe0: { var v = (m.pitchBend | 0) + 8192; return Uint8Array.of(s, v & 127, (v >> 7) & 127); }
    }
    return null;
  }

  // Le module ne dit pas de quelle entrée vient le message : on le remet
  // UNE seule fois, à la dernière entrée ouverte qui a un écouteur.
  //
  // Un paquet CoreMIDI peut contenir PLUSIEURS messages : surtout le flux
  // d'horloge (F8 F8 …), avec le FA/FC (départ/arrêt) glissé dans le même
  // paquet. Web MIDI délivre toujours UN message par événement ; sans ce
  // découpage, midi.js ne lisait que le premier octet (F8) et perdait le
  // START/STOP qui suivait. On refait donc le travail d'un parseur MIDI.
  var paquet = { enCours: null, attendus: 0, dernier: 0, sysex: false, sysexData: [] };
  var paquetSansSource = paquet;
  var paquets = new Map();       // un analyseur par entrée : Pi et SMC ne se mélangent plus

  function viderMessage() { paquet.enCours = null; paquet.attendus = 0; }

  var sourceMessage = null;
  function estSmcNom(nom) { return /smc/i.test(String(nom || '')); }
  function estReseauNom(nom) { return isVirtual(nom) && !estSmcNom(nom); }
  function emettreMessage(bytes, deviceNumber) {
    var target = null, ecoute = [];
    for (var k = 0; k < opened.length; k++) if (opened[k].state === 'connected' && opened[k]._hasMidiListener()) ecoute.push(opened[k]);
    if (!ecoute.length) return;
    var d = deviceNumber === undefined ? sourceMessage : deviceNumber;
    if (typeof d === 'number' && d >= 0) {
      for (var j = 0; j < ecoute.length; j++) if (ecoute[j].index === d) { target = ecoute[j]; break; }
    }
    // [ROUTAGE PAR CONTENU] quand le numéro natif est absent ou ne colle pas :
    //  - les SysEx (dont le Mackie étendu du Pi) vont à une entrée réseau/virtuelle non SMC ;
    //  - les messages de surface (pitch bend, CC, notes) vont à une entrée SMC.
    // C'est ce qui permet au Pi et au SMC de fonctionner ensemble sans se les attribuer à tort.
    var sysex = bytes && bytes.length && bytes[0] === 0xF0;
    var smcs = ecoute.filter(function (p) { return estSmcNom(p.name); });
    var reseaux = ecoute.filter(function (p) { return estReseauNom(p.name); });
    if (sysex) {
      if (!target || !estReseauNom(target.name)) target = reseaux.length ? reseaux[reseaux.length - 1] : null;
    } else if (smcs.length && bytes && bytes[0] < 0xF8) {
      if (!target || !estSmcNom(target.name)) target = (typeof d === 'number' && smcs.filter(function (p) { return p.index === d; })[0]) || smcs[smcs.length - 1];
    }
    // Dernier filet : ne jamais laisser tomber un message ; reprendre la dernière entrée qui écoute.
    if (!target) target = ecoute[ecoute.length - 1];
    if (!target) return;
    target.dispatchEvent({ type: 'midimessage', data: bytes, timeStamp: performance.now(), receivedTime: performance.now() });
  }

  function longueurMessage(status) {
    if (status >= 0xF0) {
      if (status === 0xF1 || status === 0xF3) return 1;
      if (status === 0xF2) return 2;
      return 0;                       // F6 et les statuts sans donnée sont émis seuls
    }
    var h = status & 0xF0;
    return (h === 0xC0 || h === 0xD0) ? 1 : 2;
  }

  // Octet par octet, comme le veut la norme MIDI : un message réel (F8…FF) peut
  // s'intercaler entre le statut et les données d'un message de canal, et un
  // message peut continuer dans le paquet suivant.
  function decoderOctets(bytes) {
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      // horloge, FA, FB, FC… : un octet, toujours entier, même au milieu d'un autre message
      if (b >= 0xF8) { emettreMessage(Uint8Array.of(b)); continue; }
      // [MACKIE ÉTENDU] le SysEx complet est transmis à l'application (et non plus ignoré) : le profil du nouveau
      // pupitre Pi l'utilise. Un SysEx inconnu reste sans effet en aval ; plusieurs paquets peuvent le poursuivre.
      if (paquet.sysex) {
        if (b === 0xF7) { paquet.sysex = false; emettreMessage(Uint8Array.from([0xF0].concat(paquet.sysexData, [0xF7]))); paquet.sysexData = []; }
        else if (b < 0x80) paquet.sysexData.push(b);
        continue;
      }
      if (b === 0xF0) { paquet.sysex = true; paquet.sysexData = []; viderMessage(); paquet.dernier = 0; continue; }
      if (b >= 0x80) {
        if (b >= 0xF0) paquet.dernier = 0;           // un statut système commun annule le running status
        else paquet.dernier = b;
        var len = longueurMessage(b);
        if (!len) {
          paquet.enCours = null; paquet.attendus = 0;
          if (b === 0xF6) emettreMessage(Uint8Array.of(b));
          continue;
        }
        paquet.enCours = [b]; paquet.attendus = len + 1; continue;
      }
      // octet de données
      if (!paquet.enCours) {
        if (!paquet.dernier) continue;               // donnée orpheline : rien à qui l'attacher
        paquet.enCours = [paquet.dernier];
        paquet.attendus = longueurMessage(paquet.dernier) + 1;
      }
      paquet.enCours.push(b);
      if (paquet.enCours.length >= paquet.attendus) {
        emettreMessage(Uint8Array.from(paquet.enCours));
        paquet.enCours = null; paquet.attendus = 0;
      }
    }
  }

  function onNativeMessage(m) {
    var bytes = toBytes(m);
    if (!bytes) return;
    T.received = (T.received || 0) + 1;
    var dev = typeof m.device === 'number' ? m.device : null;
    sourceMessage = dev;
    if (dev !== null) {
      var etat = paquets.get(dev);
      if (!etat) { etat = { enCours: null, attendus: 0, dernier: 0, sysex: false, sysexData: [] }; paquets.set(dev, etat); }
      paquet = etat;
    } else {
      paquet = paquetSansSource;
    }
    decoderOctets(bytes);
    sourceMessage = null;
  }

  /* ---------- Démarrage ---------- */

  var ready = null;
  function start() {
    if (ready) return ready;
    ready = Promise.resolve()
      .then(function () { return plugin.addListener('MIDI_MSG_EVENT', onNativeMessage); })
      .then(function () {
        return plugin.addListener('MIDI_CON_EVENT', function (r) {
          note('Changement de connexion');
          if (syncPorts(r && r.value)) reopenAll();
        });
      })
      .then(function () {
        if (typeof plugin.initConnectionListener === 'function') {
          return plugin.initConnectionListener().catch(function (e) {
            note('initConnectionListener : ' + (e && e.message));
          });
        }
      })
      .then(function () { return plugin.listMIDIDevices(); })
      .then(function (r) {
        var names = (r && r.value) || [];
        note('Entrées : ' + (names.join(', ') || '(aucune)'));
        syncPorts(names);
        return access;
      })
      .catch(function (e) {
        note('Erreur démarrage : ' + (e && e.message));
        ready = null;
        throw e;
      });
    return ready;
  }

  T.refresh = function () {
    return plugin.listMIDIDevices().then(function (r) {
      if (syncPorts(r && r.value)) reopenAll();
      return access;
    });
  };
  // Pour forcer l'écoute d'une seule entrée (si le module n'en gère qu'une).
  T.openOnly = function (index) {
    return plugin.openDevice({ deviceNumber: index }).then(function () {
      note('Entrée forcée : #' + index);
    });
  };

  navigator.requestMIDIAccess = function (options) {
    if (options && options.sysex) note('SysEx demandé : non pris en charge');
    return start();
  };

  note('Pont Web MIDI iOS installé');
})();
