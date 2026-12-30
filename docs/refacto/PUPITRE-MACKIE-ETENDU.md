# Pupitre Pi — nouveau programme Mackie étendu

Mise à jour du 30/12/2026. L'ancien pupitre n'est pas modifié :
`/home/azerty/pupitre_tambour.py` reste au SHA-256
`ad11f6d01d72bd2db115863e66a99daaf9d3ec010461c34eaedee45a8eaf09ae`,
et `tambour-pupitre.service` reste actif.

## Deux programmes séparés

| | Ancien | Nouveau |
|---|---|---|
| Programme | `/home/azerty/pupitre_tambour.py` | `/home/azerty/pupitre-mackie/pupitre_mackie.py` |
| Service | `tambour-pupitre.service` (actif) | `tambour-pupitre-mackie.service` (installé, désactivé) |
| Sorties | `PUPITRE P1..P4` | `PUPITRE MC P1..P4` |
| Émission | NRPN canal 15 + table fixe canal 16 | SysEx Mackie étendu |
| États | `.tambour_pupitre.json`, `.tambour_mixeur.json`, `.tambour_disposition.json` | `.tambour_mackie_*.json` |

Le nouveau module importe l'ancien **en lecture seule** comme bibliothèque d'interface
et de logique locale, puis remplace uniquement `SortieMIDI`, l'ouverture des sorties,
leur routage vers les iPad et l'émission (`nrpn`, `nrpn_piste`, `cc_fixe_piste`).
Les deux services ont `Conflicts=tambour-pupitre.service` : ils ne tournent jamais
ensemble. Le nouveau n'est pas activé au démarrage.

## Profil Mackie étendu

L'application TAMBOUR a déjà son chemin SMC-Mixer standard, qui ne couvre pas SONG,
MATRICE, PAD XY, MPK et les réglages par iPad. Pour retrouver **tout** l'ancien
pupitre sans réécrire son interface, chaque commande nommée est encapsulée dans un
SysEx court, reconnaissance `F0 7D 54 4D 43 31` (« TMC1 », identifiant non commercial) :

    F0 7D 54 4D 43 31  <nom ASCII> 3D <valeur 0..16383 en décimal ASCII> F7

C'est un **profil Mackie étendu propre à TAMBOUR**, pas le protocole d'un SMC-Mixer
standard : un vrai SMC continue d'utiliser le chemin Mackie historique. Les autres
appareils MIDI n'émettent pas cette signature.

- émetteur : `pupitre-mackie/mackie_ext.py` ;
- décodeur : `interface/ui-mackie-ext.js`, chargé après `ui-reseau.js` ;
- `interface/midi.js` remet le SysEx à `MACKIE_EXT.recv` avant de l'ignorer ;
- le décodeur rejoue la commande nommée dans le décodeur TAMBOUR existant
  (`NET.recv`) : mêmes actions, mêmes réglages, mêmes réponses miroir ;
- `midi-ios.js` transmet désormais le SysEx complet (plusieurs paquets et horloge
  intercalée compris). Un SysEx étranger reste ignoré en aval ;
- les réponses des iPad (`songmap`, `etat:lecture`, `bpm`) restent sur le chemin
  miroir existant, donc le haut de page et la MATRICE SONG sont inchangés.

Le nouveau programme **exige l'application iPad mise à jour** (fichier unique ou
future IPA avec `ui-mackie-ext.js`). L'ancienne application ignore ce SysEx.

## Tests

- `python3 pupitre-mackie/mackie_ext.py` : codec, bornes, refus des noms invalides.
- `node outils/tester-mackie-ext.js` : codec JS, trames invalides, rejeu exact dans
  `NET.recv`, source MIDI conservée ; intégré à `outils/tester.js`.
- `node outils/tester-midi-ios.js` : SysEx sur deux paquets avec horloge intercalée.
- Chrome headless, application réelle, entrée/sortie MIDI simulées :
  `sel:5` change la piste, `cut:2` passe à 0,25, `miroir:songs` produit la carte SONG,
  `mpk:60` ne lève pas, un nom inconnu est ignoré, l'ancien NRPN fonctionne encore.
- Essai sur le Pi, ancien service actif, sans démarrer le nouveau service :
  `PupitreMackie()` ouvre exactement `PUPITRE MC P1..P4` et ses états séparés ;
  les fonctions d'émission (piste, tone, BP, volume, cut, PAD XY, transport, mute)
  ont produit 79 messages, **tous** SysEx Mackie étendu, aucun NRPN/CC/note brut.

## Menu de démarrage : CLASSIQUE ou MACKIE

Le 30/12 après-midi, le choix au boot est installé sur le Pi :

- `tambour-choix-interface.service` est **enabled** ; `tambour-pupitre.service` et
  `tambour-pupitre-mackie.service` sont **disabled** (démarrage uniquement par le menu) ;
- `/home/azerty/pupitre-mackie/choisir_interface.py` dessine sur `/dev/fb0` deux
  grandes zones tactiles **CLASSIQUE** (ambre) et **MACKIE** (cyan), avec compte à
  rebours de 20 s ;
- le choix est mémorisé dans `/home/azerty/.tambour_interface_choisie` ; sans
  toucher, le dernier choix est repris (CLASSIQUE au premier démarrage) ;
- le menu démarre le service choisi par `systemctl start --no-block` puis quitte.
  Le service choisi dessine ensuite son pupitre normalement. Aucun écran de menu
  ne reste affiché.

Essai réel : menu capturé sur le framebuffer, appui tactile sur MACKIE → choix
`mackie` mémorisé, service `tambour-pupitre-mackie.service` actif, ancien arrêté.
Le journal du nouveau pupitre a reçu `Miroir SONG actif : iPad A (iPad)`,
`Miroir transport actif : iPad` et `Miroir lecture : LECTURE` : l'application
iPad mise à jour répond au profil Mackie étendu. Le repli automatique a aussi été
essayé sur un faux framebuffer : sans toucher, CLASSIQUE est choisi et mémorisé.

Pour choisir Mackie au prochain boot : toucher MACKIE, ou attendre le compte à
rebours si le dernier choix mémorisé est déjà MACKIE.

## Bascule et retour arrière

À faire seulement après avoir installé l'application iPad mise à jour :

    sudo systemctl stop tambour-pupitre.service
    sudo systemctl start tambour-pupitre-mackie.service

Retour immédiat :

    sudo systemctl stop tambour-pupitre-mackie.service
    sudo systemctl start tambour-pupitre.service

Les deux services restent volontairement disabled : ne pas les réactiver en même
temps que le service de choix, sinon ils doublonneraient le menu au boot.
