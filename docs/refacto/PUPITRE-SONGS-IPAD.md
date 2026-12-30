# Pupitre Pi — reconnexion MIDI automatique, MATRICE duplicable et SONG par tiers

Mise à jour du 30/12/2026 sur le Pi TAMBOUR (`azerty@192.168.1.45`,
`/home/azerty/pupitre_tambour.py`, service `tambour-pupitre.service`).

## Reconnexion MIDI automatique

Symptôme constaté : après un redémarrage de `rtpmidid`, les ports ALSA
`rtpmidid:iPad` et `rtpmidid:iPad (2)` reviennent avec le même nom et les mêmes
numéros `128:3` / `128:2`. Le pupitre croyait ses liens encore actifs (cache
`liens_pistes`) et ne rappelait pas `aconnect` : les sorties `PUPITRE P1/P2` et
les entrées miroir restaient déconnectées jusqu'au redémarrage du service.

Correction :

- `_liens_alsa()` relit les liens réellement actifs dans `aconnect -l` ;
- `relier_sorties_ipad()` et `ouvrir_entrees_ipads()` sont revérifiés à chaque
  tour (même si la liste des pads n'a pas changé) et rétablissent seuls les
  liens manquants ; une entrée mido dont le lien a disparu est refermée et rouverte ;
- une initialisation complète des réglages est renvoyée aux tranches reconnectées.

Test réel : `sudo systemctl restart rtpmidid` sans toucher au pupitre → les
sorties A/B et les entrées miroir se rétablissent automatiquement en quelques
secondes.

## MATRICE d'origine, duplicable à volonté

Les modules `miroir1` / `miroir2` et l'onglet SONGS de l'essai précédent sont
supprimés. Il reste les cinq modules d'origine (`transport`, `matrice`,
`pistes`, `mixeur`, `padxy`) et le module **MATRICE** peut être choisi dans
chacun des trois tiers, autant de fois qu'on veut (2, 3…).

Chaque tiers qui affiche MATRICE a **son propre état**, dans
`.tambour_pupitre.json` :

- `matrice_ipads[z]` : sa sélection A / B / C / D (boutons à gauche du bouton SONG) ;
- `matrice_modes[z]` : son mode (`motif` ou `song`) ; par défaut `song`.

Changer un A–D ou le bouton SONG d'une MATRICE ne modifie ni les autres MATRICE,
ni la cible du clavier MPK (`ipadsel`, barre du MIXEUR). Chaque mode SONG lit la
carte de SON iPad (`song_data[slot]`) ; toucher une case pleine envoie
`seqslot:k` à cet iPad uniquement. La cible clavier/transport reste réglée par
la barre `CLAVIER MPK → iPAD` du MIXEUR.

Le bouton **SONG** est conservé à droite des A–D. Le mode MOTIF d'origine est
conservé. Pour ajouter un futur mode de MATRICE : l'ajouter à `MODES_MATRICE`,
poser son bouton dans le même en-tête et ajouter sa branche de rendu dans
`dessiner_matrice` ; le stockage par tiers est déjà en place.

Disposition actuelle enregistrée sur le Pi : `["matrice", "mixeur", "matrice"]`,
soit **MATRICE gauche = iPAD A · MIXEUR · MATRICE droite = iPAD B**, les deux en
SONG. Si on bascule le MIXEUR du centre en MATRICE, son état par défaut est
iPAD C en SONG. La migration de l'ancienne disposition
`["matrice","mixeur","miroir2"]` est automatique dans `charger_modules()`.

## SONG : demandes et reconnexion

- `slots_song_visibles()` renvoie les iPad distincts affichés par les MATRICE
  visibles en mode SONG (3 MATRICE A/B/C → 3 cartes) ;
- `demander_songs()` envoie `miroir:songs` à chaque iPad visible : relecture
  toutes les 1,5 s avec carte, nouvelle tentative toutes les 3 s sans réponse
  (iPad en veille ou application pas encore prête), donc reprise automatique
  dès que TAMBOUR répond ;
- `songmap:0..5`, `songcur`, `songpend` sont rangés par provenance
  (`song_data[slot]`) sans mélange entre les iPad ;
- lecture/BPM restent fournis par l'iPad choisi au clavier (`ipadsel`).

## Noms Bonjour, couleurs et clavier MPK

- Le nom de session RTP-MIDI reste souvent l'ancien (`iPad`, `iPad (2)`) même
  après un changement de nom dans iOS. `_hotes_rtp()` lit le nom Bonjour via
  `rtpmidid-cli.py status` (`ipad8.local` → `ipad 8`, `Ipad6.local` → `ipad 6`)
  et le mémorise dans `pupitres_hotes`. Il est affiché en haut de chaque MATRICE,
  dans le MIXEUR et dans la barre CLAVIER MPK. Un iPad renommé côté RTP est
  retrouvé par son nom d'hôte.
- Palette fixe par iPad : **A ipad 8 = bleu, B ipad 6 = ambre, C Drumcomputer 2
  = violet, D azerty’s iPad = vert**. Même couleur pour le nom et le titre de la
  MATRICE, le bouton SONG, les sélecteurs A–D des MATRICE et le sélecteur
  CLAVIER MPK → iPAD du MIXEUR. Les boutons A/B du crossfader restent bleu/ambre
  (ce sont les groupes du crossfader).
- Les A–D d'une MATRICE ne changent QUE l'affichage de cette MATRICE. Le clavier
  MPK vise uniquement l'iPad choisi dans la barre `CLAVIER MPK → iPAD` du MIXEUR.
- Pads du MPK Mini Mk II relevés sur le Pi : **banque A = notes 44..51**,
  **banque B = notes 32..39**. **Aucun mapping actif** : le mapping de sélection
  de piste (`sel:0..7`) a été retiré ; les pads sont réservés pour une future
  fonction, ne jouent pas de note et ne lancent rien. Le clavier (notes 60+)
  joue toujours la piste sélectionnée via `mpk:<note>`.
- Côté application iPad (`interface/ui-reseau.js`), le gestionnaire `mpk:` a
  été débarrassé de tout appel `CTRL.record` / `recordEnd` : une note du clavier
  MPK ne peut plus écrire dans le motif ni lancer la lecture, même avec REC armé.

## Vérifications

- `outils/tester-pupitre-pi-matrices.py` (hors service, `SDL_VIDEODRIVER=dummy`) :
  migration de disposition, demandes SONG pour 2 puis 3 MATRICE, sélection A–D
  indépendante par tiers, bouton SONG indépendant par tiers, mode MOTIF
  conservé, cartes SONG séparées A/B/C, chargement `seqslot`, rendu simultané
  de 3 MATRICE avec A/B/C surlignée et bouton SONG à droite, menu des 5 modules.
- `outils/tester-pupitre-pi-reconnexion.py` : parseur ALSA et réparation des
  sorties/entrées après perte des liens avec les mêmes numéros de ports.
- Capture framebuffer du 30/12 12:53 : `MATRICE` gauche A · `MIXEUR` · `MATRICE`
  droite B, boutons `SONG` actifs et A/B/C/D visibles. Les cartes affichent
  `MIROIR EN ATTENTE…` : les iPads ne répondaient pas encore à `miroir:songs`
  au moment de la capture ; le Pi réessaie toutes les 3 s sans redémarrage.
- Code installé : SHA-256 `ad11f6d01d72bd2db115863e66a99daaf9d3ec010461c34eaedee45a8eaf09ae`.
- Pads MPK vérifiés dans `outils/tester-pupitre-pi-matrices.py` : notes banque A
  44..51 et banque B 32..39 → aucun envoi (plus de `sel:`), note-off ignoré,
  clavier `mpk:60` inchangé.
- Sauvegardes Pi : `pupitre_tambour.py.avant-matrices-multi-instances-20261230`,
  `.tambour_pupitre.json.avant-matrices-multi-instances-20261230`,
  `.tambour_disposition.json.avant-matrices-multi-instances-20261230`
  (ainsi que les sauvegardes des étapes précédentes).
