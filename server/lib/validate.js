'use strict';
/* Validation des entrées. Chaque fonction renvoie la valeur nettoyée ou lève une erreur 400 nommant le champ. */
const { E } = require('./errors');
const { normaliserTel, versE164 } = require('./domaine');

function texte(v, champ, { min = 1, max = 200, optionnel = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optionnel) return '';
    throw E.invalide(`Le champ « ${champ} » est obligatoire.`, champ);
  }
  if (typeof v !== 'string') throw E.invalide(`Le champ « ${champ} » doit être un texte.`, champ);
  const t = v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (t.length < min) throw E.invalide(`Le champ « ${champ} » est trop court.`, champ);
  if (t.length > max) throw E.invalide(`Le champ « ${champ} » dépasse ${max} caractères.`, champ);
  return t;
}

function entier(v, champ, { min = -Infinity, max = Infinity } = {}) {
  const n = typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw E.invalide(`Le champ « ${champ} » doit être un entier valide.`, champ);
  return n;
}

/* Montant en centimes : entier >= 0. L'API n'accepte jamais de décimales pour l'argent. */
const cents = (v, champ, { min = 0, max = 1e11 } = {}) => entier(v, champ, { min, max });

function choix(v, champ, liste) {
  if (!liste.includes(v)) throw E.invalide(`Valeur invalide pour « ${champ} ».`, champ);
  return v;
}

function coordonnee(v, champ, min, max) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw E.invalide(`Coordonnée invalide : « ${champ} ».`, champ);
  return n;
}

/* Renvoie le numéro au format +243XXXXXXXXX, ou '' si optionnel et absent. */
function telephone(v, champ, { optionnel = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optionnel) return '';
    throw E.invalide(`Le champ « ${champ} » est obligatoire.`, champ);
  }
  const n = normaliserTel(v);
  if (!n) throw E.invalide('Numéro de téléphone invalide (exemple : 0840000000).', champ);
  return versE164(n);
}

function pagination(q, { limiteParDefaut = 25, limiteMax = 100 } = {}) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(limiteMax, Math.max(1, parseInt(q.limit, 10) || limiteParDefaut));
  return { page, limit };
}

module.exports = { texte, entier, cents, choix, coordonnee, telephone, pagination };
