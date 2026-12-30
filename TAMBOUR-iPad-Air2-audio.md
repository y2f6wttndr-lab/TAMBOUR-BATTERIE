# TAMBOUR : optimisation audio pour iPad Air 2

Dépôt `y2f6wttndr-lab/TAMBOUR-BATTERIE`, commit `b49b90d` (30/12/2026).
Cible : iPad Air 2 (`iPad5,3` / `iPad5,4`), A8X, 2 Go, iPadOS 15.8 au maximum.

**Objectif : aucun craquement. La stabilité passe avant la latence.**

## Portée de l'analyse

- Lecture du code, graphe audio construit avec un AudioContext simulé, processeurs chronométrés avec Node.
- **Rien n'a été mesuré sur un iPad.** Les temps viennent d'un cœur serveur x86 (V8). Sur A8X avec JavaScriptCore, il faut s'attendre à plus lent, d'un facteur inconnu.
- Budget par bloc de 128 échantillons : **2,9 ms à 44,1 kHz**, 5,3 ms à 24 kHz. Tous les worklets le partagent.

## Résumé

| # | Point bloquant | Priorité | Certitude |
|---|---|---|---|
| B1 | Voix de synthé très coûteuses, régulateur inactif sur Safari | P0 | mesuré hors iPad + code |
| B2 | Qualité HAUTE par défaut sur Air 2 | P0 | code |
| B3 | Le mode ÉCO n'atteint pas les effets | P0 | code + simulation |
| B4 | Tampon de sortie possiblement bloqué à 128 échantillons | P0 | **à confirmer sur l'appareil** |
| B5 | Mastering permanent coûteux | P1 | mesuré hors iPad |
| B6 | 5 processeurs inutiles dans le graphe | P1 (gain modeste, facile) | code + simulation |
| B7 | Allocations dans le fil audio, réverbe recalculée en direct | P1 | code |
| B8 | Charge de l'interface pendant le toucher | P2 | non mesuré |

### Coûts mesurés (µs par bloc, hors iPad)

| Processeur | µs |
|---|---|
| Un synthé, 8 voix (voix / animal / nappe) | 1 260 à 1 670 |
| Un synthé, 4 voix | 625 à 850 |
| `tb-mst` actif / coupé | 280 à 320 / 21 |
| `tb-ins` avec EQ + filtre + LFO + compresseur, par piste | 126 |
| `tb-pfx` tous effets coupés / avec réverbe | 66 / 100 |
| `tb-synth` nappe **sans aucune note** | 40 à 46 |
| `tb-mix` neutre | 39 |
| `tb-dyn` (il y en a 4) | 12 |
| `tb-ins` neutre (il y en a 8) | 1 |

Voix forcées à 8 ou 4 et relancées en continu, préréglage par défaut. Le moteur FM n'a pas pu être chronométré.

## 0. Mesurer d'abord, sur l'Air 2

Relever avant toute modification, puis après chaque étape :

1. `RÉGLAGES › AUDIO` : tampon **DEMANDÉ / OBTENU** et fréquence.
2. `RÉGLAGES › DÉVELOPPEUR` : sonde `tb-sonde` (CHARGE, MAX, RETARDS, BLOCS PAR PAQUET), surveillance activée.
3. Scénarios de 10 min : (a) 4 pistes batterie seules, (b) 8 pistes avec synthés, (c) comme (b) en touchant et tournant les potards, (d) passage en arrière-plan puis retour.

Ne pas se fier à l'indicateur de charge de `RÉGLAGES › AUDIO` : sans `renderCapacity` (absent de Safari), il affiche le retard du fil **interface**, pas celui de l'audio. Il peut rester bas pendant que le son craque.

## B1. Voix de synthé et régulateur

**Constat**
- Un seul synthé à 8 voix prend 43 à 58 % du budget, même sur le cœur serveur.
- Quatre synthés à 4 voix (environ 2,5 à 3,4 ms) dépassent 2,9 ms.
- `sources/moteur/04a-regulateur.js:32` : `if(!LOAD.rc)` sort immédiatement. Sur Safari, les voix ne sont donc **jamais** réduites.
- Le plafond est appliqué **par piste**, pas au total.

**À faire**
- Ajouter un plafond de voix **global** pour l'Air 2. Point de départ : 8 voix au total, à ajuster avec la sonde.
- Alimenter le régulateur avec la charge de `tb-sonde` à la place de `renderCapacity`. Vérifier d'abord que l'horloge de la sonde est assez précise sur iOS 15.
- Ensuite seulement, profiler `Track.render` (`sources/worklet/07-voix-polyphonie.js`).

## B2. Qualité par défaut

**Constat** : `qualPref()` (`sources/moteur/04-contexte-audio.js:83`) renvoie HAUTE sans réglage enregistré. Aucun modèle d'iPad n'est détecté, alors que le commentaire du mode ÉCO cite l'Air 2.

**À faire**
- Au premier lancement, lire `devInfo().modele`. Si `iPad5,3` ou `iPad5,4` : qualité BASSE et latence `large` (23 ms).
- Enregistrer ces réglages **avant** `init()` (`devInfo` est asynchrone).
- Ne jamais écraser un choix déjà fait par l'utilisateur.
- Aujourd'hui, ÉCO demande `playback` à WebKit mais le natif suit toujours le réglage LATENCE (12 ms par défaut, `interface/ui-base.js:639`).
- Vérifier sur l'appareil que 24 kHz est bien accordé (le code retombe en silence sur la fréquence native en cas de refus).

Contrepartie : à 24 kHz, la bande passante s'arrête à 12 kHz.

## B3. Mode ÉCO incomplet

**Constat** : `sources/moteur/04-contexte-audio.js:29` construit toujours le graphe en `qualite:'haute'`. Même en ÉCO :
- les 9 waveshapers restent en suréchantillonnage 2x ;
- la réverbe n'est pas plafonnée à 1,6 s.

**Correctif** (avec B6, voir ci-dessous).

## B6. Processeurs inutiles

**Constat**
- Le plan crée 4 synthés `s5` à `s8` (`sources/moteur-audio/26-plan-standard.js:49`). `init()` en crée ensuite d'autres avec `mkNode`. Ceux du plan ne reçoivent jamais de note.
- Le plan DJ est monté même avec MODULE DJ = NON.
- Le second `tb-pfx` (`dj.fx`) n'est jamais piloté : `G.djfx` pointe sur `fx.jeu`.

**Correctif B3 + B6**, dans `buildGraph`, à la place des deux lignes `new TA.Moteur` et `moteur.monter` :

```js
const horsLigne=typeof OfflineAudioContext!=='undefined'&&c instanceof OfflineAudioContext;
const moteur=new TA.Moteur(c,{qualite:horsLigne?'haute':QN[QUAL]});
const plan=DJ_ON&&typeof TA.plan.avecDJ==='function'?TA.plan.avecDJ():TA.plan.standard();
const MORTS=/^(s[1-8]|dj\.(fx|tfx|d1|d2|decks))$/,mort=(x)=>MORTS.test(x.replace(/\.(out|fx|entree)$/,''));
plan.noeuds=plan.noeuds.filter(n=>!MORTS.test(n.id));plan.liens=plan.liens.filter(l=>!l.some(mort));
moteur.monter(plan);
```

Testé sur une copie du dépôt : assembleur, vérificateur et 31 suites de tests passent. Sur le graphe simulé avec DJ, les processeurs passent de 20 à 15. **Pas testé sur iPad** : vérifier le crossfader DJ, le rendu WAV et le son des synthés.

Gain CPU attendu de B6 seul : faible (environ 0,1 ms sur la machine de test).

## B4. Tampon de sortie

**Constat**
- Le code indique qu'iOS 15 impose 128 échantillons et que WebKit peut ignorer la demande native (`applyBuffer`, `TambourNatifPlugin.swift`).
- WebKit règle lui-même le tampon préféré quand un AudioWorklet tourne ([bug WebKit 251091](https://bugs.webkit.org/show_bug.cgi?id=251091), version plus récente qu'iOS 15).

**À faire**
- Lire **OBTENU** sur l'Air 2.
- Si environ 2,9 ms malgré 23 ms demandés : considérer 2,9 ms comme une contrainte fixe. B1, B3 et B5 deviennent alors obligatoires.
- Ne pas désactiver la session audio de WebKit pour forcer le tampon (risque de plantage déjà documenté dans le code).

## B5. Mastering

**Constat** : `tb-mst` est actif par défaut (`mstrDef().on = 1`) et c'est le processeur permanent le plus lourd.

**À faire** : en ÉCO, le couper par défaut ou créer une variante allégée (sans analyse 4 bandes ni EQ adaptative). Cela change le son : à valider par le propriétaire du projet.

## B7. Allocations et calculs ponctuels

- `sources/worklet/12-mixeur.js:49` : `bqc()` crée un tableau tous les 16 échantillons dès que le tilt n'est pas neutre. Écrire dans un tableau réutilisé, et ne recalculer que si le gain change.
- Chercher les autres appels à `bqc()` et les objets créés dans chaque `process()`.
- `sources/moteur-audio/11-traitements-reverb.js:72` : la réponse de la réverbe est refaite sur le fil principal à chaque cran de SIZE ou DAMP (24 ms pour 1,35 s et 49 ms pour 5,5 s, hors iPad). Attendre environ 180 ms après le dernier mouvement.
- `sources/commun/effets-jeu.js:84` : STUTTER et REVERSE calculent même coupés (historique). Voir si leur historique peut être écrit à moindre coût.

## B8. Interface

En ÉCO, l'affichage passe déjà à 30 images/s. À tester avec la sonde, scénario (c) :
- activer en ÉCO les classes `leger` et `sans-deco` ;
- couper les analyseurs et animations des écrans non visibles.

## Ordre de travail

1. Mesures de référence (section 0).
2. B3 + B6 (correctif fourni).
3. B2 (ÉCO automatique sur Air 2).
4. Mesurer, puis lire B4.
5. B1 (plafond global et régulateur).
6. B5 et B7.
7. B8 si des retards subsistent au toucher.

Modifier uniquement `sources/`, puis :

```sh
node outils/assembler.js && node outils/verifier.js && node outils/tester.js
```

Le manifeste utilisé est `sources/assemblage.json` (le `assemblage.json` à la racine semble périmé).

## Critères d'acceptation sur iPad Air 2

- Scénarios (a) à (d), 10 min chacun : **zéro paquet en retard** à la sonde et aucun craquement à l'oreille.
- Charge moyenne visée sous 60 %, maximum sous 85 %.
- Le tampon et la fréquence obtenus sont notés dans le rapport.

## Non bloquant

- Installation : la cible iOS 15 est correcte (`Package.swift`).
- Recherche ciblée d'API JavaScript trop récentes pour iOS 15 : rien trouvé (contrôle partiel).
- `color-mix()` dans le CSS n'est pas pris en charge avant iOS 16.2 : défaut visuel seulement.
