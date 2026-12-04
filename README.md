# Taxes locatives — Ville de Kinshasa

Plateforme de gestion et de suivi des taxes locatives : registre des parcelles, situation fiscale par exercice, encaissements (espèces et Mobile Money), impayés, tableau de bord par commune, administration et journal d'audit.

- **Backend** : Node.js 22, serveur HTTP sans framework, API JSON.
- **Base de données** : **MongoDB** (NoSQL, orientée documents). Un moteur de **simulation en mémoire**, strictement équivalent, permet de tout tester sans installer de base.
- **Front** : JavaScript natif (modules ES), sans bibliothèque ni étape de compilation, conçu pour une CSP stricte.
- **Paiement mobile** : Orange Money, M-Pesa, Airtel Money. **Simulateur** fourni pour les tests ; l'intégration réelle exige un compte marchand (voir « Reste à faire »).

## Démarrer en 2 minutes (simulation, aucune installation)

Prérequis : [Node.js 22 ou plus récent](https://nodejs.org).

```bash
npm run dev
```

Ouvrir http://localhost:3000. Au premier démarrage, la console affiche l'identifiant `admin` et un mot de passe provisoire (affiché une seule fois ; le changement est obligatoire à la première connexion). Pour le fixer vous-même : `ADMIN_PASSWORD=...` avant `npm run dev`.

Ensuite : **Administration → Maintenance → Données de démonstration** pour créer des parcelles et paiements fictifs (noms et adresses inventés), ou `npm run seed -- 500` depuis la console (arrêter le serveur avant, les deux écrivent dans `data/dev.json`).

Les données de simulation sont conservées dans `data/dev.json` entre deux démarrages. Le bandeau jaune en haut de l'écran rappelle que l'environnement est une simulation.

## Tester le paiement mobile

Dans la fiche d'une parcelle → **Encaisser** → choisir Orange Money, M-Pesa ou Airtel Money. Le comportement du simulateur dépend des **deux derniers chiffres** du numéro du client (ex. `0840000012`) :

| Fin du numéro | Comportement simulé | Ce que cela vérifie |
|---|---|---|
| `…00` | Refus immédiat (solde insuffisant) | Échec propre, rien n'est compté, pas de reçu |
| `…01` | Le client ne répond jamais | Le paiement reste « En attente » ; bouton « Vérifier » |
| `…02` | Le client refuse la demande | Passage en « Échoué » après un délai |
| `…03` | Confirmation envoyée **deux fois** | Le montant n'est compté qu'une seule fois |
| `…04` | Panne de l'opérateur (erreur 502) | Échec propre, trace dans le paiement |
| autre | Confirmation après ~2,5 s | Cas nominal, reçu numéroté |

La confirmation arrive par un **vrai appel HTTP signé** (HMAC-SHA256) vers `/api/webhooks/simulateur`, exactement comme le ferait un opérateur : le code de réception est donc testé tel qu'il tournera en production.

## Tests automatiques

```bash
npm test
```

80 tests, sans base ni réseau : règles du domaine, validation, authentification, contrat du moteur de données, API complète sur un vrai serveur HTTP (rôles, validation, concurrence, idempotence, CSV, journal) et paiement mobile de bout en bout. Points notables :

- 25 encaissements simultanés du solde d'une parcelle → **un seul** est accepté ;
- 30 encaissements simultanés → numéros de reçu **uniques et consécutifs** ;
- webhook rejoué, contradictoire, de mauvais montant ou mal signé → ignoré et tracé ;
- injection de formule CSV neutralisée, chemins `../` refusés, corps trop gros refusés.

### Parcours de l'interface dans un vrai navigateur

```bash
npm install --no-save playwright && npx playwright install chromium
npm run e2e
```

`e2e/parcours.js` lance un serveur jetable et déroule 29 étapes dans Chromium : connexion, changement de mot de passe obligatoire, saisie, encaissements aux 5 comportements du simulateur, reçu, annulation avec motif, export CSV, rôles agent et lecteur, session révoquée, texte malveillant affiché comme texte, mobile 390 px sans débordement, impression du reçu. Il échoue sur toute erreur JavaScript ou violation de la politique de sécurité (CSP) et enregistre une capture d'écran par étape dans `e2e/captures/`. Non inclus dans `npm test` car il demande un navigateur.

## Tester sur MongoDB (à faire avant toute mise en service)

Validé le 2026-12-04 sur MongoDB 7 en replica set à un nœud (`docker compose up -d mongo`) : 101 tests (dont 21 de contrat du moteur et toute l'API, rejouée sur MongoDB) et le parcours e2e (29/29).

```bash
docker compose up -d mongo          # MongoDB 7 en replica set à un nœud (requis pour les transactions)
npm install                         # installe le pilote « mongodb »
TEST_MONGODB_URI="mongodb://127.0.0.1:27017/?directConnection=true" npm test      # PowerShell : $env:TEST_MONGODB_URI="..."; npm test
E2E_MONGODB_URI="mongodb://127.0.0.1:27017/?directConnection=true" npm run e2e    # parcours navigateur sur MongoDB
```

Avec `TEST_MONGODB_URI`, les tests de contrat **et** les tests de l'API tournent sur MongoDB ; sans, ils tournent sur la simulation. Chaque test crée une base temporaire et la supprime à la fin. Pour une recette complète (base réelle + paiements simulés) : `docker compose up -d --build`, puis http://localhost:3000.

## Rôles

| Rôle | Peut faire |
|---|---|
| **Lecteur** | Consulter parcelles, paiements, impayés, tableau de bord, reçus ; exporter les impayés |
| **Agent** | + créer/modifier une parcelle, encaisser, vérifier un paiement mobile |
| **Administrateur** | + supprimer une parcelle, fixer une taxe, ouvrir un exercice, **annuler un paiement** (motif obligatoire), gérer les comptes, journal d'audit, réconciliation |

## Mise en production — liste de contrôle

Copier `.env.example` en `.env`. En `NODE_ENV=production`, le serveur **refuse de démarrer** si : le moteur n'est pas MongoDB, le simulateur de paiement est actif, `SIMULATION` est activé, ou `SECRET` / `WEBHOOK_SECRET` sont trop courts.

1. MongoDB en replica set (sauvegardes, authentification, chiffrement du disque).
2. HTTPS obligatoire devant l'application (reverse proxy) ; `TRUST_PROXY=1` si le proxy fournit `X-Forwarded-For`.
3. Compte marchand opérateur(s) + adaptation de `server/paiement/passerelle.js` (voir ci-dessous).
4. Valider le barème et les règles d'échéance avec la Ville (voir « Reste à faire »).
5. Sauvegarde et test de restauration de la base ; surveillance des journaux (format JSON, une ligne par événement).

## Reste à faire / limites connues

- **MongoDB testé sur un seul nœud** (replica set de recette) : le comportement sur un vrai replica set à plusieurs nœuds, avec authentification, reste à vérifier sur l'infrastructure cible.
- **Paiement réel** : `server/paiement/passerelle.js` définit un contrat HTTP générique (initier, statut, webhook signé). Chaque opérateur ou agrégateur a son propre format : il faudra adapter ce fichier avec la documentation et les identifiants du marchand. Le reste (états, idempotence, reçus, réconciliation) est déjà en place.
- **Pas de carte** dans l'interface : les coordonnées sont enregistrées (index géographique 2dsphere, route `/api/parcelles/proches`) et la fiche renvoie vers OpenStreetMap. Une carte intégrée demande de choisir un fournisseur de fonds de carte.
- **Pas d'échéances ni de pénalités** : la règle métier (date limite, majoration, exonérations) n'est pas dans le document de cadrage. « En retard » signifie ici « pas entièrement payé ».
- **Paiements mobiles « En attente » jamais expirés automatiquement** : ils restent en attente jusqu'à confirmation, échec ou vérification manuelle. Un balayage périodique est à prévoir.
- **Volumétrie** : pagination par décalage (`skip/limit`) et recherche textuelle par expression régulière sur un champ normalisé, adaptées à quelques centaines de milliers de parcelles ; au-delà, passer à une pagination par curseur et à un index de recherche dédié (Atlas Search ou équivalent).
- **Pas de double authentification**, pas de SMS automatiques (le bouton « Rappel SMS » ouvre l'application SMS du téléphone avec un message prérempli).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) : choix de MongoDB, modèle de données, flux de paiement, sécurité.
- [docs/API.md](docs/API.md) : routes, formats, codes d'erreur, contrat du webhook.
