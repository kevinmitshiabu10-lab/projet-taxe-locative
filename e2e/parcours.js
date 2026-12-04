/* Parcours de bout en bout de l'interface dans Chromium, sur un serveur jetable (simulation ou MongoDB, paiements simulés).
   Lancer :  npm install --no-save playwright && npx playwright install chromium && npm run e2e
   Sur MongoDB (base temporaire, supprimée à la fin) :
     E2E_MONGODB_URI="mongodb://127.0.0.1:27017/?directConnection=true" npm run e2e
   Parcours complet de l'interface dans Chromium : connexion, changement de mot de passe obligatoire, saisie, encaissements
   (espèces et mobile avec les 5 comportements du simulateur), reçu, annulation, CSV, rôles, responsive, impression. */
const { chromium } = require('playwright');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
let BASE;                                                        // adresse du serveur jetable lancé plus bas
let serveur;
const OUT = path.join(__dirname, 'captures');                    // captures d'écran de chaque étape (ignorées par git)
fs.mkdirSync(OUT, { recursive: true });

const MONGO = process.env.E2E_MONGODB_URI || '';
const BASE_MONGO = 'kin_e2e_' + Math.random().toString(36).slice(2, 10);
async function supprimerBaseMongo() {
  if (!MONGO) return;
  const { MongoClient } = require('mongodb');
  const c = new MongoClient(MONGO);
  try { await c.db(BASE_MONGO).dropDatabase(); } finally { await c.close(); }
}

const portLibre = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
async function demarrerServeur() {
  const port = await portLibre();
  const base = MONGO ? { DB_DRIVER: 'mongo', MONGODB_URI: MONGO, MONGODB_DB: BASE_MONGO } : { DB_DRIVER: 'memory', MEMORY_FILE: '' };
  serveur = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: '', ...base, SIMULATION: '1', PAIEMENT_DRIVER: 'simulateur', SIM_DELAI_MS: '1200', ADMIN_PASSWORD: 'Admin-Initial-2026', LOG_LEVEL: 'error' },
    stdio: 'ignore',
  });
  BASE = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/api/sante')).ok) return; } catch { /* pas encore prêt */ }
    await new Promise(ok => setTimeout(ok, 100));
  }
  throw new Error('Le serveur de test ne démarre pas.');
}

const resultats = [];
const consoles = [];
let page, ctxNav;

async function etape(nom, fn) {
  try { await fn(); resultats.push(['OK', nom]); console.log('OK  ', nom); }
  catch (e) {
    resultats.push(['ECHEC', nom, e.message.split('\n')[0]]); console.log('ECHEC', nom, '→', e.message.split('\n')[0]);
    try { await page.screenshot({ path: `${OUT}/echec-${resultats.length}.png`, fullPage: true }); } catch {}
  }
}
const shot = n => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
const dlg = () => page.locator('dialog[open]');
const attendreTexte = (t, o = {}) => page.getByText(t, { exact: false }).first().waitFor({ timeout: 8000, ...o });

async function connexion(login, mdp) {
  await page.goto(BASE + '/');
  await page.getByLabel('Identifiant').fill(login);
  await page.getByLabel('Mot de passe').fill(mdp);
  await page.getByRole('button', { name: 'Se connecter' }).click();
}
async function changerMdpObligatoire(ancien, nouveau) {
  await page.getByRole('heading', { name: 'Nouveau mot de passe' }).waitFor();
  await page.getByLabel('Mot de passe actuel').fill(ancien);
  await page.locator('#f-nouveau').fill(nouveau);
  await page.getByLabel('Confirmer le nouveau mot de passe').fill(nouveau);
  await page.getByRole('button', { name: 'Changer le mot de passe' }).click();
  await page.getByRole('link', { name: 'Tableau de bord' }).waitFor();
}
async function deconnexion() { await page.getByRole('button', { name: 'Déconnexion' }).click(); await page.getByRole('button', { name: 'Se connecter' }).waitFor(); }

(async () => {
  await demarrerServeur();
  const navigateur = await chromium.launch();
  ctxNav = await navigateur.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, locale: 'fr-FR', timezoneId: 'Africa/Kinshasa' });
  page = await ctxNav.newPage();
  /* Les refus HTTP 400/401 sont provoqués volontairement (mauvais mot de passe, téléphone invalide…) : ils ne comptent pas.
     Toute autre erreur, violation de CSP ou exception JavaScript fait échouer le parcours. */
  page.on('console', m => { if (['error', 'warning'].includes(m.type()) && !/Failed to load resource: the server responded with a status of (400|401)\b/.test(m.text())) consoles.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', e => consoles.push('[pageerror] ' + e.message));
  page.on('requestfailed', r => consoles.push('[requestfailed] ' + r.url()));

  await etape('page de connexion affichée, sans erreur', async () => { await page.goto(BASE + '/'); await page.getByRole('button', { name: 'Se connecter' }).waitFor(); await shot('01-connexion'); });

  await etape('mauvais mot de passe : message clair, champ vidé', async () => {
    await connexion('admin', 'mauvais-mot-de-passe');
    await attendreTexte('Identifiant ou mot de passe incorrect');
    if ((await page.getByLabel('Mot de passe').inputValue()) !== '') throw new Error('champ non vidé');
  });

  await etape('connexion admin → changement de mot de passe obligatoire', async () => {
    await connexion('admin', 'Admin-Initial-2026');
    await page.getByRole('heading', { name: 'Nouveau mot de passe' }).waitFor();
    await shot('02-mdp-obligatoire');
    // confirmation différente → erreur locale
    await page.getByLabel('Mot de passe actuel').fill('Admin-Initial-2026');
    await page.locator('#f-nouveau').fill('Mdp-Definitif-Gestion-26');
    await page.getByLabel('Confirmer le nouveau mot de passe').fill('autre-chose-1234');
    await page.getByRole('button', { name: 'Changer le mot de passe' }).click();
    await attendreTexte('ne correspondent pas');
    await changerMdpObligatoire('Admin-Initial-2026', 'Mdp-Definitif-Gestion-26');
  });

  await etape('bandeau de simulation visible', async () => { await attendreTexte('Environnement de simulation'); });

  await etape('administration : génération de 300 parcelles fictives', async () => {
    await page.goto(BASE + '/#/admin?onglet=maintenance');
    await page.getByRole('button', { name: 'Générer les données' }).click();
    await attendreTexte('paiements fictifs ajoutés');
    await shot('03-admin-maintenance');
  });

  await etape('tableau de bord : indicateurs et communes', async () => {
    await page.getByRole('link', { name: 'Tableau de bord' }).click();
    await attendreTexte('Recouvrement par commune');
    await page.getByText('Taxe due').first().waitFor();
    if ((await page.locator('table').last().locator('tbody tr').count()) < 5) throw new Error('trop peu de communes');
    await shot('04-tableau-de-bord');
  });

  await etape('liste des parcelles : pagination et recherche sans accent', async () => {
    await page.getByRole('link', { name: 'Parcelles' }).first().click();
    await attendreTexte('sur 300');
    const n = await page.locator('tbody tr').count();
    if (n !== 25) throw new Error('25 lignes attendues, ' + n);
    await page.getByLabel('Recherche').fill('helene');
    await page.waitForFunction(() => document.querySelector('.pagination')?.textContent.includes('sur') && !document.querySelector('.pagination')?.textContent.includes('sur 300'));
    const m = await page.locator('tbody tr').count();
    if (!(m > 0 && m < 25)) throw new Error('résultats de recherche inattendus : ' + m);
    await shot('05-liste-recherche');
    await page.getByLabel('Recherche').fill('');
    await page.getByLabel('Commune').selectOption('Gombe');
    await page.waitForFunction(() => [...document.querySelectorAll('tbody tr')].every(tr => tr.children[2].textContent === 'Gombe'));
    await page.getByLabel('Statut').selectOption('impaye');
    await page.waitForFunction(() => [...document.querySelectorAll('tbody tr')].every(tr => tr.textContent.includes('Impayé')));
  });

  await etape('filtres conservés dans l\'adresse (partageable)', async () => {
    const url = page.url();
    if (!/commune=Gombe/.test(url) || !/statut=impaye/.test(url)) throw new Error('adresse : ' + url);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('select[name=commune]')?.value === 'Gombe');
  });

  let idNouvelle = '';
  await etape('création d\'une parcelle : validation puis succès', async () => {
    await page.goto(BASE + '/#/parcelles/nouvelle');
    await page.getByLabel('Adresse').fill('45 avenue de test');
    await page.getByLabel('Quartier').fill('Quartier test');
    await page.getByLabel('Responsable fiscal (nom)').fill('Testeur Sandbox');
    await page.getByLabel('Téléphone du responsable').fill('12');
    await page.locator('#f-taxation-montantCents').fill('abc');
    await page.getByRole('button', { name: 'Créer la parcelle' }).click();
    await attendreTexte('Montant invalide');
    await page.locator('#f-taxation-montantCents').fill('100');
    await page.getByRole('button', { name: 'Créer la parcelle' }).click();
    await attendreTexte('Numéro de téléphone');                                // erreur serveur affichée sur le bon champ
    await shot('06-formulaire-erreurs');
    await page.getByLabel('Téléphone du responsable').fill('0840000099');
    await page.getByLabel('Latitude').fill('-4.325');
    await page.getByLabel('Longitude').fill('15,322');
    await page.getByRole('button', { name: 'Créer la parcelle' }).click();
    await page.getByRole('heading', { name: /^KIN-/ }).waitFor();
    idNouvelle = (await page.getByRole('heading', { name: /^KIN-/ }).textContent()).trim();
    await shot('07-fiche');
  });

  await etape('encaissement en espèces → reçu', async () => {
    await page.getByRole('button', { name: 'Encaisser' }).first().click();
    await dlg().waitFor();
    await dlg().getByLabel('Montant (USD)').fill('40');
    await dlg().getByRole('button', { name: 'Encaisser' }).click();
    await attendreTexte('Paiement confirmé');
    await shot('08-paiement-especes');
    await dlg().getByRole('link', { name: 'Voir le reçu' }).click();
    await page.getByRole('heading', { name: 'Reçu de paiement' }).first().waitFor();
    await attendreTexte('Montant payé');
    const txt = await page.locator('.recu').textContent();
    if (!/R\d{4}-\d{5}/.test(txt) || !/Testeur Sandbox/.test(txt) || !/40,00/.test(txt)) throw new Error('contenu du reçu : ' + txt.slice(0, 200));
    await shot('09-recu');
  });

  await etape('montant supérieur au reste refusé côté interface', async () => {
    await page.goto(BASE + '/#/parcelles/' + idNouvelle);
    await page.getByRole('button', { name: 'Encaisser' }).first().click();
    await dlg().getByLabel('Montant (USD)').fill('999');
    await dlg().getByRole('button', { name: 'Encaisser' }).click();
    await attendreTexte('dépasse le reste à payer');
    await dlg().getByRole('button', { name: 'Fermer' }).last().click();
  });

  await etape('paiement mobile réussi (…12) : en attente puis confirmé tout seul', async () => {
    await page.getByRole('button', { name: 'Encaisser' }).first().click();
    await dlg().getByLabel('Orange Money').check();
    await dlg().getByLabel('Téléphone du client').fill('0840000012');
    await dlg().getByLabel('Montant (USD)').fill('20');
    await shot('10-dialogue-mobile');
    await dlg().getByRole('button', { name: 'Encaisser' }).click();
    await attendreTexte('En attente de la validation');
    await shot('11-mobile-en-attente');
    await attendreTexte('Paiement confirmé', { timeout: 12000 });
    await dlg().getByRole('button', { name: 'Fermer' }).last().click();
    await page.waitForFunction(() => document.body.textContent.includes('Orange Money'));
  });

  await etape('paiement mobile refusé (…00) : échec expliqué, bouton Réessayer', async () => {
    await page.getByRole('button', { name: 'Encaisser' }).first().click();
    await dlg().getByLabel('M-Pesa').check();
    await dlg().getByLabel('Téléphone du client').fill('0840000000');
    await dlg().getByLabel('Montant (USD)').fill('10');
    await dlg().getByRole('button', { name: 'Encaisser' }).click();
    await attendreTexte('Paiement échoué');
    await attendreTexte('Solde insuffisant');
    await shot('12-mobile-echec');
    await dlg().getByRole('button', { name: 'Réessayer' }).click();
    await dlg().getByLabel('Montant (USD)').waitFor();
    await dlg().getByRole('button', { name: 'Fermer' }).last().click();
  });

  await etape('paiement mobile sans réponse (…01) : reste en attente, « Vérifier » ne change rien', async () => {
    await page.getByRole('button', { name: 'Encaisser' }).first().click();
    await dlg().getByLabel('Airtel Money').check();
    await dlg().getByLabel('Téléphone du client').fill('0840000001');
    await dlg().getByLabel('Montant (USD)').fill('10');
    await dlg().getByRole('button', { name: 'Encaisser' }).click();
    await attendreTexte('En attente de la validation');
    await page.waitForTimeout(2500);
    await dlg().getByRole('button', { name: 'Vérifier auprès de l\'opérateur' }).click();
    await attendreTexte('Toujours en attente');
    await dlg().getByRole('button', { name: 'Fermer' }).last().click();
  });

  await etape('opérateur en panne (…04) : échec propre', async () => {
    await page.getByRole('button', { name: 'Encaisser' }).first().click();
    await dlg().getByLabel('Orange Money').check();
    await dlg().getByLabel('Téléphone du client').fill('0840000004');
    await dlg().getByLabel('Montant (USD)').fill('5');
    await dlg().getByRole('button', { name: 'Encaisser' }).click();
    await attendreTexte('Paiement échoué');
    await dlg().getByRole('button', { name: 'Fermer' }).last().click();
  });

  await etape('fiche : situation partielle et historique complet des paiements', async () => {
    await page.waitForFunction(() => document.querySelectorAll('section:has(h2) tbody tr').length >= 5 && document.body.textContent.includes('5 enregistré'));
    const lignes = await page.locator('section:has(h2:text("Paiements")) tbody tr').count();
    if (lignes < 5) throw new Error('lignes de paiements : ' + lignes);
    await shot('13-fiche-historique');
  });

  await etape('annulation d\'un paiement par l\'administrateur : motif obligatoire', async () => {
    const ligne = page.locator('section:has(h2:text("Paiements")) tbody tr', { hasText: 'Espèces' }).first();
    await ligne.getByRole('button', { name: 'Annuler' }).click();
    await dlg().getByRole('button', { name: 'Annuler le paiement' }).click();
    await attendreTexte('au moins 5 caractères');
    await dlg().getByLabel('Motif').fill('Erreur de saisie du montant');
    await dlg().getByRole('button', { name: 'Annuler le paiement' }).click();
    await page.waitForFunction(() => document.body.textContent.includes('Motif : Erreur de saisie du montant'));
    await shot('14-paiement-annule');
  });

  await etape('liste des paiements : filtres', async () => {
    await page.getByRole('link', { name: 'Paiements' }).click();
    await page.locator('tbody tr').first().waitFor();
    await page.getByLabel('Statut').selectOption('Annulé');
    await page.waitForFunction(() => [...document.querySelectorAll('tbody tr')].every(tr => tr.textContent.includes('Annulé')) && document.querySelectorAll('tbody tr').length > 0);
    await shot('15-paiements');
  });

  await etape('impayés : liste et export CSV', async () => {
    await page.getByRole('link', { name: 'Impayés' }).click();
    await page.getByText('parcelle(s) en retard').waitFor();
    await page.locator('tbody tr').first().waitFor();
    await shot('16-impayes');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter en CSV' }).click()]);
    const chemin = await dl.path();
    const contenu = fs.readFileSync(chemin);
    if (!(contenu[0] === 0xEF && contenu[1] === 0xBB && contenu[2] === 0xBF)) throw new Error('BOM absent');
    if (!/^﻿"N° parcelle";"Commune"/.test(contenu.toString('utf8'))) throw new Error('en-tête CSV inattendu');
    if (!/^impayes-\d{4}\.csv$/.test(dl.suggestedFilename())) throw new Error('nom de fichier : ' + dl.suggestedFilename());
  });

  await etape('administration : création d\'un agent et d\'un lecteur, rôle, mot de passe', async () => {
    await page.goto(BASE + '/#/admin');
    for (const [nom, login, role] of [['Agent Test', 'agent.test', 'agent'], ['Lecteur Test', 'lecteur.test', 'lecteur']]) {
      await page.getByLabel('Nom complet').fill(nom);
      await page.getByLabel('Identifiant').fill(login);
      await page.getByLabel('Rôle').last().selectOption(role);
      await page.getByLabel('Mot de passe provisoire').last().fill('Provisoire-2026-X');
      await page.getByRole('button', { name: 'Créer le compte' }).click();
      await page.locator('tbody tr', { hasText: login }).waitFor();
    }
    await shot('17-admin-utilisateurs');
    // mot de passe trop court → erreur sur le champ
    await page.getByLabel('Nom complet').fill('X'); await page.getByLabel('Identifiant').fill('court.mdp');
    await page.getByLabel('Mot de passe provisoire').last().fill('court');
    await page.getByRole('button', { name: 'Créer le compte' }).click();
    await attendreTexte('au moins 10 caractères');
  });

  await etape('journal d\'audit lisible', async () => {
    await page.goto(BASE + '/#/admin?onglet=journal');
    await page.getByText('Du plus récent au plus ancien').waitFor();           // attend la vue du journal, pas l'onglet précédent
    await page.locator('tbody tr', { hasText: 'Utilisateur créé' }).first().waitFor();
    const t = await page.locator('table').textContent();
    if (!/Paiement espèces/.test(t) || /Provisoire-2026/.test(t)) throw new Error('journal inattendu');
    await shot('18-journal');
  });

  await etape('exercice fiscal : ouverture rejouable', async () => {
    await page.goto(BASE + '/#/admin?onglet=exercice');
    await page.getByLabel('Exercice à ouvrir').fill(String(new Date().getFullYear() + 1));
    await page.getByRole('button', { name: 'Ouvrir l\'exercice' }).click();
    await dlg().getByRole('button', { name: 'Ouvrir l\'exercice' }).click();
    await attendreTexte('parcelle(s) taxée(s)');
  });

  await etape('réconciliation : aucun écart', async () => {
    await page.goto(BASE + '/#/admin?onglet=maintenance');
    await page.getByRole('button', { name: 'Lancer la réconciliation' }).click();
    await attendreTexte('Aucun écart');
  });

  // --- Rôles ---
  await etape('agent : changement de mot de passe obligatoire, pas d\'administration', async () => {
    await deconnexion();
    await connexion('agent.test', 'Provisoire-2026-X');
    await changerMdpObligatoire('Provisoire-2026-X', 'Agent-Definitif-2026');
    if (await page.getByRole('link', { name: 'Administration' }).count()) throw new Error('lien Administration visible pour un agent');
    await page.goto(BASE + '/#/admin');
    await attendreTexte('réservée aux administrateurs');
    await page.goto(BASE + '/#/parcelles');
    await page.getByRole('link', { name: 'Nouvelle parcelle' }).waitFor();
  });

  await etape('lecteur : consultation seule (ni création, ni encaissement)', async () => {
    await deconnexion();
    await connexion('lecteur.test', 'Provisoire-2026-X');
    await changerMdpObligatoire('Provisoire-2026-X', 'Lecteur-Definitif-2026');
    await page.getByRole('link', { name: 'Parcelles' }).first().click();
    await page.locator('tbody tr').first().waitFor();
    if (await page.getByRole('link', { name: 'Nouvelle parcelle' }).count()) throw new Error('création visible');
    await page.locator('tbody tr td a').first().click();
    await page.getByRole('heading', { name: /^KIN-/ }).waitFor();
    if (await page.getByRole('button', { name: 'Encaisser' }).count()) throw new Error('encaissement visible pour un lecteur');
    if (await page.getByRole('button', { name: 'Supprimer' }).count()) throw new Error('suppression visible');
  });

  await etape('session révoquée : jeton invalide → retour à la connexion avec message', async () => {
    await page.evaluate(() => sessionStorage.setItem('kt.jeton', 'faux.jeton'));
    await page.goto(BASE + '/#/parcelles');
    await page.reload();
    await page.getByRole('button', { name: 'Se connecter' }).waitFor();
  });

  await etape('protection XSS : un nom malveillant est affiché comme du texte', async () => {
    await connexion('admin', 'Mdp-Definitif-Gestion-26');
    await page.getByRole('link', { name: 'Tableau de bord' }).waitFor();
    await page.goto(BASE + '/#/parcelles/nouvelle');
    await page.getByLabel('Adresse').fill('<img src=x onerror="window.__xss=1">');
    await page.getByLabel('Quartier').fill('<b>gras</b>');
    await page.getByLabel('Responsable fiscal (nom)').fill('"><script>window.__xss=1</script>');
    await page.locator('#f-taxation-montantCents').fill('10');
    await page.getByRole('button', { name: 'Créer la parcelle' }).click();
    await page.getByRole('heading', { name: /^KIN-/ }).waitFor();
    await page.waitForTimeout(300);
    if (await page.evaluate(() => window.__xss)) throw new Error('XSS exécuté');
    if (!(await page.locator('main').textContent()).includes('<img src=x')) throw new Error('le texte n\'est pas affiché tel quel');
    await shot('19-xss-texte');
  });

  // --- Responsive et impression ---
  await etape('mobile (390 px) : pas de défilement horizontal de la page', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [h, nom] of [['/#/', '20-mobile-tableau'], ['/#/parcelles', '21-mobile-parcelles']]) {
      await page.goto(BASE + h);
      await page.locator('main h1').waitFor();
      await page.waitForTimeout(400);
      const debord = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await shot(nom);
      if (debord > 1) throw new Error(`débordement horizontal de ${debord}px sur ${h}`);
    }
  });

  await etape('impression du reçu : navigation et boutons masqués', async () => {
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.goto(BASE + '/#/paiements');
    await page.locator('tbody tr').first().waitFor();
    await page.getByLabel('Statut').selectOption('Confirmé');
    await page.waitForTimeout(500);
    await page.getByRole('link', { name: 'Reçu' }).first().click();
    await page.locator('.recu').waitFor();
    await page.emulateMedia({ media: 'print' });
    const visible = await page.evaluate(() => ({ entete: getComputedStyle(document.querySelector('.entete')).display, tete: getComputedStyle(document.querySelector('.page-tete')).display }));
    await page.screenshot({ path: `${OUT}/22-recu-impression.png`, fullPage: true });
    await page.emulateMedia({ media: 'screen' });
    if (visible.entete !== 'none' || visible.tete !== 'none') throw new Error('éléments non masqués à l\'impression : ' + JSON.stringify(visible));
  });

  await navigateur.close();

  console.log('\n=== Messages console / erreurs de page ===');
  console.log(consoles.length ? consoles.join('\n') : '(aucun)');
  const ko = resultats.filter(r => r[0] !== 'OK');
  console.log(`\n${resultats.length - ko.length}/${resultats.length} étapes réussies`);
  serveur.kill();
  await supprimerBaseMongo();
  process.exit(ko.length || consoles.length ? 1 : 0);
})().catch(async e => { console.error('ERREUR FATALE', e); if (serveur) serveur.kill(); await supprimerBaseMongo().catch(() => {}); process.exit(2); });
