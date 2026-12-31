# Correctif TAMBOUR — paquets CoreMIDI

Ce dossier est la copie locale du paquet npm
`@eugabrielsilva/capacitor-midi-device` **8.0.1**, et non une nouvelle version
publiée du module amont.

- Paquet amont : https://registry.npmjs.org/@eugabrielsilva/capacitor-midi-device/-/capacitor-midi-device-8.0.1.tgz
- SHA-1 du paquet npm vérifié avant extraction : `2a221fc533ab3a95c74fbe21cf26b8a8762c68b7`
- Commit amont correspondant : `fa9fb1195e6ed65241af8401b5dd6b3066c85699`
- Licence : MIT, conservée dans `LICENSE`.
- Marqueur dans `package.json` : `tambourCorrectif: "paquets-midi-1"`.

## Modification

`ios/Plugin/CapacitorMIDIDevicePlugin.swift` utilise désormais
`ios/Plugin/MIDIPacketListReader.swift` pour traiter `MIDIPacketList`.

La version 8.0.1 copiait le premier paquet dans une variable locale, puis
appelait `MIDIPacketNext` sur cette copie : les paquets suivants d'une même
liste étaient lus hors de la mémoire d'origine. La lecture des données était
de plus limitée au tuple fixe de 256 octets.

Le lecteur local :

- part du pointeur de la liste CoreMIDI d'origine ;
- avance avec `MIDIPacketNext` sur le paquet réellement placé dans cette liste ;
- lit `packet.length` octets à l'adresse réelle des données, y compris pour un
  SysEx de plus de 256 octets.

Le reste du module (pont JavaScript, Android, web, envoi de messages) est
inchangé. Les limites de l'envoi de SysEx de plus de 256 octets restent donc
celles de la version 8.0.1.

## Tests

- `scripts/tester-midi-natif.sh` compile et exécute, sur macOS, le lecteur et
  `tests/MIDIPacketListReader/main.swift`.
- `scripts/build-ipa.sh` appelle ce test avant la compilation et vérifie le
  module réellement installé avec `outils/verifier-midi-natif.js`.
