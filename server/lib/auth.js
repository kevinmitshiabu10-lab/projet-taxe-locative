'use strict';
/* Mots de passe (scrypt), jetons signés (HMAC-SHA256) et limitation des tentatives de connexion. */
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { E } = require('./errors');

const scrypt = promisify(crypto.scrypt);

async function hasher(mdp) {
  const sel = crypto.randomBytes(16);
  const cle = await scrypt(mdp, sel, 64);
  return `scrypt$${sel.toString('hex')}$${cle.toString('hex')}`;
}

async function verifier(mdp, stocke) {
  const [algo, s, h] = String(stocke).split('$');
  if (algo !== 'scrypt' || !s || !h) return false;
  const cle = await scrypt(mdp, Buffer.from(s, 'hex'), 64);
  const attendu = Buffer.from(h, 'hex');
  return cle.length === attendu.length && crypto.timingSafeEqual(cle, attendu);
}

/* Pour un identifiant inconnu, on fait quand même le calcul : le temps de réponse ne révèle pas si le compte existe. */
let hashFictif;
async function verifierFictif(mdp) {
  hashFictif ??= await hasher('mot-de-passe-factice');
  await verifier(mdp, hashFictif);
  return false;
}

function creerJetons(secret, dureeMs = 8 * 3600 * 1000) {
  const signature = p => crypto.createHmac('sha256', secret).update(p).digest();
  return {
    signer(donnees) {
      const p = Buffer.from(JSON.stringify({ ...donnees, exp: Date.now() + dureeMs })).toString('base64url');
      return `${p}.${signature(p).toString('base64url')}`;
    },
    lire(jeton) {
      try {
        const [p, s] = String(jeton).split('.');
        const recu = Buffer.from(s, 'base64url'), attendu = signature(p);
        if (recu.length !== attendu.length || !crypto.timingSafeEqual(recu, attendu)) return null;
        const o = JSON.parse(Buffer.from(p, 'base64url').toString());
        return o.exp > Date.now() ? o : null;
      } catch { return null; }
    },
  };
}

/* Signature des webhooks : sha256=<hex> calculé sur le corps brut. */
const signerWebhook = (brut, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(brut).digest('hex');
function webhookValide(brut, signature, secret) {
  if (!secret || !signature) return false;
  const a = Buffer.from(signerWebhook(brut, secret)), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* Limiteur en mémoire (une instance du serveur). Avec plusieurs instances, déplacer ce compteur dans un stockage partagé. */
class Limiteur {
  constructor({ max = 8, fenetreMs = 15 * 60 * 1000 } = {}) { this.max = max; this.fenetreMs = fenetreMs; this.t = new Map(); }
  verifier(cle) {
    const e = this.t.get(cle);
    if (e && e.fin > Date.now() && e.n >= this.max) throw E.tropDeTentatives('Trop de tentatives. Réessayez dans quelques minutes.');
  }
  echec(cle) {
    const maintenant = Date.now(), e = this.t.get(cle);
    if (!e || e.fin <= maintenant) this.t.set(cle, { n: 1, fin: maintenant + this.fenetreMs }); else e.n++;
    if (this.t.size > 10000) for (const [k, v] of this.t) if (v.fin <= maintenant) this.t.delete(k);
  }
  reussite(cle) { this.t.delete(cle); }
}

module.exports = { hasher, verifier, verifierFictif, creerJetons, signerWebhook, webhookValide, Limiteur };
