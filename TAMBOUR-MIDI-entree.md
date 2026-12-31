# TAMBOUR BATTERIE : entrée MIDI (pads, latence, enregistrement)

Dépôt : `y2f6wttndr-lab/TAMBOUR-BATTERIE`, commit lu : `5529c42` (31 déc. 2026).
Analyse par lecture du code uniquement. **Rien n'a été reproduit ni mesuré sur iPad.**

## Symptômes rapportés
- Un pad seul fonctionne ; plusieurs pads combinés donnent une sensation anormale.
- Difficulté à jouer librement un rythme.
- Latence MIDI à vérifier, avec une liaison filaire.

## 1. Priorité haute : perte possible de paquets MIDI

**Où :** dépendance `@eugabrielsilva/capacitor-midi-device` (version lue : 8.0.1 sur npm), fichier `ios/Plugin/CapacitorMIDIDevicePlugin.swift`, fonction `handleMidiPacketList`.

**Constat :** la liste et le premier paquet sont copiés dans des variables locales, puis `MIDIPacketNext` est appliqué à cette copie. Dès que la liste contient plusieurs paquets, les suivants sont lus au mauvais endroit : notes perdues ou corrompues.

**À faire**
- Parcourir la liste d'origine à partir de son pointeur (par exemple `unsafeSequence()`), sans copie locale.
- Lire les données de chaque paquet selon sa longueur réelle, y compris au-delà de 256 octets (SysEx).
- Livrer le correctif de façon reproductible (correctif versionné ou fork), pour que la compilation GitHub Actions le reprenne.
- Vérifier la version réellement installée par la compilation.

**Validation :** frapper 4 pads ensemble 50 fois ; le journal MIDI doit montrer 200 note-on et les 200 note-off correspondants.

## 2. Priorité haute : les pads se coupent entre eux

**Où :** `sources/moteur` (assemblé dans `moteur/moteur.js`) : `drumDef`, `drumHit`, `NOTEMAP`.

**Constat**
- Une piste batterie a `poly: 1` par défaut : un nouveau coup coupe le précédent.
- Sur le canal 10, plusieurs notes partagent une piste (par exemple 37 à 40 vont toutes sur T3 ; 41 et 43 sur T2).
- Les groupes « choke » coupent aussi d'une piste à l'autre.

**À faire :** confirmer les notes et le canal envoyés par le contrôleur, puis choisir avec le propriétaire entre plus de polyphonie par défaut ou une répartition d'un pad par piste. Préserver les réglages des projets existants.

## 3. Latence et régularité (à mesurer avant de modifier)

- Le module natif repasse chaque paquet par le fil principal (`DispatchQueue.main.async`), partagé avec l'interface.
- L'heure CoreMIDI du paquet n'est pas transmise ; `midi-ios.js` date la note à son arrivée en JavaScript.
- Lecture arrêtée, un son batterie absent du cache est calculé au moment de la frappe (`getBuf`).
- Réglage audio par défaut : STABLE (tampon demandé 12 ms). Sur iPad Air 2 sans réglage préalable : TRÈS STABLE (`playback`).

**À faire :** mesurer le temps entre la réception CoreMIDI, l'arrivée en JavaScript et le déclenchement du son, avec un pad puis quatre, lecture arrêtée puis en marche. Mesurer aussi la latence acoustique (frappe et son enregistrés ensemble).

## 4. Enregistrement quantisé (évolution séparée)

**Où :** `interface/controle.js`, fonctions `record` et `recordEnd`.

**Constat, pour le jeu hors arpège**
- Chaque note est placée sur le pas le plus proche.
- Deux coups sur le même pas et la même piste : le second remplace le premier.
- Vélocité réduite à accent ou normal ; durée arrondie à des valeurs fixes.

**Piste de solution :** le séquenceur sait déjà rejouer plusieurs coups dans un pas avec décalage, vélocité et durée (`st.sm`). Ajouter un choix **REC LIBRE / QUANTISÉ**. Le décalage ne pouvant pas être négatif, une note jouée en avance doit être rangée à la fin du pas précédent.

## En direct, à ne pas confondre
L'arpège allumé sur une piste synthé aligne volontairement les notes sur sa grille. Le couper pendant les tests.

## Ordre conseillé
1. Correctif des paquets (section 1), puis test à 4 pads.
2. Vérification des coupures (section 2).
3. Mesures de latence (section 3).
4. REC LIBRE (section 4).
