# LINK TAMBOUR — correction du décalage résiduel (v7)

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
