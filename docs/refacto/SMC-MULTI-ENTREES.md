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

## Correctif

- `@eugabrielsilva/capacitor-midi-device` est maintenant un fork local dans
  `plugins/capacitor-midi-device` (référence `file:` dans `package.json`).
  Le plugin Swift garde un dictionnaire de sources connectées et ne déconnecte
  que la même entrée lorsqu'elle est rouverte. Chaque connexion porte son
  `deviceNumber` en `refCon` ; chaque événement `MIDI_MSG_EVENT` contient
  désormais `device`.
- l'envoi utilise aussi le **nom** de la destination en plus de l'indice :
  les sources et destinations CoreMIDI ne sont pas forcément dans le même ordre.
- `midi-ios.js` conserve un analyseur d'octets par entrée (`paquets`), remet
  chaque message à l'entrée dont l'indice correspond et passe `deviceName`
  à `sendMIDIMessage`. Un message d'une source non écoutée est ignoré plutôt
  que d'être attribué à un autre appareil.
- Aucun changement du mapping `smc()` / `pages.js` : le SMC-Mixer garde son
  fonctionnement et le Pi Mackie étendu son propre namespace SysEx.

## Vérification

- `outils/tester-midi-ios-multi.js` : trois entrées (Réseau iPad 1,
  SMC-Mixer 1, SMC-Mixer 2) restent ouvertes ensemble, les messages sont
  attribués séparément, 50 messages SMC ne coupent pas le flux Pi, les
  parseurs SysEx sont indépendants, la sortie SMC-Mixer 2 est envoyée avec
  son nom et un indice inconnu n'est pas attribué.
- Tests existants `tester-midi-ios.js`, `tester-midi.js` et le mapping SMC
  passent.

**À faire pour l'activer sur iPad** : pousser le commit, laisser GitHub Actions
construire l'IPA, l'installer. Le code Swift ne peut pas être compilé ici
(Windows, pas de Xcode) : c'est le build macOS qui valide la compilation.
Sans nouvelle IPA, l'ancien module natif reste à une seule entrée.
