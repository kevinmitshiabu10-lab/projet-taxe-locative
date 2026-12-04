'use strict';
/* Application HTTP : authentification, rôles, corps de requête, erreurs, fichiers statiques, en-têtes de sécurité.
   creerApp() ne démarre aucun serveur : il renvoie un `handler(req, res)` que les tests peuvent brancher sur un port éphémère. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Routeur } = require('./lib/router');
const { AppError, E } = require('./lib/errors');
const { creerJetons, Limiteur } = require('./lib/auth');
const { creerLogger } = require('./lib/logger');
const { creerServices } = require('./services');
const { enregistrerRoutes } = require('./routes');

const CORPS_MAX = 1_000_000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

function creerApp({ cfg, store, paiement, log = creerLogger() }) {
  const jetons = creerJetons(cfg.secret);
  const limiteur = new Limiteur();
  const S = creerServices({ store, paiement, cfg, log, jetons, limiteur });
  const routeur = new Routeur();
  enregistrerRoutes(routeur, S, { cfg, store });

  const entetesSecurite = {
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    ...(cfg.prod ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  };

  const ipDe = req => {
    if (cfg.trustProxy) { const x = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (x) return x; }
    return req.socket.remoteAddress || '';
  };

  /* Lit le corps jusqu'à CORPS_MAX. Au-delà, on vide le flux sans le garder, puis on répond 413. */
  function lireCorps(req) {
    return new Promise((ok, ko) => {
      const morceaux = []; let n = 0, trop = false;
      req.on('data', c => { n += c.length; if (n > CORPS_MAX) trop = true; else morceaux.push(c); });
      req.on('end', () => (trop ? ko(E.tropGros()) : ok(Buffer.concat(morceaux).toString('utf8'))));
      req.on('error', ko);
    });
  }

  async function authentifier(req, route) {
    const h = String(req.headers.authorization || '');
    const o = jetons.lire(h.startsWith('Bearer ') ? h.slice(7) : '');
    const user = o && (await store.users.get(o.uid));
    if (!user || (user.tokenVersion || 0) !== o.ver) throw E.nonAuthentifie('Session expirée ou invalide. Reconnectez-vous.', 'SESSION_INVALIDE');
    if (user.doitChanger && !route.options.mdpOk) throw E.interdit('Vous devez d\'abord changer votre mot de passe.', 'MDP_A_CHANGER');
    if (route.options.roles && !route.options.roles.includes(user.role)) throw E.interdit();
    return user;
  }

  function envoyer(res, status, corps, entetes = {}) {
    const brut = typeof corps === 'string' ? corps : JSON.stringify(corps);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...entetesSecurite, ...entetes });
    res.end(brut);
  }

  async function traiterApi(req, res, url, ctx) {
    const t = routeur.trouver(req.method, url.pathname);
    if (!t.ok) throw t.status === 405 ? new AppError(405, 'METHODE_INTERDITE', 'Méthode non autorisée.') : t.status === 400 ? E.invalide('Adresse invalide.') : E.introuvable('Route inconnue.');
    const { route, params } = t;
    if (route.options.auth) { ctx.user = await authentifier(req, route); }
    let brut = '', body = {};
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
      brut = await lireCorps(req);
      if (brut.trim()) { try { body = JSON.parse(brut); } catch { throw E.invalide('Le corps de la requête n\'est pas du JSON valide.'); } }
    }
    const query = Object.fromEntries(url.searchParams);
    const resultat = await route.handler({ req, res, params, query, body, brut, user: ctx.user, ip: ipDe(req) });
    if (resultat && resultat.__reponse) return envoyer(res, resultat.status, resultat.corps, resultat.entetes);
    envoyer(res, 200, resultat ?? { ok: true });
  }

  function servirStatique(req, res, chemin) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, entetesSecurite); return res.end(); }
    let relatif;
    try { relatif = decodeURIComponent(chemin === '/' ? '/index.html' : chemin); } catch { res.writeHead(400, entetesSecurite); return res.end(); }
    const fichier = path.resolve(cfg.publicDir, '.' + path.posix.normalize('/' + relatif));
    if (!fichier.startsWith(path.resolve(cfg.publicDir) + path.sep) || !fs.existsSync(fichier) || !fs.statSync(fichier).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...entetesSecurite }); return res.end('Introuvable');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(fichier)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...entetesSecurite });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(fichier).pipe(res);
  }

  async function handler(req, res) {
    const debut = process.hrtime.bigint();
    const ctx = { user: null };
    const idRequete = crypto.randomBytes(4).toString('hex');
    res.setHeader('X-Request-Id', idRequete);
    const url = new URL(req.url, 'http://local');
    res.on('finish', () => {
      if (url.pathname.startsWith('/api/')) log.info('requête', { id: idRequete, methode: req.method, chemin: url.pathname, statut: res.statusCode, ms: Number((process.hrtime.bigint() - debut) / 1000000n), utilisateur: ctx.user ? ctx.user.login : undefined });
    });
    try {
      if (url.pathname.startsWith('/api/')) await traiterApi(req, res, url, ctx);
      else servirStatique(req, res, url.pathname);
    } catch (e) {
      if (!(e instanceof AppError)) log.error('Erreur interne', { id: idRequete, erreur: e.message, pile: e.stack });
      if (res.headersSent) return res.end();
      const err = e instanceof AppError ? e : null;
      envoyer(res, err ? err.status : 500, { erreur: { code: err ? err.code : 'ERREUR_INTERNE', message: err ? err.message : 'Erreur interne du serveur.', ...(err && err.details ? { details: err.details } : {}), requete: idRequete } });
    }
  }

  return { handler, services: S, fermer() { return Promise.resolve(); } };
}

module.exports = { creerApp };
