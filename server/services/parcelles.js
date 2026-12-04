'use strict';
/* Service Parcelles : validation, règles métier, présentation. N'écrit aucune requête de base : tout passe par store.parcelles. */
const V = require('../lib/validate');
const { E } = require('../lib/errors');
const { presenterPaiement } = require('./paiements');
const { COMMUNES, FILTRES_STATUT, normaliser, cleRecherche, statutFiscal, anneeCourante } = require('../lib/domaine');

const SANS_TAXATION = annee => ({ annee, duCents: 0, payeCents: 0, resteCents: 0, statut: 'Non taxée' });

function presenter(d, annee, { detail = false } = {}) {
  const fiscal = d.fiscal.map(f => ({ annee: f.annee, duCents: f.du, payeCents: f.paye, resteCents: f.reste, statut: statutFiscal(f) }));
  const out = {
    id: d._id, adresse: d.adresse, commune: d.commune, quartier: d.quartier,
    responsable: { nom: d.responsable.nom, telephone: d.responsable.telephone || '' },
    latitude: d.position ? d.position.coordinates[1] : null,
    longitude: d.position ? d.position.coordinates[0] : null,
    situation: fiscal.find(f => f.annee === annee) || SANS_TAXATION(annee),
  };
  if (detail) { out.fiscal = fiscal; out.creeLe = d.creeLe; out.majLe = d.majLe; }
  if (d.distanceM !== undefined) out.distanceM = d.distanceM;
  return out;
}

function lireFiltres(q) {
  const annee = q.annee ? V.entier(q.annee, 'annee', { min: 2000, max: 2100 }) : anneeCourante();
  const statut = q.statut ? V.choix(q.statut, 'statut', FILTRES_STATUT) : 'tous';
  const commune = q.commune ? V.choix(q.commune, 'commune', COMMUNES) : '';
  const texte = q.q ? V.texte(q.q, 'q', { max: 100 }) : '';
  return { annee, statut, commune, q: texte };
}

function lireParcelle(b) {
  b = b || {};
  const r = b.responsable || {};
  const lat = V.coordonnee(b.latitude, 'latitude', -90, 90), lng = V.coordonnee(b.longitude, 'longitude', -180, 180);
  if ((lat === null) !== (lng === null)) throw E.invalide('La latitude et la longitude vont ensemble.', 'latitude');
  return {
    adresse: V.texte(b.adresse, 'adresse', { max: 200 }),
    commune: V.choix(b.commune, 'commune', COMMUNES),
    quartier: V.texte(b.quartier, 'quartier', { max: 100 }),
    responsable: { nom: V.texte(r.nom, 'responsable.nom', { max: 120 }), telephone: V.telephone(r.telephone, 'responsable.telephone', { optionnel: true }) },
    position: lat === null ? null : { type: 'Point', coordinates: [lng, lat] },   // GeoJSON : [longitude, latitude]
  };
}

function creerServiceParcelles({ store, audit }) {
  const codeCommune = c => normaliser(c).replace(/[^a-z]/g, '').slice(0, 3).toUpperCase();

  return {
    presenter,

    async lister(q) {
      const { page, limit } = V.pagination(q);
      const f = lireFiltres(q);
      const { items, total } = await store.parcelles.list(f, page, limit);
      return { items: items.map(d => presenter(d, f.annee)), total, page, limit, annee: f.annee };
    },

    /* Impayés : toutes les parcelles en retard pour l'année, pour export. */
    async enRetard(q) {
      const f = { ...lireFiltres(q), statut: 'en_retard' };
      return { annee: f.annee, docs: await store.parcelles.listerTout(f) };
    },

    async obtenir(id) {
      const d = await store.parcelles.get(id);
      if (!d) throw E.introuvable('Parcelle introuvable.');
      const { items } = await store.paiements.list({ parcelleId: id }, 1, 100);
      return { ...presenter(d, anneeCourante(), { detail: true }), paiements: items.map(presenterPaiement) };
    },

    async creer(b, user) {
      const base = lireParcelle(b);
      const t = b.taxation || {};
      const annee = t.annee === undefined ? anneeCourante() : V.entier(t.annee, 'taxation.annee', { min: 2000, max: 2100 });
      const du = V.cents(t.montantCents, 'taxation.montantCents');
      const id = `KIN-${codeCommune(base.commune)}-${String(await store.suivant('parcelle')).padStart(7, '0')}`;
      const doc = { _id: id, adresse: base.adresse, commune: base.commune, quartier: base.quartier, responsable: base.responsable,
        fiscal: [{ annee, du, paye: 0, reste: du }], creeLe: new Date().toISOString(), majLe: new Date().toISOString() };
      if (base.position) doc.position = base.position;
      doc.recherche = cleRecherche(doc);
      await store.parcelles.insert(doc);
      await audit(user, `Parcelle créée : ${id}`);
      return presenter(doc, annee, { detail: true });
    },

    async modifier(id, b, user) {
      const base = lireParcelle(b);
      const patch = { adresse: base.adresse, commune: base.commune, quartier: base.quartier, responsable: base.responsable,
        position: base.position, recherche: cleRecherche({ _id: id, ...base }) };         // position null : le champ est retiré
      const d = await store.parcelles.updateInfo(id, patch);
      if (!d) throw E.introuvable('Parcelle introuvable.');
      await audit(user, `Parcelle modifiée : ${id}`);
      return presenter(d, anneeCourante(), { detail: true });
    },

    async supprimer(id, user) {
      if (!(await store.parcelles.remove(id))) throw E.introuvable('Parcelle introuvable.');
      await audit(user, `Parcelle supprimée : ${id}`);
      return { ok: true };
    },

    async definirTaxation(id, anneeBrute, b, user) {
      const annee = V.entier(anneeBrute, 'annee', { min: 2000, max: 2100 });
      const du = V.cents((b || {}).montantCents, 'montantCents');
      const d = await store.parcelles.setTaxation(id, annee, du);
      if (!d) throw E.introuvable('Parcelle introuvable.');
      await audit(user, `Taxe ${annee} fixée à ${(du / 100).toFixed(2)} USD : ${id}`);
      return presenter(d, annee, { detail: true });
    },

    async ouvrirExercice(anneeBrute, user) {
      const annee = V.entier(anneeBrute, 'annee', { min: 2000, max: anneeCourante() + 1 });
      const n = await store.parcelles.ouvrirExercice(annee);
      await audit(user, `Exercice ${annee} ouvert : ${n} parcelle(s)`);
      return { annee, parcellesTaxees: n };
    },

    async proches(q) {
      const lat = V.coordonnee(q.lat, 'lat', -90, 90), lng = V.coordonnee(q.lng, 'lng', -180, 180);
      if (lat === null || lng === null) throw E.invalide('Les paramètres lat et lng sont obligatoires.', 'lat');
      const rayonM = V.entier(q.rayon || 500, 'rayon', { min: 1, max: 20000 });
      const docs = await store.parcelles.near({ lat, lng, rayonM, limit: 50 });
      return { items: docs.map(d => presenter(d, anneeCourante())) };
    },

    async annees() {
      const a = new Set(await store.parcelles.annees());
      a.add(anneeCourante());
      return { annees: [...a].sort((x, y) => y - x) };
    },
  };
}

module.exports = { creerServiceParcelles };
