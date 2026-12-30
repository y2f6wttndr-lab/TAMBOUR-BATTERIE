# AUTO-SLICE — LOAD et DÉCOUPER › PAR ATTAQUES

Le bouton **LOAD** d'une piste ÉCHANTILLONS (et l'outil **DÉCOUPER PAR ATTAQUES** du sampler) passe par
le même moteur `SMP.autoSliceCuts`. Une tranche automatique n'est plus une simple vue du son source :
elle est mesurée, coupée, retouchée puis écrite comme son indépendant.

## Pipeline

1. Analyse en trames de Hann (`window_size` 1024, `hop_size` = moitié) sur la zone de la zone source
   (`s0/e0`, `a/b`). Le flux spectral positif et l'énergie des trames donnent deux listes de pics ;
   le seuil adaptatif est `α·médiane + β·σ` avec `α = threshold`, `β = noise_floor`.
   `σ` est l'écart-type robuste `1,4826 × MAD` (repli sur l'écart-type ordinaire si MAD = 0) : quelques
   kicks très forts ne masquent plus les charlestons discrets ou les coups fantômes.
2. Chaque pic est ramené à son **attaque** dans la trame : plus fort changement d'énergie brute ou
   d'énergie de la dérivée entre une fenêtre avant et une fenêtre après (fenêtre de 0,5 ms).
   Un pic dont ni l'énergie ni la dérivée ne montent d'au moins 50 % dans les 10 ms suivantes est rejeté
   (une simple queue qui décroît ne crée pas de tranche).
3. **Snap au zero-crossing** le plus proche, ± `max_snap_ms` (5 ms), sur le canal le plus fort à cet
   instant. Un zéro de silence n'est pas un zero-crossing.
4. Tri, dédoublonnage, puis **fusion** de toute tranche plus courte que `min_slice_ms` (30 ms).
   Le silence de tête n'est pas conservé : la première borne est la première attaque (à l'échantillon
   près avant le snap ZC). La dernière tranche va jusqu'à la fin de la zone ; il n'y a pas de tranche
   « append » pour un résidu de silence. Un son sans transitoire (sinus continu, silence pur) donne
   une seule tranche.
5. **Retouche de chaque tranche** : retrait de la composante continue (sous le poids du fondu, la
   moyenne finale est exactement nulle), fondu **Hamming** montant/descendant de `fade_ms` (3 ms,
   borné au quart de la tranche), puis normalisation du pic à **−1 dBFS** (option `normalize`).
   Les tranches automatiques ont chacune leur audio (plus de tampon source partagé) ; la découpe
   égale `GRILLE` garde, elle, la vue partagée d'origine.

Densité : au-delà de 100 attaques/s, le pas d'analyse est doublé et la détection recommence, deux
fois au plus.

## Paramètres (API)

`SMP.autoSlice.defaults` (objet gelé) et `SMP.autoSlice.options(o)` (borné) :

| nom | défaut | plage |
|---|---|---|
| `threshold` (α) | 1.5 | 0.5 – 5 |
| `noise_floor` (β) | 2.0 | 0.5 – 5 |
| `window_size` | 1024 | 256 – 4096 (arrondi à la puissance de 2 supérieure) |
| `max_snap_ms` | 5.0 | 0 – 20 |
| `min_slice_ms` | 30.0 | 5 – 500 |
| `fade_ms` | 3.0 | 0 – 50 |
| `normalize` | true | booléen |
| `remove_dc` | true | booléen |

Fonctions :

- `SMP.autoSlice.cuts(chs, a, b, sr, max, opts)` : bornes en échantillons (analyse pure) ;
- `SMP.autoSlice.buffer(chs, sr, c0, c1, opts)` : rend un `AudioBuffer` retouché ;
- `SMP.autoCuts(srcB, srcK, max, opts)` : le même calcul sur une zone d'une banque (le contrôle
  « plus de 64 tranches » de `ui-sons.js` l'utilise) ;
- `SMP.padSliceTo(..., resetAll, opts)` / `SMP.padSlice(..., suite, opts)` : découpe et écrit les
  tranches. `LOAD` garde son appel actuel sans option : les défauts ci-dessus s'appliquent.

## Fichiers

- `sources/modules/module-echantillons/01-lecture-pads-interfaces.js` (source assemblée) →
  `moteur/modules/module-echantillons.js` (ne pas éditer à la main) ;
- `outils/tester-auto-slice.js` : six cas de la spécification (sinus continu, 8 claps, silence +
  clap, DC +500 mV, 200 transitoires/s, stéréo avec ZC décalés) plus API, fondu/normalisation et
  découpe `GRILLE` sur A–D ;
- `outils/tester.js` : suite ajoutée au lanceur complet ;
- `tambour-batterie.html` : fichier unique régénéré par `python outils/fichier-unique.py`.

## Vérifications

- `node outils/assembler.js --check`, `node outils/verifier.js` : OK ;
- `node outils/tester-auto-slice.js` : OK ;
- `node outils/tester.js` : 32 suites OK ;
- scénario synthétique de contrôle : une boucle de 2 s avec 4 kicks, 4 caisses claires, 8 hi-hats et
  3 ghost notes donnait auparavant 9 tranches (hi-hats et ghosts perdus) ; le nouveau détecteur en
  donne 16, chacune à moins de 0,4 ms de son attaque avant le snap ZC.
