/* TAMBOUR·5 — interface : LINK TAMBOUR (v7, liaison directe entre iPad TAMBOUR).
 *
 * Pourquoi pas Ableton Link ici : LinkKit ne parle qu'en IP multicast (224.76.78.75:20808),
 * qui exige depuis iPadOS 14 l'entitlement Apple com.apple.developer.networking.multicast.
 * Une IPA re-signée avec un Apple ID ordinaire ne l'obtient pas : LinkKit reste muet.
 * TAMBOUR utilise donc son propre transport de session : Bonjour + UDP unicast
 * (TambourLinkLocal.swift), qui ne demande que l'autorisation « Réseau local ».
 *
 * La page montre toujours trois choses : LINK TAMBOUR (ON/OFF), SYNC START/STOP, APPAREILS
 * CONNECTÉS. Le protocole partage le tempo (dernière modification gagnante), une grille de
 * temps à 16 temps et, si SYNC START/STOP est activé, ▶ et ■.
 *
 * [VERROU RAPIDE] La grille suit le iPad en lecture qui a lancé la session (référence
 * annoncée dans chaque message, la plus petite en cas de démarrages simultanés). Quand CE
 * iPad devient la référence, sa grille est recalée sur son transport : plus de poursuite
 * d'une phase arbitraire au départ. Pendant la pré-lecture (les 80 ms avant le premier son),
 * un écart de phase connu est rattrapé par un seul décalage, sans altérer le tempo audible.
 * Ensuite la correction reste fine et bornée. La phase de la référence est rapportée au
 * présent avec l'âge monotone `_ageMs` mesuré par le transport natif (même horloge locale
 * que la réception, donc insensible aux écarts d'heure murale entre iPad) + la latence
 * typique du Wi-Fi local. Les iPad n'ont pas besoin d'avoir le même timeOrigin.
 * Le décalage (ms) règle en plus la latence propre à chaque iPad.
 * Sur PC (Chrome), le module natif n'existe pas : LINK reste « indisponible ici ».
 * Réglages : RÉGLAGES › SYNCHRO. Le voyant de l'afficheur BPM montre LINK et le nombre d'appareils.
 * Licence : GPL-3.0 (voir CREDITS.md).
 */
const LINK = (() => {
  'use strict';
  const P = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TambourNatif) || window.TAMBOUR_LINK_ESSAI || null;
  const GRID = 16;   // cycle commun aux quanta 4, 8 et 16 temps
  // Délai typique d'un petit datagramme LINK entre deux iPad du même Wi-Fi (quelques ms,
  // gigue ~1–5 ms). Ajouté à l'âge de réception pour viser la phase de la source MAINTENANT.
  const LATENCE_LINK_MS = 3;
  const L = { on: false, st: null, quantum: 4, offset: 0, err: '', busy: false };
  let lienVoulu = true, startStopVoulu = false;
  try {
    const o = JSON.parse(STORE.lireTexte('tambour5.link') || '{}');
    L.quantum = o.quantum || 4; L.offset = o.offset || 0;
    if (o.on === false) lienVoulu = false;
    if (o.ss === true) startStopVoulu = true;
  } catch (e) { /* rien */ }
  const keep = () => { try { STORE.ecrireTexte('tambour5.link', JSON.stringify({ quantum: L.quantum, offset: L.offset, on: lienVoulu, ss: startStopVoulu })); } catch (e) { /* rien */ } };
  const wrap = (x, q) => { x = ((x % q) + q) % q; return x > q / 2 ? x - q : x; };
  const phase16 = (x) => { x = ((x % GRID) + GRID) % GRID; return x; };
  const newer = (n, by, nRef, byRef) => n > nRef || (n === nRef && String(by) > String(byRef));
  const errText = (e) => String((e && e.message) || e || 'ERREUR INCONNUE');
  // Heure murale haute résolution, uniquement pour le champ `tw` du protocole (compatibilité
  // avec les anciens pairs). Elle n'est plus utilisée pour comparer la phase entre iPad :
  // d'un iPad à l'autre, performance.timeOrigin peut être décalé de plusieurs dizaines de ms.
  const horlogeMurale = (tPerf) => (Number.isFinite(performance.timeOrigin) && performance.timeOrigin > 0
    ? performance.timeOrigin + tPerf : Date.now());

  // ---- état de session (le transport natif ne fait que convoyer les messages) ----
  const R = {
    id: '', running: false, error: '', peers: [], leader: '',
    // grille de la référence (0 à 15 temps) et horloge locale de cette grille
    grid: 0, gridBpm: 0, lastTick: 0, lastPlaying: false,
    // événements horodatés par un compteur de Lamport : (n, by) départage les égalités
    tempo: { n: 0, by: '', bpm: 120 },
    play: { n: 0, by: '', playing: false },
    startStop: startStopVoulu, appliedTo: null, appliedAt: 0,
  };
  let boucle = 0, generation = 0;

  function resetSession(id) {
    R.id = id || R.id;
    R.tempo = { n: 0, by: R.id, bpm: TB.S.bpm };
    R.play = { n: 0, by: R.id, playing: !!TB.playing };
    R.gridBpm = TB.S.bpm;
    const b = TB.transport.beat();
    R.grid = phase16(b == null ? 0 : b);
    R.lastTick = performance.now();
    R.lastPlaying = !!TB.playing;
    R.appliedTo = null; R.peers = []; R.leader = '';
    R.startStop = startStopVoulu; R.running = true; R.error = '';
  }
  function etatEteint() {
    return { active: true, enabled: false, connected: false, peers: 0, tempo: TB.S.bpm, phase: R.grid % L.quantum,
      playing: !!TB.playing, startStop: R.startStop, quantum: L.quantum, hostMs: performance.now() };
  }
  function validPeer(p) {
    return !!p && typeof p.id === 'string' && p.id.length > 0 && p.id !== R.id
      && Number.isFinite(p.tn) && typeof p.tb === 'string' && Number.isFinite(p.tv) && p.tv >= 20 && p.tv <= 420
      && Number.isFinite(p.gp) && Number.isFinite(p.pn) && typeof p.pb === 'string' && (p.pv === 0 || p.pv === 1)
      && (p.ss === 0 || p.ss === 1) && Number.isFinite(p._ageMs)
      && Number.isFinite(p.tw) && (p.pl === 0 || p.pl === 1) && typeof p.rf === 'string';
  }

  async function tick() {
    if (L.busy) return;
    const p = P();
    if (!p || !p.localLinkPoll || !p.localLinkSend) { TB.sync.set('link', false); return; }
    L.busy = true;
    const g = generation;
    try {
      if (!L.on) { L.st = etatEteint(); TB.sync.set('link', false); R.lastPlaying = !!TB.playing; return; }
      let polled;
      try { polled = await p.localLinkPoll(); } catch (e) { if (g === generation) L.err = errText(e); return; }
      if (g !== generation || !L.on || !polled) return;
      if (R.id && polled.id && R.id !== polled.id) return;   // ancien transport : on attend le nouveau
      if (!R.id && typeof polled.id === 'string') {
        R.id = polled.id; R.tempo.by = R.tempo.by || R.id; R.play.by = R.play.by || R.id;
      }
      R.running = !!polled.running;
      R.error = typeof polled.error === 'string' ? polled.error : '';
      const peers = [];
      if (Array.isArray(polled.peers)) for (const raw of polled.peers) {
        if (validPeer(raw)) { raw.gp = phase16(raw.gp); peers.push(raw); }
      }
      R.peers = peers;
      const now = performance.now();

      // ---- 1. grille : intègre le temps écoulé (pas de dérive due aux timers) ----
      let dt = (now - R.lastTick) / 1000; if (!(dt > 0)) dt = 0;
      R.grid = phase16(R.grid + dt * R.gridBpm / 60);
      R.lastTick = now;

      // ---- 2. tempo : la modification la plus récente (Lamport) gagne, chacun la relaie ----
      let maxTN = R.tempo.n, bestT = { n: R.tempo.n, by: R.tempo.by, bpm: R.tempo.bpm };
      for (const q of peers) {
        if (q.tn > maxTN) maxTN = q.tn;
        if (newer(q.tn, q.tb, bestT.n, bestT.by)) bestT = { n: q.tn, by: q.tb, bpm: q.tv };
      }
      const bpmHere = +TB.S.bpm;
      if (Math.abs(bpmHere - R.tempo.bpm) > 0.004) {
        // changement fait ici (molette, tap, MIDI…) : nouveau numéro, prioritaire sur ce qu'on connaît
        R.tempo = { n: maxTN + 1, by: R.id, bpm: bpmHere };
      } else if (newer(bestT.n, bestT.by, R.tempo.n, R.tempo.by)) {
        R.tempo = bestT;
      }
      if (Math.abs(+TB.S.bpm - R.tempo.bpm) > 0.004) {
        try { TB.setBpm(R.tempo.bpm); } catch (e) { L.err = errText(e); }
      }
      R.gridBpm = R.tempo.bpm;

      // ---- 3. lecture / arrêt partagés, seulement si SYNC START/STOP est activé ----
      const playingNow = !!TB.playing;
      const aDemarre = playingNow && !R.lastPlaying;
      if (playingNow !== R.lastPlaying) {
        R.lastPlaying = playingNow;
        if (R.startStop) {
          if (R.appliedTo !== null && playingNow === R.appliedTo) {
            R.appliedTo = null;   // c'est la fin de l'ordre reçu : surtout ne pas le réémettre
          } else {
            let maxPN = R.play.n;
            for (const q of peers) if (q.ss && q.pn > maxPN) maxPN = q.pn;
            R.play = { n: maxPN + 1, by: R.id, playing: playingNow };
            R.appliedTo = null;
          }
        }
      }
      if (R.startStop) {
        let bestP = { n: R.play.n, by: R.play.by, playing: !!R.play.playing };
        for (const q of peers) {
          if (q.ss && newer(q.pn, q.pb, bestP.n, bestP.by)) bestP = { n: q.pn, by: q.pb, playing: !!q.pv };
        }
        R.play = bestP;
        if (bestP.playing !== !!TB.playing) {
          const t = performance.now();
          if (R.appliedTo !== bestP.playing || t - R.appliedAt > 2000) {
            R.appliedTo = bestP.playing; R.appliedAt = t;
            try { CTRL.fire(bestP.playing ? 'play' : 'stop'); } catch (e) { L.err = errText(e); }
          }
        } else { R.appliedTo = null; R.lastPlaying = !!TB.playing; }
      } else { R.appliedTo = null; R.lastPlaying = !!TB.playing; }

      // ---- 4. référence de phase : le iPad qui a lancé la lecture, pas une grille au hasard.
      // Chaque appareil en lecture annonce sa référence (rf). On prend la plus petite annoncée
      // parmi ceux qui jouent : un nouvel arrivant suit celle du groupe, un démarrage
      // simultané converge vers la même, et si la référence s'arrête le groupe se réorganise.
      const joue = !!TB.playing;
      const joueurs = new Set();
      if (joue) joueurs.add(R.id);
      for (const q of peers) if (q.pl === 1) joueurs.add(q.id);
      const claims = [];
      if (joue && joueurs.has(R.leader)) claims.push(R.leader);
      for (const q of peers) if (q.pl === 1 && typeof q.rf === 'string' && joueurs.has(q.rf)) claims.push(q.rf);
      let ref = '';
      if (claims.length) { claims.sort(); ref = claims[0]; }
      else if (joue) ref = R.id;
      const ancienRef = R.leader, refChange = ref !== ancienRef;
      R.leader = ref;
      const bAuDepart = TB.transport.beat();
      // La référence devient ce iPad : sa grille est SA position réelle (début de lecture :
      // la grille repart donc de zéro avec le transport, au lieu de poursuivre une horloge libre).
      if (ref === R.id && joue && bAuDepart != null && (refChange || aDemarre)) R.grid = phase16(bAuDepart);

      let src = null;
      if (ref && ref !== R.id) for (const q of peers) if (q.id === ref) src = q;

      // ---- 5. publier notre dernier état (le receveur remplace par le plus récent) ----
      const message = {
        tw: horlogeMurale(now), pl: joue ? 1 : 0, rf: ref,
        tn: R.tempo.n, tb: R.tempo.by, tv: R.tempo.bpm,
        gp: R.grid, q: L.quantum, ss: R.startStop ? 1 : 0,
        pn: R.startStop ? R.play.n : 0, pb: R.startStop ? R.play.by : '', pv: R.startStop && R.play.playing ? 1 : 0,
      };
      try { await p.localLinkSend({ m: JSON.stringify(message) }); } catch (e) { L.err = errText(e); }
      if (g !== generation || !L.on) return;
      const tNow = performance.now();
      const dt2 = (tNow - now) / 1000;
      if (dt2 > 0) { R.grid = phase16(R.grid + dt2 * R.gridBpm / 60); R.lastTick = tNow; }

      // ---- 6. grille de la référence, ramenée à MAINTENANT par l'âge local du message.
      // `_ageMs` est mesuré par le natif sur l'horloge monotone qui a reçu le paquet : il
      // inclut le transport et le temps écoulé jusqu'à ce tick, sans comparer les heures
      // murales des iPad (leurs performance.timeOrigin peuvent différer de ~60 ms).
      let targetGrid = R.grid;
      if (ref && ref !== R.id && src) {
        const ecouleMs = Math.max(0, Math.min(1500, Number(src._ageMs) + LATENCE_LINK_MS));
        targetGrid = phase16(src.gp + ecouleMs * R.gridBpm / 60000);
      }

      // ---- 7. verrou de phase : pendant la pré-lecture on rattrape d'un coup (aucun son
      // encore émis) ; une fois audible, seules de petites corrections bornées sont permises.
      const b = TB.transport.beat();
      if (ref && TB.playing && b != null) {
        const q = L.quantum || 4, beatSec = 60 / R.gridBpm;
        const diff = wrap(targetGrid + L.offset / 1000 / beatSec - (b % q), q);
        if (Math.abs(diff) >= 0.002) {
          if (b < 0) {
            let ds = -diff * beatSec;   // secondes : positif = retarder le départ
            const avanceMax = Math.max(0, -b * beatSec);
            if (ds < 0) ds = -Math.min(-ds, avanceMax);
            ds = Math.max(-avanceMax, Math.min(0.12, ds));
            if (Math.abs(ds) > 0.0003) TB.transport.shift(ds);
          } else {
            const shift = Math.max(-0.0035, Math.min(0.0035, -diff * beatSec * 0.5));
            TB.transport.shift(shift);
          }
        }
      }

      // ---- 8. état affiché (même forme que l'ancien état LinkKit) ----
      L.st = { active: true, enabled: true, connected: peers.length > 0, peers: peers.length,
        tempo: R.tempo.bpm, phase: R.grid % q0(L.quantum), playing: R.startStop ? R.play.playing : !!(b != null && TB.playing),
        startStop: R.startStop, quantum: L.quantum, hostMs: now, leader: ref, running: R.running,
        error: R.error, local: true };
      L.err = R.error || '';
      TB.sync.set('link', peers.length > 0);
    } catch (e) {
      L.err = errText(e);
      TB.sync.set('link', false);
    } finally { L.busy = false; }
  }
  function q0(q) { return q || 4; }

  // 33 ms quand LINK TAMBOUR est allumé (calage fin), 0,7 s éteint (seulement l'interrupteur)
  function start() {
    if (boucle) return;
    const pas = async () => { await tick(); boucle = setTimeout(pas, (L.on && R.running) ? 33 : 700); };
    boucle = setTimeout(pas, 0);
  }

  async function activate() {
    const p = P(); if (!p || !p.localLinkStart) { if (!L.st) L.st = null; return false; }
    if (L.on || R.running) { start(); return true; }
    if (!lienVoulu) { L.on = false; L.st = etatEteint(); TB.sync.set('link', false); start(); return true; }
    return setEnabled(true);
  }

  // [LINK] ON/OFF : démarre ou arrête le transport Bonjour/UDP local.
  async function setEnabled(on) {
    on = !!on;
    const p = P(); if (!p || !p.localLinkStart || !p.localLinkStop) { L.err = 'LINK TAMBOUR N’EXISTE QUE DANS L’APP iPAD'; return false; }
    if (on === L.on && on === R.running) return true;
    const g = ++generation;
    L.err = ''; L.on = false; R.running = false;
    TB.sync.set('link', false);
    try {
      if (on) {
        const r = await p.localLinkStart();
        if (g !== generation) return false;
        L.on = true; lienVoulu = true; resetSession(r && typeof r.id === 'string' ? r.id : R.id);
      } else {
        R.peers = []; R.leader = ''; R.appliedTo = null; R.error = '';
        await p.localLinkStop();
        if (g !== generation) return false;
        lienVoulu = false; L.st = etatEteint();
      }
      keep(); start(); return true;
    } catch (e) {
      if (g === generation) { L.err = errText(e); TB.sync.set('link', false); }
      return false;
    }
  }

  // [LINK] SYNC START/STOP : lecture et arrêt partagés avec les autres iPad qui l'ont aussi activé.
  async function setStartStop(on) {
    on = !!on;
    if (R.startStop === on) return true;
    startStopVoulu = on; R.startStop = on; R.appliedTo = null;
    if (on) {
      let maxPN = R.play.n;
      for (const q of R.peers) if (q.ss && q.pn > maxPN) maxPN = q.pn;
      R.play = { n: maxPN + 1, by: R.id, playing: !!TB.playing };
      R.lastPlaying = !!TB.playing;
    }
    keep(); L.err = '';
    return true;
  }
  function setQuantum(q) { L.quantum = q; keep(); tick(); }
  function setOffset(ms) { L.offset = Math.max(-200, Math.min(200, ms | 0)); keep(); }
  async function midiNet(on) { const p = P(); if (!p) return null; try { return await p.midiNetwork(on == null ? {} : { on }); } catch (e) { return null; } }
  // [SESSIONS RÉSEAU] chaque appareil RTP-MIDI est une session distincte (le Pi : TAMBOUR-PI, chaque iPad : la sienne).
  // On les découvre par Bonjour et on se connecte explicitement à celle que l'on veut, comme le fait midimittr.
  async function netList(restart) { const p = P(); if (!p || !p.midiNetworkList) return null; try { return await p.midiNetworkList({ restart: !!restart }); } catch (e) { return null; } }
  async function netConnect(s) { const p = P(); if (!p || !p.midiNetworkConnect) return null; try { return await p.midiNetworkConnect({ name: s.name, host: s.host, port: s.port }); } catch (e) { return null; } }
  async function netDisconnect(s) { const p = P(); if (!p || !p.midiNetworkDisconnect) return null; try { return await p.midiNetworkDisconnect({ name: s.name, host: s.host, port: s.port }); } catch (e) { return null; } }
  // reprise au démarrage : le transport local démarre seul, l'utilisateur n'a rien à toucher
  setTimeout(() => { if (P()) activate(); }, 1500);
  return {
    activate, setEnabled, setStartStop, setQuantum, setOffset, midiNet, netList, netConnect, netDisconnect, tick,
    get available() { const p = P(); return !!(p && p.localLinkStart && p.localLinkPoll); },
    get on() { return L.on; }, get state() { return L.st; },
    get startStop() { return R.startStop; },
    get quantum() { return L.quantum; }, get offset() { return L.offset; }, get err() { return L.err; },
    // texte court pour le voyant de l'afficheur BPM
    get badge() { const s = L.st; if (!L.on || !s || !s.enabled) return ''; return 'LINK ' + (s.peers | 0); }
  };
})();
