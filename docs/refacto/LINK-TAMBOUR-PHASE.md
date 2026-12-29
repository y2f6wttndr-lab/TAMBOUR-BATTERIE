# LINK TAMBOUR — décalage de phase : correctifs v7 puis v8

## v8 — la latence est mesurée, plus supposée (29/12/2026)

### Pourquoi la v7 restait décalée

La v7 avait bien supprimé la dépendance à l’heure murale, mais le calcul de la phase
gardait **trois temps non mesurés** :

1. `_ageMs` est l’âge du dernier message **au moment du poll natif**. Le JavaScript ne
   lisait `performance.now()` qu’après le retour du pont Capacitor : ce temps était perdu.
2. La cible était calculée avec `now`, **avant** `await localLinkSend()`, puis comparée à
   `TB.transport.beat()` relevé **après** cet `await`. Tout le temps du pont s’ajoutait
   donc en retard du suiveur.
3. Le temps de vol Wi-Fi n’entrait pas dans `_ageMs` (qui commence à la réception) : il
   était remplacé par la constante `LATENCE_LINK_MS = 3`.

Les tests officiels de la v7 utilisaient une latence nulle et un pont instantané : les
trois temps oubliés valaient zéro et le test était vert. Avec 20 ms de Wi-Fi, l’ancien
verrou laissait exactement **17 ms** d’écart (20 − 3) ; 40 ms → 37 ms ; 70 ms → 67 ms.
Le nouveau banc `outils/tester-link-audio.js`, qui date les pas au moment où ils sont
programmés (fenêtre 160 ms) et non au moment où l’ancre est déplacée, mesure **22 ms
d’écart audible** avec 25 ms de Wi-Fi sur l’ancien code.

### Correctif

Chaque message v8 porte maintenant `ts`, la date `performance.now()` de l’état `gp`, et
un tableau `ack` : pour chaque pair, la date de son dernier message et l’instant de sa
réception. Chaque pair renvoie donc à l’autre ses propres dates (échange à quatre temps,
comme NTP) :

```text
t1 = notre date d’émission (ts de notre message)
t2 = date de réception chez le pair (ack.r)
t3 = date d’émission de sa réponse (son ts)
t4 = notre date de réception, calculée avec apresPoll − demiPont − _ageMs

décalage d’horloge du pair = ((t2 − t1) + (t3 − t4)) / 2
RTT                       = (t4 − t1) − (t3 − t2)
```

Le décalage est la moyenne élaguée des 48 derniers échantillons (on retire les quarts
extrêmes) : la gigue s’amortit sur ~1,6 s, une dérive lente d’horloge est suivie. Un
saut de plus de 100 ms (pair relancé) vide le filtre. `apresPoll − avantPoll` mesure le
trajet JS → natif → JS ; sa moitié sert à ramener le snapshot natif de `_ageMs` à
l’instant réel de réception.

La phase de la référence est alors évaluée **à l’instant de la comparaison**, après
l’await de `localLinkSend()` :

```js
targetGrid = phase16(src.gp + ((tNow + h.offset − src.ts) * R.gridBpm / 60000));
```

Il n’y a plus de constante de latence pour les pairs v8. Un pair d’une version
antérieure (sans `ts`/`ack`) retombe sur l’ancien modèle, amélioré du trajet mesuré.
Les mesures RTT ne sont échangées qu’entre deux pairs v8 : **tous les iPad doivent
donc recevoir la même nouvelle build** pour bénéficier du verrou mesuré.

Le changement de tempo avait un autre défaut, révélé par le banc audible : `beat()`
ré-évalue son ancre avec la nouvelle durée de pas, donc saute ; la v7 « corrigeait » ce
saut par des shifts pendant ~0,5 s (jusqu’à ~54 ms d’écart audible sur les pas déjà
programmés). La référence épouse maintenant la nouvelle phase réelle
(`R.grid = beat()` au changement de tempo) ; les suiveurs visent cette phase, sans
déplacer le transport de la référence.

### Mesures du banc (après correctif)

- `outils/tester-link-tambour.js` (phase `beat()`) : latences 20 / 40 / 0+12 ms de pont /
  20 ms+gigue ±8 ms+pont 8 ms / 70 ms+gigue ±10 ms+pont 4 ms → écarts finaux
  **0,00 / 0,63 / 0,50 / 0,55 / 0,86 ms**. Le même test avec le code v7 échoue à 20 ms :
  `écart final 17.0 ms (attendu < 3,5 ms)`.
- `outils/tester-link-audio.js` (heures des pas **réellement programmés**, fenêtre
  160 ms) : 25 ms de Wi-Fi → **0,00 ms** ; 70 ms + gigue ±5 ms + pont 8 ms → **0,44 ms**
  au pire sur les 30 derniers pas ; tempo 142→100 en lecture → **1,47 ms** au pire
  après 3 pas de propagation. Le code v7 échoue au premier cas : **22,00 ms**.

### Ce qui reste hors du logiciel

Cette mesure aligne les horloges de **rendu** (`ctx.currentTime`) des iPad. La latence
propre au matériel de sortie (haut-parleur, casque, surtout Bluetooth) s’ajoute après
le rendu et n’est pas observable par Web Audio. Deux iPad de modèles différents, ou
l’un en Bluetooth, peuvent donc garder un écart résiduel à régler avec `DÉCALAGE (ms)`
par iPad (`LINK.setOffset`). À vérifier sur les iPad réels après installation : la
présente session n’avait plus accès au réseau local ni aux appareils.

## Historique v7 — horloges murales

## Symptôme

Après « LINK TAMBOUR cale immédiatement le départ » (v6), le départ se cale mais un
décalage audible subsiste pendant toute la lecture, sur des iPad dont l’horloge murale
n’est pas identique.

## Mesure sur le Pi pendant la lecture (29/12/2026, 142 BPM)

Un service Bonjour temporaire `_tambour-link._udp` a été annoncé pour observer le trafic
sans envoyer aucun datagramme ni modifier les états. Les messages réels de deux iPad
(id `88e0a4f1…` chef, `5d726efd…` suiveur, tous deux `tv=142`, `pl=1`, `rf=88e0a4f1…`)
ont été reçus toutes les ~33–43 ms. Pour chaque message, `tw` est l’heure murale de
l’iPad émetteur et l’heure de réception est celle du Pi (NTP actif) :

| iPad | `(heure Pi − tw)` minimum | médiane |
|---|---:|---:|
| `88e0a4f1…` (référence) | 18,4 ms | 19,6 ms |
| `5d726efd…` (suiveur) | 74,1 ms | 77,4 ms |

L’écart minimum entre les deux délais apparents est **55,7 ms**. Le traitement JS local
explique quelques ms ; le reste est un décalage d’heure murale entre les deux iPad.
Le code v6 utilisait pourtant `horlogeMurale(tNow) − src.tw` pour projeter la grille de
la référence. Chaque suiveur se cale donc sur la grille décalée de sa propre horloge :
la phase audio diverge d’un offset constant égal à l’écart d’horloge.

Simulation avant correctif (deux iPad, départ synchronisé, délai transport nul) :

| Décalage de `timeOrigin` du suiveur | Écart permanent de phase |
|---:|---:|
| 0 ms | 0,0 ms |
| +20 ms | +19,3 ms |
| −20 ms | −20,0 ms |
| +60 ms | +59,5 ms |

## Correctif

`interface/ui-link.js` (v7) n’utilise plus l’heure epoch pour comparer la phase. À chaque
tick, l’âge du dernier message de la référence est `src._ageMs`, calculé par le code
natif (`TambourLinkLocal.poll`) sur l’horloge monotone qui a reçu le paquet. Il inclut
donc le transport et l’attente jusqu’au tick, sans comparer les heures murales :

```js
const LATENCE_LINK_MS = 3; // délai typique constaté sur le Wi-Fi local
targetGrid = phase16(src.gp + (src._ageMs + LATENCE_LINK_MS) * R.gridBpm / 60000);
```

Le champ `tw` reste émis pour la compatibilité avec les anciens pairs et `validPeer` ne
change pas. `horlogeMurale` ne sert plus qu’à remplir ce champ. Le réglage DÉCALAGE (ms)
par iPad reste ajouté au-dessus.

Simulation après correctif (mêmes cas + latence) : les offsets d’horloge de +60, −20 ou
+25/−30 ms n’ont plus aucun effet ; l’écart simulé se limite à la constante de transport
choisie (~3 ms à latence nulle). Les tests de pré-lecture et de convergence existants
passent toujours.

## Vérification

- `outils/tester-link-tambour.js` : nouveau cas 5 avec trois iPad à 142 BPM et des
  `timeOrigin` décalés (+25 ms, −30 ms, soit 55 ms d’écart, comme mesuré au Pi) ;
  l’écart de phase doit rester < 10 ms. Le test échoue avec l’ancien calcul mural.
- `node outils/tester.js` : 29 suites réussies.
- `node outils/verifier.js` : application complète, 92 scripts JS valides, 104 références HTML.
- ESLint : aucun avertissement sur les fichiers modifiés.
- `tambour-batterie.html` régénéré par `python outils/fichier-unique.py`.
- Le correctif doit être installé sur les iPad pour remplacer le code v6 en cours ; la
  mesure de 55 ms ci-dessus décrit la version v6 encore chargée pendant le diagnostic.

## Note pupitre Pi

La capture framebuffer du pupitre à 11:10 (heure du Pi) affiche bien les quatre noms
`iPad`, `iPad (2)`, `Drumcomputer 2`, `azerty’s iPad` en tête des tranches du MIXEUR,
ainsi que la barre `CLAVIER MPK → iPAD D : azerty’s iPad`. Le code installé est toujours
celui de `docs/refacto/PUPITRE-TRANCHES-IPAD.md` (SHA-256 `45c1f144…`).
