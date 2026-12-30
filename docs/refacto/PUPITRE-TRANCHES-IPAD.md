# Pupitre Pi — noms des iPad dans le mixeur, routage stable et switch clavier

Mise à jour du 28/12/2026 sur le Pi TAMBOUR (`/home/azerty/pupitre_tambour.py`, service
`tambour-pupitre.service`). Les sauvegardes de l’ancien code et des anciens états sont
sur le Pi : `*.avant-tranches-ipad`, `*.avant-resync-courte`, `*.avant-switch-ipad-tranche`.
La sauvegarde du dernier état avant le switch clavier global est
`*.avant-switch-clavier-global`. Celle d’avant le retrait du cadre de sélection est
`*.avant-sans-cadre-selection`.

![Pupitre après modification](pupitre-mixeur-ipad.png)

## Ce qui est affiché

- Les quatre tranches du MIXEUR affichent le **nom de l’iPad affecté** (iPad, iPad (2),
  Drumcomputer 2, azerty’s iPad) à la place de `PISTE 1` à `PISTE 4`.
- La lettre de l’iPad (A–D) et son état (EN LIGNE / HORS LIGNE / LIBRE) figurent juste
  en dessous du nom. Un nom hors ligne reste visible.
- Les quatre tranches ont le même contour neutre. Le cadre coloré autour de la
  tranche de l’iPad sélectionné a été retiré le 29/12/2026 ; la cible du clavier
  reste signalée par les boutons A–D remplis, dans la MATRICE et dans la barre
  CLAVIER MPK.
- Sous les quatre tranches et leurs boutons de groupe A/B du crossfader, une barre
  **CLAVIER MPK → iPAD** porte l’unique switch **A B C D** (bouton actif en couleur,
  ici D en rouge). Elle affiche le nom de l’iPad choisi pour le clavier.
- Ce switch **ne touche pas au mixeur** : les quatre tranches restent toutes actives
  en même temps sur leur iPad fixe (A = iPad, B = iPad (2), C = Drumcomputer 2,
  D = azerty’s iPad). Seules les notes du clavier MPK vont vers l’iPad sélectionné,
  une seule cible à la fois. Le switch est synchronisé avec le sélecteur A–D de la
  MATRICE (`ipadsel`, mémorisé dans `.tambour_pupitre.json`).
- Les boutons A/B bleu/ambre au-dessus de la barre restent les groupes du crossfader :
  ils n’ont pas changé de rôle.

## Routage

- Les quatre sorties virtuelles fixes `PUPITRE P1..P4` restent reliées aux iPad A–D
  **par leur nom** (A = iPad, B = iPad (2), C = Drumcomputer 2, D = azerty’s iPad).
  Le rang alphabétique ou le numéro de port RTP du moment n’est plus utilisé.
- Chaque tranche du mixeur garde son iPad fixe : volume, BASS/AIGU, BP FILTER et
  groupe sont toujours envoyés à la lettre de cette tranche, quel que soit l’iPad
  sélectionné au clavier. Les quatre tranches pilotent donc les quatre iPad ensemble.
- Le switch du bas et le sélecteur de la MATRICE choisissent seulement l’iPad cible
  des notes MPK et du miroir SONG (`ipadsel`).
- La sonde de transport, les demandes SONG et l’envoi des notes MPK ciblent la lettre
  stable, pas un index de `self.ipads`.

## Reconnexion et fluidité

Avant : chaque oscillation de `Drumcomputer 2` (rtpmidid/mDNS le retire et le remet
toutes les quelques secondes) faisait déconnecter/reconnecter les quatre sorties et
renvoyer tout le mixeur aux quatre iPad. Sur 5 min on relevait 81 changements
`iPads TAMBOUR`. À vide, 404 CC ont été observés en 20 s sur les ports iPad, dont
180 sur iPad (2) qui n’était pas la cible des sondes.

Après :

- `relier_sorties_ipad()` ne coupe/relie que la sortie dont la destination a changé.
- Une absence de moins de **30 s** sans réglage modifié ne renvoie pas le mixeur :
  au retour, seul le lien ALSA est rétabli (l’application iPad a conservé ses valeurs).
  Au-delà de 30 s, ou si un réglage a été touché pour cet iPad pendant l’absence, les
  réglages de la tranche affectée sont renvoyés.
- Les annonces NRPN et `bp_mode` ne sont plus vidés globalement à chaque oscillation.

Mesures finales sur le Pi (service actif, sans action utilisateur) :

| Mesure | Résultat |
|---|---:|
| Destination des sorties P1..P4 sur 20 s | A, B, D fixes ; seule C oscille (7 changements) |
| Trafic de réinitialisation sur A / B / C | 0 / 0 / 0 CC |
| Trafic résiduel sur D (sonde de transport 1,5 s) | 124 CC / 20 s |
| Cadence des sondes D | 1501,5 à 1525,5 ms pour 1500 ms demandés |
| Émission d’un groupe de sonde | médiane 1,01 ms, max 10,29 ms |
| Note MPK (NRPN + annonce du nom) | 2,79 ms, 13 CC |
| Note-off MPK | 1,28 ms, 4 CC |
| Volume (tour de molette à chaud) | 4,88 ms, 17 CC |
| BASS/AIGU à chaud | 22 à 30 ms, 64 CC |
| BASS/AIGU froid (réannonce NRPN) | 56 à 72 ms, 256 CC |
| CPU du processus en régime établi | environ 12 % d’un cœur |

Les temps sont mesurés sur le chemin `mido → ALSA` du Pi, avec les mêmes appels que
le pupitre ; ils ne comprennent pas le Wi‑Fi, le traitement CoreMIDI de l’iPad ni la
latence audio de l’iPad. La stabilité réseau de `Drumcomputer 2` reste à corriger côté
iPad/Wi‑Fi : rtpmidid continue de retirer/remettre son service, mais le pupitre et les
trois autres sorties n’en subissent plus les rafales.

## Vérifications

- Tests hors service sur le Pi (`SDL_VIDEODRIVER=dummy python3 outils/tester-pupitre-pi.py
  /home/azerty/pupitre_tambour.py`) : affectation stable par nom,
  envoi NRPN vers la bonne lettre, note-on/note-off MPK sur la lettre choisie,
  sélection d’un autre iPad au switch clavier sans changer le routage des quatre
  tranches du mixeur, clic réel sur le bouton B de la barre, non-envoi vers une lettre hors ligne,
  isolement des liens ALSA, initialisation d’une seule cible, courte coupure sans
  rafale, resynchronisation après absence > 30 s ou réglage fait hors ligne, rendu
  des quatre noms et de la barre `CLAVIER MPK → iPAD`, sans aucun texte `PISTE`
  dans le mixeur, contour neutre des quatre tranches même pour l’iPad sélectionné.
- Capture framebuffer relue : `docs/pupitre-mixeur-ipad.png` (avant :
  `docs/pupitre-mixeur-avant.png`).
- `systemctl is-active tambour-pupitre.service` : `active` ; code installé identique au
  fichier testé (SHA-256 `e5d3b89e69b6e64c57349a220c330f7971c52f85d430c3c33e3ce35ec73e87d9`).
