'use strict';
/* Service Paiements : création (espèces ou mobile), vérification, webhook, annulation, reçu.

   États : En attente -> Confirmé | Échoué ; En attente | Confirmé -> Annulé. « Échoué » et « Annulé » sont définitifs.
   Seuls les paiements « Confirmé » comptent dans la situation fiscale. Un paiement n'est jamais supprimé (traçabilité financière). */
const crypto = require('node:crypto');
const V = require('../lib/validate');
const { E } = require('../lib/errors');
const { webhookValide } = require('../lib/auth');
const { MODES, STATUTS_PAIEMENT, aujourdhui, normaliserTel, versE164 } = require('../lib/domaine');

const idPaiement = () => 'PAY-' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(4).toString('hex').toUpperCase();

function presenter(x) {
  return {
    id: x._id, numeroRecu: x.numeroRecu || null, parcelleId: x.parcelleId, annee: x.annee, montantCents: x.montantCents,
    date: x.date, mode: x.mode, statut: x.statut, telephone: x.telephone || '', transactionId: x.transactionId || '',
    agent: x.agent || '', note: x.note || '', motifAnnulation: x.motifAnnulation || '', creeLe: x.creeLe, confirmeLe: x.confirmeLe || null,
  };
}

function creerServicePaiements({ store, paiement, audit, log, secretWebhook }) {

  /* Applique le résultat renvoyé par l'opérateur. Renvoie le paiement à jour. */
  async function appliquerResultat(id, statut, patch = {}) {
    if (statut !== 'Confirmé' && statut !== 'Échoué') return store.paiements.get(id);
    const r = await store.paiements.transition(id, { de: ['En attente'], vers: statut, patch });
    return r.paiement;
  }

  return {
    presenter,

    async lister(q) {
      const { page, limit } = V.pagination(q);
      const f = {};
      if (q.parcelleId) f.parcelleId = V.texte(q.parcelleId, 'parcelleId', { max: 40 });
      if (q.statut) f.statut = V.choix(q.statut, 'statut', STATUTS_PAIEMENT);
      if (q.mode) f.mode = V.choix(q.mode, 'mode', MODES);
      if (q.annee) f.annee = V.entier(q.annee, 'annee', { min: 2000, max: 2100 });
      const { items, total } = await store.paiements.list(f, page, limit);
      return { items: items.map(presenter), total, page, limit };
    },

    async obtenir(id) {
      const x = await store.paiements.get(id);
      if (!x) throw E.introuvable('Paiement introuvable.');
      return presenter(x);
    },

    async creer(b, user, cleIdempotence) {
      b = b || {};
      const parcelleId = V.texte(b.parcelleId, 'parcelleId', { max: 40 });
      const annee = V.entier(b.annee, 'annee', { min: 2000, max: 2100 });
      const montantCents = V.cents(b.montantCents, 'montantCents', { min: 1 });
      const mode = V.choix(b.mode, 'mode', MODES);
      const mobile = mode !== 'especes';
      let telephone = '';
      if (mobile) {
        const n = normaliserTel(b.telephone);
        if (!n) throw E.invalide('Numéro de téléphone du client invalide (exemple : 0840000000).', 'telephone');
        telephone = versE164(n);
      }
      if (cleIdempotence !== undefined) {
        cleIdempotence = V.texte(cleIdempotence, 'Idempotency-Key', { min: 8, max: 100 });
        const existant = await store.paiements.getByCle(cleIdempotence);
        if (existant) return { paiement: presenter(existant), rejoue: true, message: '' };
      }

      const parcelle = await store.parcelles.get(parcelleId);
      if (!parcelle) throw E.introuvable('Parcelle introuvable.');
      const f = parcelle.fiscal.find(x => x.annee === annee);
      if (!f) throw E.metier(`Cette parcelle n'a pas de taxe pour ${annee}.`, 'TAXATION_ABSENTE');
      if (montantCents > Math.max(f.reste, 0)) throw E.metier('Le montant dépasse le reste à payer.', 'MONTANT_SUPERIEUR_AU_RESTE');

      const doc = { _id: idPaiement(), parcelleId, annee, montantCents, date: aujourdhui(), mode, telephone, agent: user.login };
      if (cleIdempotence) doc.cleIdempotence = cleIdempotence;

      /* Espèces : encaissé et confirmé en une seule opération atomique, avec contrôle du reste dans la base. */
      if (!mobile) {
        let x;
        try { x = await store.paiements.insert(doc, { confirmer: true }); }
        catch (e) {
          if (e.code === 'DOUBLON' && cleIdempotence) { const ex = await store.paiements.getByCle(cleIdempotence); if (ex) return { paiement: presenter(ex), rejoue: true, message: '' }; }
          throw e;
        }
        await audit(user, `Paiement espèces ${(montantCents / 100).toFixed(2)} USD – ${parcelleId} – Confirmé`);
        return { paiement: presenter(x), rejoue: false, message: '' };
      }

      /* Mobile : enregistré « En attente », puis demande envoyée à l'opérateur. La confirmation arrive par webhook (ou par « Vérifier »). */
      try { await store.paiements.insert(doc); }
      catch (e) {
        if (e.code === 'DOUBLON' && cleIdempotence) { const ex = await store.paiements.getByCle(cleIdempotence); if (ex) return { paiement: presenter(ex), rejoue: true, message: '' }; }
        throw e;
      }
      let message = '';
      try {
        const r = await paiement.initier({ reference: doc._id, operateur: mode, telephone, montantCents });
        if (r.transactionId) await store.paiements.maj(doc._id, { transactionId: r.transactionId });
        if (r.message) message = r.message;
        if (r.statut !== 'En attente') await appliquerResultat(doc._id, r.statut, r.message ? { note: r.message } : {});
      } catch (e) {
        message = e.message || 'Échec de la demande de paiement.';
        log.warn('Initiation du paiement mobile impossible', { paiement: doc._id, erreur: message });
        await appliquerResultat(doc._id, 'Échoué', { note: message });
      }
      const x = await store.paiements.get(doc._id);
      await audit(user, `Paiement ${mode} ${(montantCents / 100).toFixed(2)} USD – ${parcelleId} – ${x.statut}`);
      return { paiement: presenter(x), rejoue: false, message };
    },

    /* Interroge l'opérateur pour un paiement resté « En attente ». */
    async verifier(id, user) {
      const x = await store.paiements.get(id);
      if (!x) throw E.introuvable('Paiement introuvable.');
      if (x.statut !== 'En attente' || x.mode === 'especes') return presenter(x);
      const r = await paiement.statut({ reference: x._id });
      const apres = await appliquerResultat(id, r.statut, r.message ? { note: r.message } : {});
      await audit(user, `Vérification du paiement ${id} : ${apres.statut}`);
      return presenter(apres);
    },

    /* Notification de l'opérateur. Authentifiée par signature ; rejouable sans effet (la transition est atomique). */
    async webhook(brut, signature, corps) {
      if (!webhookValide(brut, signature, secretWebhook)) throw E.nonAuthentifie('Signature invalide.', 'SIGNATURE_INVALIDE');
      const reference = V.texte(corps && corps.reference, 'reference', { max: 100 });
      const statut = V.choix(corps.statut, 'statut', ['Confirmé', 'Échoué']);
      const x = await store.paiements.get(reference);
      if (!x) throw E.introuvable('Référence inconnue.');
      if (corps.montantCents !== undefined && corps.montantCents !== x.montantCents) {
        await audit(null, `ANOMALIE webhook : montant ${corps.montantCents} ≠ ${x.montantCents} pour ${reference}`);
        log.warn('Webhook : montant différent', { paiement: reference });
        return { ignore: true, raison: 'montant' };
      }
      const patch = corps.transactionId ? { transactionId: String(corps.transactionId).slice(0, 100) } : {};
      const r = await store.paiements.transition(reference, { de: ['En attente'], vers: statut, patch });
      if (r.change) await audit(null, `Webhook : paiement ${reference} → ${statut}`);
      else if (r.paiement.statut !== statut) {
        await audit(null, `ANOMALIE webhook : ${statut} reçu pour ${reference} déjà ${r.paiement.statut}`);
        log.warn('Webhook contradictoire', { paiement: reference, recu: statut, actuel: r.paiement.statut });
      }
      return { statut: r.paiement.statut, deja: !r.change };
    },

    async annuler(id, b, user) {
      const motif = V.texte((b || {}).motif, 'motif', { min: 5, max: 300 });
      const r = await store.paiements.transition(id, { de: ['En attente', 'Confirmé'], vers: 'Annulé', patch: { motifAnnulation: motif, annulePar: user.login, annuleLe: new Date().toISOString() } });
      if (!r.paiement) throw E.introuvable('Paiement introuvable.');
      if (!r.change) throw E.metier(`Un paiement « ${r.paiement.statut} » ne peut pas être annulé.`, 'ETAT_INVALIDE');
      await audit(user, `Paiement annulé : ${id} (${motif})`);
      return presenter(r.paiement);
    },

    /* Données du reçu : uniquement pour un paiement confirmé. */
    async recu(id) {
      const x = await store.paiements.get(id);
      if (!x) throw E.introuvable('Paiement introuvable.');
      if (x.statut !== 'Confirmé') throw E.metier('Seul un paiement confirmé a un reçu.', 'ETAT_INVALIDE');
      const p = await store.parcelles.get(x.parcelleId);
      return { paiement: presenter(x), parcelle: p ? { id: p._id, adresse: p.adresse, commune: p.commune, quartier: p.quartier, responsable: p.responsable.nom } : null, emisLe: new Date().toISOString() };
    },
  };
}

module.exports = { creerServicePaiements, presenterPaiement: presenter };
