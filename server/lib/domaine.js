'use strict';
/* Règles du domaine, partagées par le serveur, les deux moteurs de données et les tests.
   Aucune dépendance : ce fichier ne connaît ni HTTP ni la base. */

const COMMUNES = ['Bandalungwa', 'Barumbu', 'Bumbu', 'Gombe', 'Kalamu', 'Kasa-Vubu', 'Kimbanseke', 'Kinshasa', 'Kintambo', 'Kisenso', 'Lemba', 'Limete', 'Lingwala', 'Makala', 'Maluku', 'Masina', 'Matete', 'Mont-Ngafula', 'Ndjili', 'Ngaba', 'Ngaliema', 'Ngiri-Ngiri', 'Nsele', 'Selembao'];
const MODES = ['especes', 'orange', 'mpesa', 'airtel'];
const STATUTS_PAIEMENT = ['En attente', 'Confirmé', 'Échoué', 'Annulé'];
const ROLES = ['admin', 'agent', 'lecteur'];
const FILTRES_STATUT = ['tous', 'a_jour', 'partiel', 'impaye', 'en_retard', 'non_taxee'];
const LIBELLE_FILTRE = { a_jour: 'À jour', partiel: 'Partiel', impaye: 'Impayé', non_taxee: 'Non taxée' };

/* Minuscules, sans accents : sert à la recherche */
const normaliser = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const cleRecherche = p => normaliser([p._id, p.adresse, p.quartier, p.commune, p.responsable && p.responsable.nom].join(' '));

/* Situation d'une parcelle pour une année. f = { du, paye, reste } (centimes) ou undefined si non taxée. */
function statutFiscal(f) {
  if (!f) return 'Non taxée';
  if (f.reste <= 0) return 'À jour';
  return f.paye > 0 ? 'Partiel' : 'Impayé';
}
const encaisse = f => Math.min(f.paye, f.du);          // un trop-perçu ne compte pas dans le recouvrement
const resteDu = f => Math.max(f.du - f.paye, 0);

/* Numéro congolais : 9 chiffres commençant par 8 ou 9, avec ou sans 0, +243, 00243, 243. Renvoie les 9 chiffres ou null. */
function normaliserTel(tel) {
  let t = String(tel ?? '').replace(/[\s\-().]/g, '');
  if (t.startsWith('+243')) t = t.slice(4);
  else if (t.startsWith('00243')) t = t.slice(5);
  else if (t.startsWith('243') && t.length === 12) t = t.slice(3);
  else if (t.startsWith('0')) t = t.slice(1);
  return /^[89]\d{8}$/.test(t) ? t : null;
}
const versE164 = neuf => '+243' + neuf;

const aujourdhui = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Kinshasa' });   // AAAA-MM-JJ
const anneeCourante = () => Number(aujourdhui().slice(0, 4));

module.exports = { COMMUNES, MODES, STATUTS_PAIEMENT, ROLES, FILTRES_STATUT, LIBELLE_FILTRE, normaliser, cleRecherche,
  statutFiscal, encaisse, resteDu, normaliserTel, versE164, aujourdhui, anneeCourante };
