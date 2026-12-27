# Lecture en arrière-plan — le son ne doit plus se couper à l'écran d'accueil

**Date :** 27 décembre 2026
**Périmètre :** WKWebView iOS/iPadOS, TAMBOUR BATTERIE, RYTHME, SYNTHÉ (même moteur web).
**État :** correctif dans `sources/`, sorties assemblées et suite de tests passée. **Reste à valider sur un iPad réel.**

## 1. Ce qui était déjà correct

- L'Info.plist produite déclare `UIBackgroundModes = ["audio"]` (`scripts/build-ipa.sh`, ligne 108).
- La session native est `.playback`, active, avec `.mixWithOthers` (`TambourNatifPlugin.swift`, `poserSessionLecture`).
- Le moteur déclare `navigator.audioSession.type = 'playback'` avant de créer l'AudioContext (`sources/moteur/04-contexte-audio.js`, `sessionLecture`).

Ce sont les prérequis d'Apple pour qu'une app puisse jouer en arrière-plan. Ils sont réunis, mais ils ne suffisent pas à faire durer un séquenceur Web Audio dans WKWebView : ils autorisent le processus à jouer, ils ne remplacent ni le minuteur JavaScript ni le rôle de lecture média de la page.

## 2. Les deux obstacles du Web Audio en arrière-plan

### A. Le séquenceur était réveillé par un minuteur de page

- `play()` créait `setInterval(() => sched(), 25)` (`sources/moteur/11-transport.js`).
- L'horizon de planification n'est que de 160 à 260 ms (`sources/moteur/04a-regulateur.js`, `lookAhead`).
- WebKit ralentit les minuteurs `setTimeout`/`setInterval` d'une page cachée : les mesures de terrain rapportent 1 à 2 s en arrière-plan, même quand un média de la page joue (voir `spike ios-webview-bg-audio`, ci-dessous).
- L'horizon est donc épuisé avant le réveil suivant. Quand le minuteur revient, `schedTo` rattrape tous les pas en retard et `drumHit` ramène leur heure à `ctx.currentTime` : rafale, puis nouveau silence. Si le minuteur ne revient pas, le moteur audio peut tourner mais il n'a plus aucune note à jouer : c'est une coupure.

Le problème n'est pas la version d'iPadOS : c'est le fait que la partition ne soit programmée que par le fil principal JavaScript. Les autres apps de musique utilisent le fil temps réel de Core Audio / AVAudioEngine, qui n'est pas soumis à cette limitation.

### B. Un graphe Web Audio seul ne retient pas le processus WKWebView

L'AudioContext est relié directement à `ctx.destination`. Il n'y a aucun élément `<audio>`/`<video>` dans la page. Or, dans WKWebView, une page dont la seule sortie est un graphe Web Audio n'est pas traitée comme un lecteur média : le processus Web peut être mis en veille ou sa session média détachée dès qu'il n'est plus au premier plan. Les rapports de terrain convergent :

- sans élément média actif, le son ne tient que quelques secondes après le verrouillage, puis le flux s'arrête ;
- un `<audio>` qui joue réellement en boucle (WAV avec échantillons réels, pas une URL vide) maintient la session et le processus vivants ;
- il faut le lancer dans un geste utilisateur (`play()`), et le lancer dans le même geste que le démarrage de l'audio.

C'est pour cela que « Background Audio » suffit aux autres apps : il n'existe pas de réglage équivalent pour les minuteurs d'une page WKWebView. L'app ne peut pas être comparée à une app AVAudioEngine.

### C. Le filet `allOff` rappelait toutes les notes au moment de quitter

`interface/ui-base.js` écoute `blur` et `visibilitychange` : dès que la page devenait cachée, `TB.allOff()` demandait aux synthés un relâchement en 15 ms. Les batteries n'étaient pas concernées, mais un pad, une nappe, un accord tenu ou un arpège étaient coupés net au moment exact du glissement vers l'écran d'accueil. Ce n'était pas un à-coup mineur : c'était le son de synthèse qui s'arrêtait.

## 3. Correctif appliqué

1. **Horloge dans l'AudioWorklet** (`sources/worklet/15a-horloge.js`, `tb-horloge`). Le processeur ne produit aucun son ; toutes les 8 quanta de 128 échantillons (≈ 21 ms à 48 kHz, ≈ 43 ms à 24 kHz), il fait `port.postMessage(0)` au fil principal. `brancherHorlogeAudio()` (`11-transport.js`) crée le nœud à l'init, le connecte à `ctx.destination` (sa sortie est toujours à zéro) et son message appelle `sched()` si `playing`. `play()` et `extRun()` arment cette horloge ; `stop()` la désarme. `setInterval` n'est conservé que comme repli si le processeur ne peut pas être créé. Les ticks de l'horloge font aussi avancer l'arpège tenu quand le transport est arrêté.
2. **Média de veille** (`04-contexte-audio.js`, `VEILLE_AUDIO` / `veilleAudio()`). Un `<audio playsinline loop>` caché joue en boucle un WAV d'une seconde, 8 kHz mono 16 bits, rempli de ±1 LSB (≈ −90 dBFS) : inaudible, mais non nul. Il est créé et lancé dans `pointerdown` (`ui-base.js`) et, par sécurité, tout en haut de `TB.play()` — donc dans le geste utilisateur. Il est relancé au retour visible s'il s'était arrêté. Le chemin du son reste direct vers `ctx.destination` : aucune latence de `MediaStreamDestination` n'est ajoutée au jeu.
3. **Plus de relâchement pendant une production** (`ui-base.js`, `productionAudioEnCours()`). `allOff` au blur / en arrière-plan n'est plus appelé si le séquenceur joue, si un arpège est tenu ou si une platine joue. Le filet reste actif pour les notes live réellement tenues hors lecture.
4. Libellés des interrupteurs de diagnostic mis à jour dans `ui-dev.js`.

## 4. Pourquoi les autres apps continuent

Une app native de musique lit et programme ses événements dans AVAudioEngine / AVPlayer / son propre fil temps réel. Le mode `audio` d'arrière-plan lui donne le droit de continuer, et son horloge ne dépend pas de `setInterval` dans WKWebView. TAMBOUR faisait reposer toute la partition sur le fil principal JS et n'avait aucun média HTML actif : deux mécanismes que iOS met en pause. Les deux sont maintenant remplacés par des mécanismes audio : fil de rendu (AudioWorklet) et lecture média réelle (`<audio>`).

## 5. Validation

- `node outils/assembler.js --check` : 8 sorties conformes.
- `node outils/verifier.js` : OK.
- `node outils/tester.js` : **28 suites réussies**, dont la nouvelle `outils/tester-audio-arriere-plan.js` (exécute le processeur d'horloge : 7 blocs sans message, 8ᵉ bloc → message ; vérifie l'appel à `veilleAudio()` dans le geste, le WAV non nul, le maintien de `UIBackgroundModes audio` et la protection `allOff`).

**Non testé sur iPad** (pas d'appareil dans cet environnement). À vérifier sur une IPA reconstruite :

1. Motif batterie + synthés en lecture → écran d'accueil → attendre 2 minutes → le son doit continuer au même tempo et sans craquement.
2. Même test en passant dans une autre app ; Link allumé puis coupé.
3. Accord de synthé ou arpège maintenu, puis écran d'accueil → ne doit plus être relâché.
4. Retour dans l'app : pas de rafale de rattrapage ; le motif doit être sur la grille.
5. Si ça coupe encore : relever dans le journal développeur les lignes `état : …`, `en arrière-plan`, `retard`, et si `AudioContext.currentTime` continue d'avancer pendant la coupure. Cela départagera une suspension de l'AudioContext (problème de veille média) d'un blocage du fil principal (horloge).

### Journal du 27/12 15:38–15:39Z — ancienne build

Le journal envoyé a été exporté à 15:39:18Z, alors que le correctif local a été enregistré à 15:35–15:37Z. L'IPA du Bureau (build 1015, commit 9903263) ne contient ni `tb-horloge` ni `veilleAudio` : ce journal ne teste donc pas ce correctif. Ce qu'il montre malgré tout :

- `journal vidé` à 15:38:35.874Z ne vide que la liste du journal ; les compteurs TACTILE et la sonde gardent leur fenêtre de 10 s. Le premier relevé, à 15:38:37.572Z, inclut donc des gestes antérieurs au vidage.
- Vraie sortie de l'app : blur 15:38:49.137Z, arrière-plan 15:38:49.151Z, focus 15:38:53.043Z, premier plan 15:38:53.045Z, soit **3,9 s**. La sauvegarde bloque le fil principal 3,0 ms.
- Aucun `son état : …` ni erreur : aucun changement d'état de l'AudioContext n'a été journalisé.
- La sonde rendait toujours : 56 trous sur 10 s (dont 3,9 s en arrière-plan), écart max 17 ms, puis 30 à 43 trous par 10 s, écart max 6 ms après le retour. Une suspension de 3,9 s aurait donné un trou de plusieurs secondes, pas 17 ms.
- Les compteurs `declenchements` (uniquement les `hit` batterie, émis par le fil principal) restent à 14, 13, 14 puis 15 par seconde pendant les secondes entièrement en arrière-plan de la fenêtre 15:38:47.59–15:38:58.43. Le minuteur de l'ancienne build n'était donc pas affamé pendant cette courte absence.

Conclusion : cette capture ne démontre pas le mécanisme « minuteurs gelés » ; elle montre que le séquenceur et le fil audio continuaient à tourner pendant ces 3,9 s. Si le silence a été entendu pendant cette fenêtre, la coupure est en aval (sortie/session média), ou liée aux synthés relâchés par l'ancien `allOff`. Ce journal ne contient pas la nouvelle horloge ni la veille média et ne permet donc pas de valider le correctif. La prochaine build ajoute `reglages.arrierePlan` et `arrierePlan` aux événements de visibilité (`version:1`, `horloge.actif`, `horloge.secours`, `veille.paused`, `veille.currentTime`) pour identifier sans ambiguïté une build corrigée et savoir si le média de veille joue.

## 6. Sources

- [Apple — Configuring your app for media playback](https://developer.apple.com/documentation/avfoundation/configuring-your-app-for-media-playback) : `UIBackgroundModes audio` + catégorie playback.
- [WebKit 261554 — AudioContext suspendu en arrière-plan malgré audioSession.type=playback](https://bugs.webkit.org/show_bug.cgi?id=261554) : corrigé, confirmé sur iOS 17.5.
- [WebKit 237878 — AudioContext is suspended on iOS when page is backgrounded](https://bugs.webkit.org/show_bug.cgi?id=237878) : historique du comportement WebKit.
- [YMusicV4 — spike WKWebView background audio](https://github.com/ymusic-io/YMusicV4/blob/ea69b06b4c608a5a93da994f74e1d4c6ba151be5/spikes/ios-webview-bg-audio/README.md) : avec un `<audio>` qui joue, les minuteurs JS sont quand même ramenés à 1–2 s en arrière-plan (simulateur ; appareil à confirmer).
- [elevator-one — issue #6](https://github.com/mrmt/elevator-one/issues/6) : lecture en arrière-plan sur iPhone après passage de l'horloge du séquenceur dans un AudioWorklet, et sortie routée vers un `<audio>` ; validé sur appareil réel pour le verrouillage et le passage en arrière-plan.
- [sadiss — issue #134](https://github.com/sadiss-org/sadiss/issues/134) : `navigator.audioSession.type='playback'` + `UIBackgroundModes audio` + boucle d'un WAV silencieux via un élément média ; validé sur TestFlight. Sans le média, le son survit quelques secondes puis s'arrête.
- [seqbaby — PR #1](https://github.com/mjoslyn/seqbaby/pull/1) : un WAV silencieux doit contenir de vrais échantillons (pas un en-tête vide) pour garder la session active.
