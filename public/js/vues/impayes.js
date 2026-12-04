import { api, qs, telecharger } from '../api.js';
import { etat, peutEcrire } from '../etat.js';
import { h, usd, nombre, tableau, pagination, pastille, lien, champ, alerte, notifier, occupe, debounce } from '../ui.js';
import { dialogueEncaissement } from './paiements.js';

/* Parcelles en retard (partiel ou impayé) pour un exercice : suivi de recouvrement, export CSV et rappel par SMS. */
export async function vueImpayes(ctx) {
  const f = { q: ctx.query.get('q') || '', commune: ctx.query.get('commune') || '', annee: ctx.query.get('annee') || String(etat.anneeCourante), page: Number(ctx.query.get('page')) || 1 };
  const zone = h('div', { 'aria-live': 'polite' });
  const total = h('span', { class: 'doux petit' });
  let seq = 0;

  const sms = p => {
    if (!p.responsable.telephone) return null;
    const texte = `Ville de Kinshasa : il reste ${usd(p.situation.resteCents)} à payer pour la taxe locative ${f.annee} de la parcelle ${p.id}. Merci de régulariser.`;
    return h('a', { class: 'btn petit', href: `sms:${p.responsable.telephone}?body=${encodeURIComponent(texte)}` }, 'Rappel SMS');
  };

  async function charger() {
    const mon = ++seq;
    history.replaceState(null, '', '#/impayes' + qs({ q: f.q, commune: f.commune, annee: Number(f.annee) === etat.anneeCourante ? '' : f.annee, page: f.page > 1 ? f.page : '' }));
    try {
      const r = await api('GET', '/api/parcelles' + qs({ q: f.q, commune: f.commune, annee: f.annee, statut: 'en_retard', page: f.page, limit: 25 }));
      if (mon !== seq || !ctx.actuel()) return;
      total.textContent = `${nombre(r.total)} parcelle(s) en retard`;
      zone.replaceChildren(
        tableau({
          legende: `Parcelles en retard, exercice ${f.annee}`, vide: 'Aucune parcelle en retard pour ces critères.',
          colonnes: [
            { titre: 'N° parcelle', rendu: p => lien('#/parcelles/' + encodeURIComponent(p.id), h('span', { class: 'mono' }, p.id)) },
            { titre: 'Commune', rendu: p => [p.commune, h('div', { class: 'petit doux' }, p.quartier)] },
            { titre: 'Responsable', rendu: p => [p.responsable.nom, p.responsable.telephone ? h('div', { class: 'petit doux' }, p.responsable.telephone) : null] },
            { titre: 'Taxe', classe: 'num', rendu: p => usd(p.situation.duCents) },
            { titre: 'Reste à payer', classe: 'num', rendu: p => h('strong', usd(p.situation.resteCents)) },
            { titre: 'Statut', rendu: p => pastille(p.situation.statut) },
            { titre: '', classe: 'actions-cellule', rendu: p => h('span', { class: 'actions' }, sms(p),
              peutEcrire() ? h('button', { type: 'button', class: 'btn petit primaire', onclick: async () => {
                try { const detail = await api('GET', `/api/parcelles/${encodeURIComponent(p.id)}`); dialogueEncaissement({ parcelle: detail, annee: Number(f.annee), surTermine: charger }); }
                catch (e) { notifier(e.message, 'erreur'); }
              } }, 'Encaisser') : null) },
          ],
          lignes: r.items,
        }),
        pagination({ page: r.page, limit: r.limit, total: r.total, surPage: n => { f.page = n; charger(); window.scrollTo({ top: 0 }); } }));
    } catch (e) { if (mon === seq) zone.replaceChildren(alerte('erreur', e.message)); }
  }

  const recherche = champ({ label: 'Recherche', nom: 'q', type: 'search', valeur: f.q, placeholder: 'N°, adresse, responsable…', autocomplete: 'off', classe: 'grand' });
  recherche.querySelector('input').addEventListener('input', debounce(e => { f.q = e.target.value.trim(); f.page = 1; charger(); }, 300));
  const sel = (label, nom, options, valeur, maj) => {
    const c = champ({ label, nom, options, valeur });
    c.querySelector('select').addEventListener('change', e => { maj(e.target.value); f.page = 1; charger(); });
    return c;
  };
  const exporter = h('button', { type: 'button', class: 'btn', onclick: () => occupe(exporter, async () => {
    try { await telecharger('/api/impayes/export.csv' + qs({ annee: f.annee, commune: f.commune, q: f.q }), `impayes-${f.annee}.csv`); }
    catch (e) { notifier(e.message, 'erreur'); }
  }) }, 'Exporter en CSV');

  charger();
  return h('div',
    h('div', { class: 'page-tete' }, h('div', h('h1', 'Impayés'), h('p', { class: 'sous-titre' }, 'Parcelles dont la taxe n\'est pas entièrement payée.')), h('div', { class: 'actions' }, total, exporter)),
    h('section', { class: 'carte' },
      h('div', { class: 'filtres' }, recherche,
        sel('Commune', 'commune', [{ valeur: '', libelle: 'Toutes' }, ...etat.ref.communes.map(c => ({ valeur: c, libelle: c }))], f.commune, v => { f.commune = v; }),
        sel('Exercice', 'annee', etat.annees.map(a => ({ valeur: String(a), libelle: String(a) })), f.annee, v => { f.annee = v; })),
      zone));
}
