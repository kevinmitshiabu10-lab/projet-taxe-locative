'use strict';
/* Outils partagés par les tests : serveur HTTP réel sur port éphémère, simulateur de paiement rapide.
   Base : simulation (mémoire) par défaut ; MongoDB si TEST_MONGODB_URI est défini (base temporaire, supprimée à l'arrêt). */
const http = require('node:http');
const { charger } = require('../server/config');
const { creerStoreMemoire } = require('../server/store/memory');
const { creerApp } = require('../server/app');
const { Simulateur, creerNotifierHttp } = require('../server/paiement/simulateur');
const { creerLogger } = require('../server/lib/logger');
const { signerWebhook, hasher } = require('../server/lib/auth');
const { anneeCourante } = require('../server/lib/domaine');

const MDP = 'Motdepasse-Test-12345';
const ANNEE = anneeCourante();

async function demarrerApp({ simulation = true, delaiSimMs = 30 } = {}) {
  const cfg = charger({ SIM_DELAI_MS: String(delaiSimMs), SIMULATION: simulation ? '1' : '0', WEBHOOK_SECRET: 'secret-de-test-1234567', SECRET: 'x'.repeat(40) });
  let store;
  if (process.env.TEST_MONGODB_URI) {
    store = require('../server/store/mongo').creerStoreMongo({ uri: process.env.TEST_MONGODB_URI, nom: 'kin_test_' + Math.random().toString(36).slice(2, 10) });
  } else store = creerStoreMemoire();
  await store.init();
  let serveur;
  const paiement = new Simulateur({ delaiMs: delaiSimMs, notifier: creerNotifierHttp(() => serveur.address().port, cfg.webhookSecret) });
  const app = creerApp({ cfg, store, paiement, log: creerLogger('silent') });
  serveur = http.createServer(app.handler);
  await new Promise(ok => serveur.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${serveur.address().port}`;

  async function appel(methode, chemin, { token, corps, entetes = {}, brut } = {}) {
    const r = await fetch(base + chemin, {
      method: methode,
      headers: { ...(corps !== undefined || brut !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...entetes },
      body: brut !== undefined ? brut : corps !== undefined ? JSON.stringify(corps) : undefined,
    });
    /* r.text() retire silencieusement le BOM UTF-8 ; on décode à la main pour pouvoir vérifier ce que le serveur envoie réellement. */
    const texte = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(texte); } catch { /* corps non JSON (CSV, HTML) */ }
    return { status: r.status, json, texte, h: r.headers };
  }

  /* Crée un compte directement dans la base (sans obligation de changer le mot de passe), puis se connecte. */
  let n = 0;
  async function utilisateur(role) {
    const login = `${role}${++n}`;
    await store.users.insert({ _id: 'u_' + login, nom: 'Test ' + role, login, hash: await hasher(MDP), role, doitChanger: false, tokenVersion: 0, creeLe: new Date().toISOString() });
    const r = await appel('POST', '/api/auth/connexion', { corps: { login, mdp: MDP } });
    return { login, token: r.json.token };
  }

  const corpsParcelle = (o = {}) => ({ adresse: '12 avenue de la Paix', commune: 'Gombe', quartier: 'Quartier 1', responsable: { nom: 'Jean Mbuyi', telephone: '0840000011' }, taxation: { annee: ANNEE, montantCents: 10000 }, ...o });
  async function creerParcelle(token, o) {
    const r = await appel('POST', '/api/parcelles', { token, corps: corpsParcelle(o) });
    if (r.status !== 201) throw new Error('Création de parcelle échouée : ' + r.texte);
    return r.json;
  }

  const webhook = (corps, { secret = cfg.webhookSecret } = {}) => {
    const brut = JSON.stringify(corps);
    return appel('POST', '/api/webhooks/simulateur', { brut, entetes: { 'x-signature': signerWebhook(brut, secret) } });
  };

  async function arreter() {
    paiement.fermer();
    await new Promise(ok => serveur.close(ok));
    if (process.env.TEST_MONGODB_URI) await store.db.dropDatabase();
    await store.fermer();
  }
  return { base, store, app, cfg, paiement, appel, utilisateur, creerParcelle, corpsParcelle, webhook, arreter };
}

async function attendre(fn, { delai = 4000, pas = 15 } = {}) {
  const fin = Date.now() + delai;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > fin) throw new Error('Délai dépassé en attendant une condition.');
    await new Promise(ok => setTimeout(ok, pas));
  }
}

module.exports = { demarrerApp, attendre, MDP, ANNEE };
