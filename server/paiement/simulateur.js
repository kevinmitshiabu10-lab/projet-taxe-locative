'use strict';
/* Simulateur de passerelle de paiement mobile (Orange Money, M-Pesa, Airtel Money).
   Il se comporte comme un bac à sable d'opérateur : le résultat dépend des DEUX DERNIERS CHIFFRES du numéro,
   ce qui permet de tester tous les cas, y compris les cas d'échec, sans débiter personne.

     ...00  refus immédiat (solde insuffisant)
     ...01  le client ne répond jamais (le paiement reste « En attente »)
     ...02  le client refuse la demande (échec signalé après un délai)
     ...03  confirmation envoyée DEUX FOIS (teste que le serveur ne compte qu'une fois)
     ...04  panne de l'opérateur (erreur 502 à l'initiation)
     autres confirmation après un délai (SIM_DELAI_MS, 2,5 s par défaut)

   Le simulateur confirme par un vrai appel HTTP signé vers /api/webhooks/simulateur, comme le ferait un opérateur. */
const crypto = require('node:crypto');
const { E } = require('../lib/errors');
const { signerWebhook } = require('../lib/auth');

class Simulateur {
  /* notifier(payload) : fonction qui livre la notification au serveur (voir creerNotifierHttp). */
  constructor({ delaiMs = 2500, notifier }) {
    this.delaiMs = delaiMs; this.notifier = notifier; this.etats = new Map(); this.timers = new Set();
    this.nom = 'simulateur';
  }

  _planifier(ms, fn) {
    const t = setTimeout(() => { this.timers.delete(t); Promise.resolve().then(fn).catch(() => {}); }, ms);
    t.unref(); this.timers.add(t);
  }

  async initier({ reference, telephone, montantCents }) {
    const fin = String(telephone).slice(-2);
    const transactionId = 'SIM-' + crypto.randomBytes(5).toString('hex').toUpperCase();
    const envoyer = (statut) => {
      this.etats.set(reference, { statut, transactionId });
      return this.notifier({ reference, statut, transactionId, montantCents });
    };

    if (fin === '04') throw E.passerelle('Opérateur indisponible (simulation).');
    if (fin === '00') { this.etats.set(reference, { statut: 'Échoué', transactionId }); return { statut: 'Échoué', transactionId, message: 'Solde insuffisant (simulation).' }; }

    this.etats.set(reference, { statut: 'En attente', transactionId });
    if (fin === '01') return { statut: 'En attente', transactionId };
    if (fin === '02') this._planifier(this.delaiMs, () => envoyer('Échoué'));
    else if (fin === '03') this._planifier(this.delaiMs, async () => { await envoyer('Confirmé'); await envoyer('Confirmé'); });
    else this._planifier(this.delaiMs, () => envoyer('Confirmé'));
    return { statut: 'En attente', transactionId };
  }

  async statut({ reference }) {
    return this.etats.get(reference) || { statut: 'Échoué', message: 'Transaction inconnue de l\'opérateur.' };
  }

  fermer() { for (const t of this.timers) clearTimeout(t); this.timers.clear(); }
}

/* Livre la notification par HTTP, signée, sur le serveur local. `obtenirPort` est appelé au dernier moment (le port peut être choisi à l'écoute). */
function creerNotifierHttp(obtenirPort, secret) {
  return async payload => {
    const brut = JSON.stringify(payload);
    await fetch(`http://127.0.0.1:${obtenirPort()}/api/webhooks/simulateur`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': signerWebhook(brut, secret) }, body: brut,
    });
  };
}

module.exports = { Simulateur, creerNotifierHttp };
