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
import time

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
    CANAL_EFFETS_MPK = 10  # canal MIDI 11 : pads d'effets du Programme 2
    # Banque A du programme actif : pads 1..8 (notes 44..51) -> pistes 1..8.
    # Chaque pad déclenche le son de base de sa piste (cible trig:<piste>).
    PADS_PISTES_MPK = {44: 0, 45: 1, 46: 2, 47: 3, 48: 4, 49: 5, 50: 6, 51: 7}
    # Programme 2 : Banque A -> STRAWBERRY 0–7, Banque B -> VANILLA 8–15.
    EFFETS_PADS_MPK = {
        37: 0, 36: 1, 42: 2, 82: 3, 40: 4, 38: 5, 46: 6, 44: 7,   # Banque A (A1..A8)
        48: 8, 47: 9, 45: 10, 43: 11, 49: 12, 55: 13, 51: 14, 53: 15,  # Banque B (B1..B8)
    }

    def __init__(self):
        # Les notes du MPK sont jouées tout de suite par un fil dédié : la boucle
        # d'affichage peut s'arrêter ~0,3 s pour relancer aconnect, ce qui regroupait
        # les notes et les faisait paraître quantisées.
        self.file_mpk_notes = queue.Queue()
        super().__init__()
        self.mpk_axe_cible = None
        self.mpk_pad_slot = None
        self.mpk_pads_tenus = {}
        self.mpk_mode_fx = False
        self.mpk_effet_actif = None
        self.mpk_effet_slot = None
        self.mpk_effets_tenus = {}
        self.mpk_effets_ordre = []
        self._mpk_verif = 0.0
        self._fil_mpk = threading.Thread(target=self._boucle_mpk_notes, name="mpk-notes", daemon=True)
        self._fil_mpk.start()

    def _callback_mpk(self, msg):
        # Notes et joystick (pitch bend / molette) : fil dédié, hors de la boucle
        # d'affichage. Les potentiomètres K1..K8 restent dans la file habituelle.
        if (msg.type in ("note_on", "note_off")
                or msg.type == "pitchwheel"
                or (msg.type == "control_change" and msg.control == 1)):
            self.file_mpk_notes.put(msg)
        else:
            self.file_mpk.put(msg)

    def _boucle_mpk_notes(self):
        while True:
            msg = self.file_mpk_notes.get()
            try:
                if msg.type == "pitchwheel":
                    self.jouer_axe_mpk("pb", msg.pitch)
                elif msg.type == "control_change":
                    self.jouer_axe_mpk("mw", msg.value)
                elif getattr(msg, "channel", -1) == self.CANAL_PADS_MPK:
                    self.jouer_pad_mpk(msg)
                elif getattr(msg, "channel", -1) == self.CANAL_EFFETS_MPK:
                    self.jouer_pad_effet_mpk(msg)
                else:
                    self.jouer_note_mpk(msg)
            except Exception as e:
                print("MPK jeu :", e, flush=True)

    def jouer_axe_mpk(self, nom, brut):
        """Joystick MPK : en mode effets, le haut/bas règle l'intensité de l'effet
        joué par le pad tenu ; sinon X = pitch bend, Y = molette de la piste.

        Le CC 1 du joystick est le même que celui du potentiomètre K1 : il n'est
        plus envoyé à l'EQ de la piste 1. En attendant la nouvelle IPA (commande
        mpkax), l'ancienne application ignore ces deux commandes.
        """
        self.verifier_cible_mpk()
        if self.mpk_mode_fx and self.mpk_effet_actif is not None:
            if nom == "pb":
                return                         # mode effets : le gauche/droite ne sert pas
            if self.ipad_du_slot(self.ipad_sel) is not None:
                v = max(0.0, min(1.0, int(brut) / 127.0))
                self.nrpn_piste(self.ipad_sel, "pfxx:%d" % self.mpk_effet_actif, v)
            return
        if self.mpk_axe_cible is not None and self.mpk_axe_cible != self.ipad_sel:
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:pb", 0.5)
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:mw", 0.0)
        self.mpk_axe_cible = self.ipad_sel
        if self.ipad_du_slot(self.ipad_sel) is None:
            return
        if nom == "pb":
            v = (int(brut) + 8192) / 16383.0
        else:
            v = int(brut) / 127.0
        v = max(0.0, min(1.0, v))
        self.nrpn_piste(self.ipad_sel, "mpkax:" + nom, v)

    def verifier_cible_mpk(self):
        """Si le sélecteur CLAVIER MPK A/B/C/D change, relâcher les pads tenus
        (pistes et effets) sur l'ancien iPad et repartir sur le nouveau."""
        if self.mpk_pad_slot is not None and self.mpk_pad_slot != self.ipad_sel:
            for track, slot in list(self.mpk_pads_tenus.values()):
                self.nrpn_piste(slot, "trig:%d" % track, 0.0)
            self.mpk_pads_tenus.clear()
            self.mpk_pad_slot = None
        if self.mpk_effet_slot is not None and self.mpk_effet_slot != self.ipad_sel:
            for k, slot in list(self.mpk_effets_tenus.values()):
                self.nrpn_piste(slot, "pfx:%d" % k, 0.0)
            self.mpk_effets_tenus.clear()
            self.mpk_effets_ordre.clear()
            self.mpk_effet_slot = None
            self.mpk_effet_actif = None
            self.mpk_mode_fx = False

    def jouer_pad_mpk(self, msg):
        """Pads MPK (canal 10) : Banque A, notes 44–51 -> pistes 1–8, note de base.
        Le pad déclenche le son de sa piste sur l'iPad choisi (CLAVIER MPK A/B/C/D)."""
        self.verifier_cible_mpk()
        if msg.type == "note_on" and getattr(msg, "velocity", 0) > 0:
            self.mpk_mode_fx = False
        note = int(msg.note)
        track = self.PADS_PISTES_MPK.get(note)
        if track is None:
            return
        ch = int(getattr(msg, "channel", 0))
        cle = (ch, note)
        if msg.type == "note_on" and getattr(msg, "velocity", 0) > 0:
            if self.ipad_du_slot(self.ipad_sel) is None:
                return
            if cle in self.mpk_pads_tenus:
                old_track, old_slot = self.mpk_pads_tenus.pop(cle)
                self.nrpn_piste(old_slot, "trig:%d" % old_track, 0.0)
            slot = self.ipad_sel
            self.nrpn_piste(slot, "trig:%d" % track, max(0.01, min(1.0, msg.velocity / 127.0)))
            self.mpk_pads_tenus[cle] = (track, slot)
            self.mpk_pad_slot = slot
        else:
            entree = self.mpk_pads_tenus.pop(cle, None)
            if entree is None:
                return
            track, slot = entree
            self.nrpn_piste(slot, "trig:%d" % track, 0.0)

    def jouer_pad_effet_mpk(self, msg):
        """Pads MPK du Programme 2 (canal 11) : Banque A -> STRAWBERRY 0–7,
        Banque B -> VANILLA 8–15. Le joystick haut/bas règle l'intensité."""
        self.verifier_cible_mpk()
        note = int(msg.note)
        k = self.EFFETS_PADS_MPK.get(note)
        if k is None:
            return
        ch = int(getattr(msg, "channel", 0))
        cle = (ch, note)
        if msg.type == "note_on" and getattr(msg, "velocity", 0) > 0:
            if self.ipad_du_slot(self.ipad_sel) is None:
                return
            if not self.mpk_mode_fx:
                self.nrpn_piste(self.ipad_sel, "mpkax:pb", 0.5)
                self.nrpn_piste(self.ipad_sel, "mpkax:mw", 0.0)
            if cle in self.mpk_effets_tenus:
                old_k, old_slot = self.mpk_effets_tenus.pop(cle)
                self.nrpn_piste(old_slot, "pfx:%d" % old_k, 0.0)
                self.mpk_effets_ordre = [x for x in self.mpk_effets_ordre if x != (old_k, old_slot)]
            slot = self.ipad_sel
            # La page EFFETS suit la banque jouée : A -> STRAWBERRY (0),
            # B -> VANILLA (1), pour que la barre de l'effet soit visible.
            self.nrpn_piste(slot, "pfxpage:%d" % (0 if k < 8 else 1), 1.0)
            if k in (1, 4, 12):
                # PITCH, FILTER et VIBROFLANGE sont bipolaires : neutre = 0,5.
                # Ils repartent du centre à chaque appui, puis le joystick les règle.
                self.nrpn_piste(slot, "pfxx:%d" % k, 0.5)
            self.nrpn_piste(slot, "pfx:%d" % k, 1.0)
            self.mpk_effets_tenus[cle] = (k, slot)
            self.mpk_effets_ordre.append((k, slot))
            self.mpk_effet_actif = k
            self.mpk_effet_slot = slot
            self.mpk_mode_fx = True
        else:
            entree = self.mpk_effets_tenus.pop(cle, None)
            if entree is None:
                return
            k, slot = entree
            self.nrpn_piste(slot, "pfx:%d" % k, 0.0)
            self.mpk_effets_ordre = [x for x in self.mpk_effets_ordre if x != (k, slot)]
            if self.mpk_effets_ordre:
                self.mpk_effet_actif, self.mpk_effet_slot = self.mpk_effets_ordre[-1]
            else:
                self.mpk_effet_actif = k
                self.mpk_effet_slot = slot

    def jouer_note_mpk(self, msg):
        self.verifier_cible_mpk()
        if (msg.type == "note_on" and getattr(msg, "velocity", 0) > 0
                and not self.mpk_effets_tenus):
            self.mpk_mode_fx = False
        return super().jouer_note_mpk(msg)

    def relacher_mpk(self):
        """Le MPK a disparu : relâcher pistes et effets tenus, ne pas laisser
        de note ou d'effet bloqué."""
        for track, slot in list(self.mpk_pads_tenus.values()):
            self.nrpn_piste(slot, "trig:%d" % track, 0.0)
        self.mpk_pads_tenus.clear()
        self.mpk_pad_slot = None
        for k, slot in list(self.mpk_effets_tenus.values()):
            self.nrpn_piste(slot, "pfx:%d" % k, 0.0)
        self.mpk_effets_tenus.clear()
        self.mpk_effets_ordre.clear()
        self.mpk_effet_slot = None
        self.mpk_effet_actif = None
        self.mpk_mode_fx = False
        if self.mpk_axe_cible is not None:
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:pb", 0.5)
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:mw", 0.0)
            self.mpk_axe_cible = None

    def lire_mpk(self):
        """Surveille la présence du MPK pour se reconnecter seul après un débranchement."""
        maintenant = time.monotonic()
        if maintenant - self._mpk_verif > 2.0:
            self._mpk_verif = maintenant
            try:
                import mido
                present = any(n.startswith("MPK Mini Mk II:") for n in mido.get_input_names())
                if not present and self.mpk is not None:
                    self.relacher_mpk()
                    try:
                        self.mpk.close()
                    except Exception:
                        pass
                    self.mpk = None
                    self.mpk_essai = 0.0
                    print("MPK débranché", flush=True)
            except Exception:
                pass
        return super().lire_mpk()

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
