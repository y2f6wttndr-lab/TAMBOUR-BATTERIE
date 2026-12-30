# SMC-Mixer + Pi — plusieurs entrées CoreMIDI simultanées

## Panne constatée

Quand un ou deux SMC-Mixer sont connectés en même temps que le réseau Pi,
le Pi et les SMC s'arrêtent. Le module externe
`@eugabrielsilva/capacitor-midi-device` 8.0.1 n'a qu'un seul
`connectedSource` : chaque `openDevice()` déconnecte l'entrée précédente.
Le pont `midi-ios.js` ouvrait toutes les sources ; seule la dernière restait
écoutée. Le Pi était donc coupé par le SMC, et avec deux SMC un seul restait actif.

Le décodage SMC lui-même n'était pas en cause : en simulation, fader (reprise
douce), molette relative et MUTE fonctionnent toujours.

## Correctif multi-entrées

- `@eugabrielsilva/capacitor-midi-device` est maintenant un fork local dans
  `plugins/capacitor-midi-device` (référence `file:` dans `package.json`).
  Le plugin Swift garde un dictionnaire de sources connectées et ne déconnecte
  que la même entrée lorsqu'elle est rouverte. Chaque connexion porte son
  `deviceNumber` en `refCon` ; chaque événement `MIDI_MSG_EVENT` contient
  désormais `device`.
- Les sorties sont de nouveau adressées par l'**indice** d'origine, celui qui
  pilotait correctement les voyants du SMC. L'adressage par nom essayé un temps
  pouvait envoyer les retours de LED au mauvais boîtier quand plusieurs appareils
  partagent un nom.
- `midi-ios.js` conserve un analyseur d'octets par entrée (`paquets`) et remet
  chaque message au port dont l'indice correspond. Quand le numéro fourni par le
  natif ne correspond à aucun port (ou qu'un ancien plugin n'envoie pas
  `device`), le message n'est pas perdu : il retombe sur la dernière entrée
  ouverte avec écouteur, comme avant le fork.
- Le routage par contenu complète l'attribution par indice : les SysEx (Pi) vont
  aux entrées réseau/virtuelles non SMC, les messages de surface (notes, CC,
  pitch bend) vont aux entrées SMC, les horloges restent attribuées par indice.
- Aucun changement du mapping `smc()` / `pages.js` : le SMC-Mixer garde son
  fonctionnement et le Pi Mackie étendu son propre namespace SysEx.

## Deux SMC-Mixer portent le même nom

Sur iPad, les deux boîtiers s'annoncent exactement sous le même nom
`SMC-Mixer`. Le pont leur donnait à tous les deux l'identifiant de port
`in-SMC-Mixer` / `out-SMC-Mixer` ; le second écrasait donc le premier. L'app ne
recevait qu'**un seul port SMC** alors que `interface/midi.js` sait déjà séparer
deux appareils de même nom (`SMC-Mixer` et `SMC-Mixer #2`). Résultat : un seul
appareil dans TAMBOUR, les deux boîtiers se retrouvaient en miroir, et l'un
pilotait l'autre.

Le correctif rend l'identifiant de port unique par indice natif
(`in-SMC-Mixer#0`, `in-SMC-Mixer#1`, …). L'app reçoit alors deux entrées et deux
sorties, crée deux appareils distincts et renvoie les voyants à chacun.

## Vérification

- `outils/tester-midi-ios-multi.js` : trois entrées (Réseau Pi, deux SMC-Mixer)
  restent ouvertes ensemble, les messages sont attribués séparément, 50 messages
  SMC ne coupent pas le flux Pi, les parseurs SysEx sont indépendants, et la
  sortie SMC-Mixer 2 est envoyée avec son indice.
- `outils/tester-midi-ios-doublon.js` : deux SMC-Mixer de même nom exact donnent
  deux entrées/sorties distinctes, les deux sources natives sont ouvertes et
  chaque message/retour reste sur son boîtier.
- `outils/tester-midi.js` : la façade MIDI affiche deux appareils SMC distincts
  (`SMC-Mixer` et `SMC-Mixer #2`).
- Tests existants `tester-midi-ios.js`, `tester-midi.js` et le mapping SMC
  passent.

**À faire pour l'activer sur iPad** : pousser le commit, laisser GitHub Actions
construire l'IPA, l'installer. Le code Swift ne peut pas être compilé ici
(Windows, pas de Xcode) : c'est le build macOS qui valide la compilation.
Sans nouvelle IPA, l'ancien pont reste à une entrée et les deux SMC restent
fusionnés en miroir.
