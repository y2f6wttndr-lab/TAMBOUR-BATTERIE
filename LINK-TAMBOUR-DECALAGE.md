# LINK TAMBOUR : micro-décalage constant entre iPad

**Dépôt** : `y2f6wttndr-lab/TAMBOUR-BATTERIE`, partir de `f4a77b4` (correctif v8, 29/12/2026)
**Symptôme** : deux instances liées jouent avec un petit écart audible et constant.
**Fichiers** : `interface/ui-link.js`, `sources/moteur/33-api-publique.js`, `sources/moteur/11-transport.js`, `plugins/tambour-natif/ios/Sources/TambourNatifPlugin/`, `outils/tester-link-audio.js`

> Les causes ci-dessous viennent d'une lecture du code. Rien n'a été exécuté ni mesuré sur iPad.

## 0. Avant de coder

1. Installer la **même build v8 sur tous les iPad**. Avec un pair plus ancien, `ui-link.js` retombe sur une latence supposée de 3 ms, ce qui peut laisser un écart constant.
2. Sur un suiveur, afficher ou journaliser `LINK.state.rttMs` et `clockMs`. S'ils sont à `null`, l'échange à quatre dates de la v8 n'est pas actif.
3. Mettre **DÉCALAGE (ms) à 0** partout : la valeur est mémorisée par appareil.

Si l'écart disparaît, s'arrêter là.

## 1. Mesurer l'écart

Même motif sur deux iPad (un coup sec sur le pas 1), mêmes réglages audio et mastering, sorties filaires vers les deux canaux d'un même enregistreur (A à gauche, B à droite). Relever l'écart en ms à 10 s, 2 min et 10 min, après stop/start, puis en inversant l'iPad qui lance la lecture.

| Observation | Piste à suivre |
|---|---|
| Le même iPad reste en retard après inversion | Latence matérielle ou tampon (§2, §3) |
| C'est toujours le suiveur qui est en retard | Estimation réseau ou horloge (§4) |
| L'écart grandit avec le temps | Dérive : autre problème, à documenter avant de corriger |

## 2. Cause probable A : latence de sortie non compensée

`TB.transport.beat()` donne la position **au rendu** (`ctx.currentTime`), pas celle qui sort du haut-parleur. Ni `beat()` ni `ui-link.js` n'ajoutent la latence de sortie. Deux iPad parfaitement verrouillés au rendu peuvent donc s'entendre décalés.

La note `docs/refacto/LINK-TAMBOUR-PHASE.md` dit que cette latence n'est pas observable par Web Audio. C'est à revoir :

- `AudioContext.getOutputTimestamp()` : Safari iOS 14.5+ (des bugs ont été signalés, contrôler les valeurs) ;
- `AudioContext.outputLatency` : Safari 18.4+ ;
- repli natif : `AVAudioSession.sharedInstance().outputLatency` via `TambourNatif`. L'audio de la WebView tourne hors du processus de l'app, donc valider la valeur par la mesure du §1.

## 3. Cause probable B : `currentTime` avance par blocs

Le verrou compare une cible datée avec `performance.now()` à un `beat()` tiré de `ctx.currentTime`, qui n'est rafraîchi que par blocs. En moyenne `beat()` retarde d'environ un demi-bloc. Deux iPad aux tampons différents gardent alors un écart de l'ordre de la moitié de la différence.

Le suivi d'horloge MIDI traite déjà ce cas (`extPulse`, `11-transport.js` : minimum glissant de `performance.now() − currentTime × 1000`). LINK ne le fait pas.

## Correctif attendu (A et B ensemble)

1. Journaliser d'abord sur chaque iPad : modèle, iOS, `sampleRate`, `baseLatency`, `outputLatency`, `getOutputTimestamp()`, latence native.
2. Ajouter une position **audible datée** (par exemple `TB.transport.beatAudible(tPerf)`), sans changer `beat()` pour ses autres usages.
   - Si `getOutputTimestamp()` est fiable, il couvre A et B : **ne pas** ajouter `outputLatency` en plus.
   - Sinon : relation `performance.now()` / `currentTime` filtrée comme dans `extPulse`, puis soustraire la latence de sortie.
3. Dans `ui-link.js` (étapes 4, 6 et 7), verrouiller la grille partagée sur la position audible, avec la même règle pour la référence et les suiveurs. Attention à `R.grid = beat()` au départ et au changement de tempo : il doit utiliser la même définition.
4. Garder DÉCALAGE comme réglage fin par-dessus (positif = cet iPad joue plus tôt).
5. Traiter un changement de sortie audio en cours de lecture (casque, USB, Bluetooth).

## 4. Pistes secondaires (si l'écart suit le rôle)

- `TambourLinkLocal.send` envoie sur les connexions `outbound` **et** `inbound` : chaque pair reçoit a priori chaque message deux fois, et la seconde copie écrase `receivedNs`. Ignorer les doublons (même `id` et même `ts`), sans bloquer un pair relancé.
- `ts` est pris en JS avant la traversée du pont Capacitor. Des ponts de durées inégales biaisent le décalage d'horloge. Un horodatage natif à l'émission et à la réception le supprimerait.
- `majHorloge` fait une moyenne élaguée. Sur un Wi-Fi asymétrique, comparer avec un filtre sur le RTT minimal et ne changer que si la mesure le justifie.

## 5. Test à ajouter avant de corriger

Le banc actuel simule un `beat()` continu et aucune latence de sortie : il ne peut voir ni A ni B. Dans `tester-link-audio.js` :

- donner à chaque iPad un `currentTime` quantifié avec une taille de bloc différente ;
- donner à chaque iPad une latence de sortie différente (ex. 8 ms et 24 ms) ;
- comparer les heures **audibles** (heure programmée + latence).

Le test doit échouer sur `f4a77b4`, puis passer après correctif.

## 6. Critères d'acceptation (objectif proposé)

- Écart mesuré au §1 inférieur à 3 ms, DÉCALAGE à 0, en filaire.
- Stable après 10 min, stop/start, changement de tempo et changement de référence.
- Aucun craquement ni saut audible dû aux corrections.
- Bluetooth : résultat documenté à part.

## Contraintes

- Modifier `sources/`, pas les fichiers assemblés : `node outils/assembler.js`.
- `node outils/tester.js`, `node outils/verifier.js`, puis `python outils/fichier-unique.py`.
- Garder la compatibilité du protocole et le transport Bonjour/UDP (sans entitlement multicast).
