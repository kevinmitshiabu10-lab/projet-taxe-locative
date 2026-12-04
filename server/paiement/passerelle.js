'use strict';
/* Passerelle de paiement RÉELLE : contrat générique à adapter à l'agrégateur ou à l'opérateur choisi.
   Il faut un compte marchand (Orange RDC, Vodacom M-Pesa, Airtel, ou un agrégateur) : les clés d'accès et la forme exacte des
   requêtes viennent de leur documentation. Ce fichier est le SEUL à modifier pour brancher un fournisseur.

   Contrat attendu (à adapter) :
     POST {PASSERELLE_URL}/paiements         { reference, operateur, telephone, montantCents, devise }
          -> { statut: "En attente" | "Confirmé" | "Échoué", transactionId }
     GET  {PASSERELLE_URL}/paiements/{reference}
          -> { statut, transactionId }
   Confirmation asynchrone : POST /api/webhooks/{operateur} avec { reference, statut, transactionId, montantCents }
   et l'en-tête x-signature = sha256=HMAC(corps brut, WEBHOOK_SECRET). Si l'opérateur signe autrement, adapter server/routes.js. */
const { E } = require('../lib/errors');
const { STATUTS_PAIEMENT } = require('../lib/domaine');

class Passerelle {
  constructor({ url, cle, devise = 'USD' }) { this.url = url.replace(/\/$/, ''); this.cle = cle; this.devise = devise; this.nom = 'passerelle'; }

  async _appel(methode, chemin, corps) {
    let r;
    try {
      r = await fetch(this.url + chemin, {
        method: methode, signal: AbortSignal.timeout(15000), body: corps ? JSON.stringify(corps) : undefined,
        headers: { 'content-type': 'application/json', ...(this.cle ? { authorization: 'Bearer ' + this.cle } : {}) },
      });
    } catch { throw E.passerelle('La passerelle de paiement ne répond pas.'); }
    if (!r.ok) throw E.passerelle(`La passerelle de paiement a refusé la demande (${r.status}).`);
    const d = await r.json().catch(() => ({}));
    return { statut: STATUTS_PAIEMENT.includes(d.statut) ? d.statut : 'En attente', transactionId: typeof d.transactionId === 'string' ? d.transactionId.slice(0, 100) : '' };
  }

  initier({ reference, operateur, telephone, montantCents }) {
    return this._appel('POST', '/paiements', { reference, operateur, telephone, montantCents, devise: this.devise });
  }
  statut({ reference }) { return this._appel('GET', '/paiements/' + encodeURIComponent(reference)); }
  fermer() {}
}

module.exports = { Passerelle };
