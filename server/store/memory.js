'use strict';
/* Moteur de SIMULATION : une base de documents en mémoire, avec la même interface et les mêmes règles que le moteur MongoDB
   (mêmes collections, mêmes documents, mêmes contraintes d'unicité, mêmes transitions atomiques).
   Sert à développer, démontrer et tester sans installer MongoDB. Les données disparaissent à l'arrêt,
   sauf si MEMORY_FILE est défini (instantané JSON). NE PAS UTILISER EN PRODUCTION.

   Limite assumée : JavaScript exécute chaque opération d'un bloc, donc l'atomicité est « gratuite » ici.
   Elle n'est réellement prouvée que sur MongoDB (voir docs/ARCHITECTURE.md). */
const fs = require('node:fs');
const { statutFiscal, normaliser, LIBELLE_FILTRE, encaisse, resteDu } = require('../lib/domaine');
const { E } = require('../lib/errors');

const maintenant = () => new Date().toISOString();
const copie = x => (x === undefined || x === null ? null : structuredClone(x));
const pad5 = n => String(n).padStart(5, '0');

function creerStoreMemoire({ memoireFichier = '' } = {}) {
  const D = { parcelles: new Map(), paiements: new Map(), users: new Map(), journal: [], compteurs: new Map() };
  let minuteur = null;

  /* ---------- Instantané optionnel ---------- */
  function ecrireInstantane() {
    if (!memoireFichier) return;
    const tmp = memoireFichier + '.tmp';
    fs.mkdirSync(require('node:path').dirname(memoireFichier), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({
      parcelles: [...D.parcelles.values()], paiements: [...D.paiements.values()], users: [...D.users.values()],
      journal: D.journal, compteurs: Object.fromEntries(D.compteurs),
    }));
    fs.renameSync(tmp, memoireFichier);
  }
  function touche() {
    if (!memoireFichier || minuteur) return;
    minuteur = setTimeout(() => { minuteur = null; ecrireInstantane(); }, 300);
    minuteur.unref();
  }
  function chargerInstantane() {
    if (!memoireFichier || !fs.existsSync(memoireFichier)) return;
    const s = JSON.parse(fs.readFileSync(memoireFichier, 'utf8'));
    s.parcelles.forEach(p => D.parcelles.set(p._id, p));
    s.paiements.forEach(p => D.paiements.set(p._id, p));
    s.users.forEach(u => D.users.set(u._id, u));
    D.journal = s.journal || [];
    Object.entries(s.compteurs || {}).forEach(([k, v]) => D.compteurs.set(k, v));
  }

  const suivantSync = nom => { const v = (D.compteurs.get(nom) || 0) + 1; D.compteurs.set(nom, v); return v; };

  /* ---------- Application d'un paiement sur la situation fiscale ---------- */
  function appliquer(parcelleId, annee, delta, strict) {
    const p = D.parcelles.get(parcelleId);
    const f = p && p.fiscal.find(x => x.annee === annee);
    if (!f) throw E.metier('Aucune taxation pour cette parcelle et cette année.', 'TAXATION_ABSENTE');
    if (strict && delta > 0 && f.reste < delta) throw E.metier('Le montant dépasse le reste à payer.', 'MONTANT_SUPERIEUR_AU_RESTE');
    f.paye += delta;
    f.reste -= delta;
  }
  function confirmerInterne(x, strict) {
    appliquer(x.parcelleId, x.annee, x.montantCents, strict);          // peut lever une erreur : rien n'est encore modifié sur x
    const annee = Number(maintenant().slice(0, 4));
    x.numeroRecu = `R${annee}-${pad5(suivantSync('recu' + annee))}`;   // numéro attribué seulement à la confirmation : pas de trou dans la série
    x.statut = 'Confirmé';
    x.confirmeLe = maintenant();
    x.majLe = x.confirmeLe;
  }

  /* ---------- Filtres ---------- */
  function filtrerParcelles({ q, commune, statut, annee }) {
    const nq = q ? normaliser(q) : '';
    return [...D.parcelles.values()].filter(p => {
      if (commune && p.commune !== commune) return false;
      if (nq && !p.recherche.includes(nq)) return false;
      if (statut && statut !== 'tous') {
        const f = p.fiscal.find(x => x.annee === annee);
        if (statut === 'en_retard') return !!f && f.reste > 0;
        return statutFiscal(f) === LIBELLE_FILTRE[statut];
      }
      return true;
    });
  }
  const page = (liste, p, l) => liste.slice((p - 1) * l, p * l);

  /* ---------- Parcelles ---------- */
  const parcelles = {
    async insert(doc) {
      if (D.parcelles.has(doc._id)) throw E.conflit('Cette parcelle existe déjà.', 'DOUBLON');
      D.parcelles.set(doc._id, copie(doc)); touche();
    },
    async get(id) { return copie(D.parcelles.get(id)); },
    async updateInfo(id, patch) {
      const p = D.parcelles.get(id);
      if (!p) return null;
      for (const [k, v] of Object.entries(patch)) { if (v === null) delete p[k]; else p[k] = copie(v); }
      p.majLe = maintenant(); touche();
      return copie(p);
    },
    async remove(id) {
      if (!D.parcelles.has(id)) return false;
      for (const x of D.paiements.values()) if (x.parcelleId === id) throw E.conflit('Cette parcelle a des paiements : elle ne peut pas être supprimée.', 'PARCELLE_AVEC_PAIEMENTS');
      D.parcelles.delete(id); touche();
      return true;
    },
    async list(filtre, pg, limit) {
      const tous = filtrerParcelles(filtre).sort((a, b) => (a._id < b._id ? -1 : 1));
      return { items: page(tous, pg, limit).map(copie), total: tous.length };
    },
    async listerTout(filtre) {                                           // pour les exports : curseur dans MongoDB
      return filtrerParcelles(filtre).sort((a, b) => (a._id < b._id ? -1 : 1)).map(copie);
    },
    async near({ lng, lat, rayonM, limit }) {
      const R = 6371000, rad = d => d * Math.PI / 180;
      const dist = (a, b) => {
        const dLat = rad(b[1] - a[1]), dLng = rad(b[0] - a[0]);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
      };
      return [...D.parcelles.values()].filter(p => p.position)
        .map(p => ({ p, d: dist([lng, lat], p.position.coordinates) })).filter(x => x.d <= rayonM)
        .sort((a, b) => a.d - b.d).slice(0, limit).map(x => ({ ...copie(x.p), distanceM: Math.round(x.d) }));
    },
    async setTaxation(id, annee, du) {
      const p = D.parcelles.get(id);
      if (!p) return null;
      const f = p.fiscal.find(x => x.annee === annee);
      if (f) { f.du = du; f.reste = du - f.paye; }
      else { p.fiscal.push({ annee, du, paye: 0, reste: du }); p.fiscal.sort((a, b) => a.annee - b.annee); }
      p.majLe = maintenant(); touche();
      return copie(p);
    },
    /* Ouvre l'exercice : reprend la dernière taxe connue pour les parcelles qui n'ont encore rien à partir de cette année. */
    async ouvrirExercice(annee) {
      let n = 0;
      for (const p of D.parcelles.values()) {
        if (!p.fiscal.length || p.fiscal.some(x => x.annee >= annee)) continue;
        const derniere = p.fiscal[p.fiscal.length - 1];
        p.fiscal.push({ annee, du: derniere.du, paye: 0, reste: derniere.du }); n++;
      }
      if (n) touche();
      return n;
    },
    async annees() { return [...new Set([...D.parcelles.values()].flatMap(p => p.fiscal.map(f => f.annee)))].sort((a, b) => a - b); },
    async compter() { return D.parcelles.size; },
    async stats(annee) {
      const communes = new Map();
      const t = { taxees: 0, aJour: 0, partiel: 0, impaye: 0, dueCents: 0, encaisseCents: 0, resteCents: 0 };
      for (const p of D.parcelles.values()) {
        const f = p.fiscal.find(x => x.annee === annee);
        if (!f) continue;
        const c = communes.get(p.commune) || { commune: p.commune, taxees: 0, dueCents: 0, encaisseCents: 0, resteCents: 0 };
        c.taxees++; c.dueCents += f.du; c.encaisseCents += encaisse(f); c.resteCents += resteDu(f);
        communes.set(p.commune, c);
        t.taxees++; t.dueCents += f.du; t.encaisseCents += encaisse(f); t.resteCents += resteDu(f);
        const s = statutFiscal(f);
        if (s === 'À jour') t.aJour++; else if (s === 'Partiel') t.partiel++; else t.impaye++;
      }
      return { totaux: t, communes: [...communes.values()].sort((a, b) => b.dueCents - a.dueCents) };
    },
  };

  /* ---------- Paiements ---------- */
  const paiements = {
    async insert(doc, { confirmer = false } = {}) {
      if (D.paiements.has(doc._id)) throw E.conflit('Ce paiement existe déjà.', 'DOUBLON');
      if (doc.cleIdempotence) {
        for (const x of D.paiements.values()) if (x.cleIdempotence === doc.cleIdempotence) throw E.conflit('Clé d\'idempotence déjà utilisée.', 'DOUBLON');
      }
      const x = { ...copie(doc), statut: 'En attente', creeLe: doc.creeLe || maintenant(), majLe: maintenant() };
      if (confirmer) confirmerInterne(x, true);
      D.paiements.set(x._id, x); touche();
      return copie(x);
    },
    async get(id) { return copie(D.paiements.get(id)); },
    async getByCle(cle) {
      for (const x of D.paiements.values()) if (x.cleIdempotence === cle) return copie(x);
      return null;
    },
    async list({ parcelleId, statut, annee, mode }, pg, limit) {
      const tous = [...D.paiements.values()]
        .filter(x => (!parcelleId || x.parcelleId === parcelleId) && (!statut || x.statut === statut) && (!annee || x.annee === annee) && (!mode || x.mode === mode))
        .sort((a, b) => (a.creeLe === b.creeLe ? (a._id < b._id ? 1 : -1) : a.creeLe < b.creeLe ? 1 : -1));
      return { items: page(tous, pg, limit).map(copie), total: tous.length };
    },
    async listerTout({ annee }) {
      return [...D.paiements.values()].filter(x => !annee || x.annee === annee).map(copie);
    },
    async maj(id, patch) {
      const x = D.paiements.get(id);
      if (!x) return null;
      Object.assign(x, copie(patch), { majLe: maintenant() }); touche();
      return copie(x);
    },
    /* Changement d'état atomique : n'a lieu que si l'état actuel est dans `de`. C'est le verrou qui rend les webhooks répétés sans danger. */
    async transition(id, { de, vers, patch = {} }) {
      const x = D.paiements.get(id);
      if (!x) return { change: false, paiement: null };
      if (!de.includes(x.statut)) return { change: false, paiement: copie(x) };
      const avant = x.statut;
      if (vers === 'Confirmé' && avant !== 'Confirmé') {
        appliquer(x.parcelleId, x.annee, x.montantCents, false);       // argent déjà encaissé : un trop-perçu est accepté
        const annee = Number(maintenant().slice(0, 4));
        x.numeroRecu = `R${annee}-${pad5(suivantSync('recu' + annee))}`;
        x.confirmeLe = maintenant();
      } else if (avant === 'Confirmé' && vers !== 'Confirmé') {
        appliquer(x.parcelleId, x.annee, -x.montantCents, false);
      }
      Object.assign(x, copie(patch), { statut: vers, majLe: maintenant() }); touche();
      return { change: true, avant, paiement: copie(x) };
    },
    async parMode(annee) {
      const m = new Map();
      for (const x of D.paiements.values()) {
        if (x.statut !== 'Confirmé' || x.annee !== annee) continue;
        const e = m.get(x.mode) || { mode: x.mode, totalCents: 0, nombre: 0 };
        e.totalCents += x.montantCents; e.nombre++; m.set(x.mode, e);
      }
      return [...m.values()].sort((a, b) => b.totalCents - a.totalCents);
    },
  };

  /* ---------- Utilisateurs et journal ---------- */
  const users = {
    async insert(u) {
      for (const x of D.users.values()) if (x.login === u.login) throw E.conflit('Cet identifiant existe déjà.', 'DOUBLON');
      D.users.set(u._id, copie(u)); touche();
    },
    async get(id) { return copie(D.users.get(id)); },
    async getByLogin(login) { for (const u of D.users.values()) if (u.login === login) return copie(u); return null; },
    async list() { return [...D.users.values()].sort((a, b) => (a.nom < b.nom ? -1 : 1)).map(copie); },
    async update(id, patch) {
      const u = D.users.get(id);
      if (!u) return null;
      Object.assign(u, copie(patch)); touche();
      return copie(u);
    },
    async remove(id) { const ok = D.users.delete(id); if (ok) touche(); return ok; },
    async compter(role) { return [...D.users.values()].filter(u => !role || u.role === role).length; },
  };

  const journal = {
    async add(e) { D.journal.push({ ...e }); if (D.journal.length > 20000) D.journal.splice(0, D.journal.length - 20000); touche(); },
    async list(pg, limit) {
      const tous = [...D.journal].reverse();
      return { items: page(tous, pg, limit), total: tous.length };
    },
  };

  /* ---------- Maintenance : recalcule la situation fiscale à partir des paiements confirmés ---------- */
  async function reconcilier() {
    const totaux = new Map();
    for (const x of D.paiements.values()) {
      if (x.statut !== 'Confirmé') continue;
      const k = `${x.parcelleId}|${x.annee}`;
      totaux.set(k, (totaux.get(k) || 0) + x.montantCents);
    }
    let corrigees = 0;
    for (const p of D.parcelles.values()) {
      let modifie = false;
      for (const f of p.fiscal) {
        const paye = totaux.get(`${p._id}|${f.annee}`) || 0;
        if (f.paye !== paye || f.reste !== f.du - paye) { f.paye = paye; f.reste = f.du - paye; modifie = true; }
      }
      if (modifie) corrigees++;
    }
    if (corrigees) touche();
    return { parcellesCorrigees: corrigees };
  }

  return {
    nom: 'memory',
    async init() { chargerInstantane(); },
    async fermer() { if (minuteur) { clearTimeout(minuteur); minuteur = null; } ecrireInstantane(); },
    async ping() { return true; },
    async suivant(nom) { return suivantSync(nom); },
    parcelles, paiements, users, journal, reconcilier,
    /* Réservé aux tests : permet de fausser volontairement les totaux pour vérifier la réconciliation. */
    _donnees: D,
  };
}

module.exports = { creerStoreMemoire };
