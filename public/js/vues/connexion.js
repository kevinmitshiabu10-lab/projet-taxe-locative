import { api, jeton } from '../api.js';
import { h, alerte, champ, montrerErreur, occupe, notifier } from '../ui.js';

/* Formulaire de changement de mot de passe, utilisé en page complète (changement obligatoire) et en dialogue. */
export function formChangerMdp({ surTermine, obligatoire = false }) {
  const zone = h('div');
  const bouton = h('button', { type: 'submit', class: 'btn primaire' }, 'Changer le mot de passe');
  const form = h('form', { class: 'pile', novalidate: true, onsubmit: e => {
    e.preventDefault();
    occupe(bouton, async () => {
      const v = Object.fromEntries(new FormData(form));
      if (v.nouveau !== v.confirmation) return montrerErreur(form, { details: { champ: 'confirmation' }, message: 'Les deux saisies ne correspondent pas.' });
      try {
        const r = await api('POST', '/api/auth/mot-de-passe', { corps: { actuel: v.actuel, nouveau: v.nouveau } });
        jeton.ecrire(r.token);
        notifier('Mot de passe modifié.');
        surTermine();
      } catch (err) { montrerErreur(form, err, zone); }
    });
  } },
    obligatoire ? alerte('attention', 'Pour votre sécurité, vous devez choisir un nouveau mot de passe avant de continuer.') : null,
    champ({ label: 'Mot de passe actuel', nom: 'actuel', type: 'password', requis: true, autocomplete: 'current-password' }),
    champ({ label: 'Nouveau mot de passe', nom: 'nouveau', type: 'password', requis: true, autocomplete: 'new-password', minlength: 10, aide: 'Au moins 10 caractères, sans votre identifiant.' }),
    champ({ label: 'Confirmer le nouveau mot de passe', nom: 'confirmation', type: 'password', requis: true, autocomplete: 'new-password' }),
    zone, h('div', { class: 'actions fin' }, bouton));
  return form;
}

export function pageConnexion({ message = '', surConnecte }) {
  const zone = h('div');
  if (message) zone.append(alerte('info', message));
  const bouton = h('button', { type: 'submit', class: 'btn primaire' }, 'Se connecter');
  const form = h('form', { class: 'pile', novalidate: true, onsubmit: e => {
    e.preventDefault();
    occupe(bouton, async () => {
      const v = Object.fromEntries(new FormData(form));
      try {
        const r = await api('POST', '/api/auth/connexion', { corps: { login: v.login, mdp: v.mdp } });
        jeton.ecrire(r.token);
        surConnecte(r.utilisateur);
      } catch (err) { zone.replaceChildren(alerte('erreur', err.message)); form.elements.mdp.value = ''; form.elements.mdp.focus(); }
    });
  } },
    champ({ label: 'Identifiant', nom: 'login', requis: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' }),
    champ({ label: 'Mot de passe', nom: 'mdp', type: 'password', requis: true, autocomplete: 'current-password' }),
    zone, bouton);
  return h('div', { class: 'connexion' }, h('div', { class: 'carte' },
    h('div', { class: 'carte-tete' }, h('div', h('h1', 'Taxes locatives'), h('div', { class: 'doux petit' }, 'Ville de Kinshasa — accès réservé aux agents'))),
    h('div', { class: 'carte-corps' }, form)));
}

export function pageChangerMdp({ surTermine }) {
  return h('div', { class: 'connexion' }, h('div', { class: 'carte' },
    h('div', { class: 'carte-tete' }, h('h1', 'Nouveau mot de passe')),
    h('div', { class: 'carte-corps' }, formChangerMdp({ obligatoire: true, surTermine }))));
}
