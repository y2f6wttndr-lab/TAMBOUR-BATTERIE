#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Nouveau pupitre TAMBOUR — clone du pupitre tactile, sortie Mackie étendu.

L'ANCIEN PROGRAMME N'EST PAS MODIFIÉ : ce fichier le charge en lecture seule comme
bibliothèque d'interface (mêmes touches, mêmes modules, mêmes dessins) puis remplace
uniquement la couche d'émission. Aucun NRPN TAMBOUR n'est envoyé.

Sorties : PUPITRE MC P1..P4 (virtuelles, reliées aux iPad A–D par rtpmidid/ALSA).
Chaque commande part en SysEx Mackie étendu (voir mackie_ext.py). Les réponses des
iPad (songmap, transport, bpm) restent les NRPN miroir existants, lus par le même
chemin d'entrée que l'ancien pupitre.

États séparés : .tambour_mackie_*.json ; au premier lancement ils sont copiés depuis
les fichiers de l'ancien pupitre si les nouveaux n'existent pas encore.
"""
import hashlib
import importlib.util
import os
import queue
import shutil
import sys
import threading

ICI = os.path.dirname(os.path.abspath(__file__))
if ICI not in sys.path:
    sys.path.insert(0, ICI)
from mackie_ext import encoder

ORIGINAL = os.environ.get("TAMBOUR_PUPITRE_ORIGINAL", "/home/azerty/pupitre_tambour.py")
PREFIXE = "PUPITRE MC"


def _charger_original():
    spec = importlib.util.spec_from_file_location("tambour_pupitre_original", ORIGINAL)
    if spec is None or spec.loader is None:
        raise RuntimeError("pupitre original introuvable : " + ORIGINAL)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


BASE = _charger_original()

# Les touches noires du clavier portent les mêmes numéros que les pads (par ex. 37, 39,
# 44, 46...) : le filtre par note de l'ancien pupitre les coupait aussi. On le neutralise
# ici et on réserve ces numéros uniquement sur le canal des pads (voir jouer_note_mpk).
BASE.MPK_PADS_RESERVES = ()

# Chemins d'état propres au nouveau pupitre (l'ancien reste sur ses fichiers).
_anciens = (BASE.ETAT_PATH, BASE.MIX_PATH, BASE.LAYOUT_PATH)
_dossier = os.environ.get("TAMBOUR_MACKIE_STATE", "/home/azerty")
BASE.ETAT_PATH = os.path.join(_dossier, ".tambour_mackie_pupitre.json")
BASE.MIX_PATH = os.path.join(_dossier, ".tambour_mackie_mixeur.json")
BASE.LAYOUT_PATH = os.path.join(_dossier, ".tambour_mackie_disposition.json")
try:
    for src, dst in zip(_anciens, (BASE.ETAT_PATH, BASE.MIX_PATH, BASE.LAYOUT_PATH)):
        if not os.path.exists(dst) and os.path.exists(src):
            shutil.copyfile(src, dst)
except Exception as e:
    print("Amorçage des états Mackie :", e, flush=True)


class SortieMackie(BASE.SortieMIDI):
    """Remplace seulement l'émission. Les helpers ALSA (_clients) de l'ancien restent utilisés."""

    def __init__(self):
        self.port = None          # aucun port global : chaque commande part vers les sorties P1..P4
        self.sorties = []
        self.route_ok = False
        self.verrou = threading.Lock()   # le fil MPK et la boucle d'affichage partagent les sorties
        try:
            import mido
            self.mido = mido
        except Exception as e:
            self.mido = None
            print("MIDI indisponible :", e, flush=True)

    def verifier_route(self, force=False):
        return bool(self.route_ok)

    def _emettre(self, port, nom, valeur01):
        if self.mido is None:
            return False
        with self.verrou:
            port.send(self.mido.Message("sysex", data=list(encoder(nom, valeur01))))
        return True

    def nrpn(self, nom, valeur01):
        """Commande globale (bpm, playstop, mute:i…) -> toutes les sorties MK Mackie des iPad en ligne."""
        if self.mido is None:
            return False
        ok = False
        for port in list(self.sorties):
            try:
                ok = self._emettre(port, nom, valeur01) or ok
            except Exception as e:
                print("Envoi Mackie %s : %s" % (nom, e), flush=True)
        return ok

    def appui(self, nom):
        self.nrpn(nom, 1.0)
        self.nrpn(nom, 0.0)


class PupitreMackie(BASE.Pupitre):
    """Même Pupitre (interface et logique locale intactes), sortie Mackie étendue."""

    CANAL_PADS_MPK = 9   # canal MIDI 10, réglage usine des pads du MPK Mini Mk II

    def __init__(self):
        # Les notes du MPK sont jouées tout de suite par un fil dédié : la boucle
        # d'affichage peut s'arrêter ~0,3 s pour relancer aconnect, ce qui regroupait
        # les notes et les faisait paraître quantisées.
        self.file_mpk_notes = queue.Queue()
        super().__init__()
        self._fil_mpk = threading.Thread(target=self._boucle_mpk_notes, name="mpk-notes", daemon=True)
        self._fil_mpk.start()

    def _callback_mpk(self, msg):
        # Notes : fil dédié (latence de la boucle d'affichage supprimée).
        # Molettes : file habituelle, traitées par la boucle qui met l'écran à jour.
        if msg.type in ("note_on", "note_off"):
            self.file_mpk_notes.put(msg)
        else:
            self.file_mpk.put(msg)

    def _boucle_mpk_notes(self):
        while True:
            msg = self.file_mpk_notes.get()
            try:
                self.jouer_note_mpk(msg)
            except Exception as e:
                print("MPK note :", e, flush=True)

    def jouer_note_mpk(self, msg):
        # Les pads et le clavier peuvent émettre les mêmes numéros de note. On ne
        # réserve les notes des pads que sur le canal des pads (10 par défaut), pour
        # que les touches noires du clavier (canal 1) jouent normalement.
        if (msg.type in ("note_on", "note_off")
                and getattr(msg, "channel", -1) == self.CANAL_PADS_MPK
                and msg.note in BASE.MPK_PADS_BANQUE_A + BASE.MPK_PADS_BANQUE_B):
            return
        return super().jouer_note_mpk(msg)

    def ouvrir_sorties_pistes(self):
        if self.sorties_pistes:
            return
        try:
            import mido
            for i in range(BASE.MIX_N):
                try:
                    port = mido.open_output("%s P%d" % (PREFIXE, i + 1), virtual=True)
                    self.sorties_pistes.append(port)
                except Exception as e:
                    print("Sortie Mackie piste %d impossible : %s" % (i + 1, e), flush=True)
            self.midi.sorties = self.sorties_pistes
            if self.sorties_pistes:
                print("Sorties Mackie étendu ouvertes :", len(self.sorties_pistes), flush=True)
        except Exception as e:
            print("Sorties Mackie indisponibles :", e, flush=True)

    def relier_sorties_ipad(self):
        """Copie du routage ALSA de l'ancien, avec le préfixe PUPITRE MC à la place de PUPITRE."""
        if not self.sorties_pistes:
            return set()
        changees = set()
        try:
            cl = self.midi._clients()
            liens_alsa = self._liens_alsa()
            sources = {}
            for cid, c in cl.items():
                if not c["nom"].startswith("RtMidiOut Client"):
                    continue
                for pid, pnom in c["ports"]:
                    for slot in range(BASE.MIX_N):
                        if pnom.strip() == "%s P%d" % (PREFIXE, slot + 1):
                            sources[slot] = (str(cid), str(pid))
            for slot in range(BASE.MIX_N):
                src = sources.get(slot)
                if src is None:
                    continue
                cle_src = "%s:%s" % src
                d = self.ipad_du_slot(slot)
                cible = "%d:%d" % (d["cid"], d["pid"]) if d else None
                actuels = set(liens_alsa.get(cle_src, set()))
                if cible is not None and cible in actuels:
                    for dst in sorted(actuels - {cible}):
                        self._deconnecter(cle_src, dst)
                    self.liens_pistes[slot] = {"src": src, "dst": cible, "nom": d["nom"]}
                    continue
                self.liens_pistes.pop(slot, None)
                for dst in sorted(actuels):
                    self._deconnecter(cle_src, dst)
                if cible is None:
                    if actuels:
                        changees.add(slot)
                    continue
                r = BASE.subprocess.run(["aconnect", cle_src, cible], capture_output=True, text=True, timeout=1.5)
                if r.returncode == 0:
                    self.liens_pistes[slot] = {"src": src, "dst": cible, "nom": d["nom"]}
                    changees.add(slot)
                    print("Sortie MC %s -> %s (%s)" % ("ABCD"[slot], d["nom"], cible), flush=True)
                else:
                    print("Lien MC %s -> %s : %s" % ("ABCD"[slot], d["nom"], (r.stderr or r.stdout).strip()), flush=True)
            self.midi.route_ok = bool(self.liens_pistes)
        except Exception as e:
            print("Connexion des sorties Mackie impossible :", e, flush=True)
            self.midi.route_ok = bool(self.liens_pistes)
        return changees

    @staticmethod
    def _deconnecter(src, dst):
        BASE.subprocess.run(["aconnect", "-d", src, dst], capture_output=True, text=True, timeout=1.5)

    def _cc_piste(self, i, controle, valeur):
        # Plus aucun Control Change brut (donc plus aucun NRPN) : tout passe par le codec Mackie étendu.
        return False

    def nrpn_piste(self, i, nom, valeur01):
        if i < 0 or i >= len(self.sorties_pistes) or self.ipad_du_slot(i) is None:
            return False
        try:
            with self.midi.verrou:
                self.sorties_pistes[i].send(self.midi.mido.Message("sysex", data=list(encoder(nom, valeur01))))
            return True
        except Exception as e:
            print("Envoi Mackie %s vers iPad %s : %s" % (nom, "ABCD"[i], e), flush=True)
            return False

    def cc_fixe_piste(self, i, controle, valeur):
        """La table fixe canal 16 de l'ancien (cut:0..7 = CC 9..16) devient des commandes nommées Mackie."""
        t = int(controle) - 9
        if 0 <= t < 8:
            return self.nrpn_piste(i, "cut:%d" % t, max(0.0, min(1.0, float(valeur) / 127.0)))
        return False


# Injection dans le module original chargé en mémoire : même un simple import du nouveau
# module n'instancie jamais l'ancienne SortieMIDI (aucun port NRPN, aucune route BLE).
BASE.SortieMIDI = SortieMackie
BASE.Pupitre = PupitreMackie


if __name__ == "__main__":
    empreinte = hashlib.sha256(open(ORIGINAL, "rb").read()).hexdigest()
    print("Pupitre Mackie étendu · original intact SHA-256", empreinte, flush=True)
    BASE.main()
